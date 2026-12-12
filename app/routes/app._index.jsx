/* eslint-disable react/prop-types */
/* global process */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { generateAltTextDraft } from "../lib/deepseek.server";
import { isAltTextLengthValid } from "../lib/alt-text-validation";
import { recognizeFogattiProduct } from "../lib/product-recognition.server";
import { attachProductContext } from "../lib/product-context.server";
import { addSafeProductNameToDraft, correctedPublicRecognition, safeProductName, SAFE_PRODUCT_NAMES } from "../lib/product-name";
import { evaluateDraft, flagDuplicateDrafts, IMAGE_TYPES } from "../lib/review";
import { ignoreImage, listIgnoredImages, restoreIgnoredImage } from "../lib/ignored-images.server";
import { collectPublishableDrafts } from "../lib/batch-publishing";
import {
  assertPublishStoreAllowed,
  isPublishStoreAllowed,
} from "../lib/publishing.server";
import {
  keywordCandidates,
  selectSeoKeyword,
} from "../lib/seo-keywords";
import { authenticate } from "../shopify.server";

const IMAGE_BATCH_SIZE = 10;
const MAX_IMAGE_PAGES = 20;

const IMAGE_PAGE_QUERY = `#graphql
  query ImagePage($after: String) {
    files(
      first: 50
      after: $after
      query: "media_type:IMAGE"
      sortKey: CREATED_AT
      reverse: true
    ) {
      nodes {
        id
        alt
        fileStatus
        ... on MediaImage {
          image { url }
          originalSource { url }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const IMAGE_FOR_DRAFT_QUERY = `#graphql
  query ImageForDraft($id: ID!) {
    node(id: $id) {
      ... on MediaImage {
        id
        alt
        fileStatus
        image { url }
        originalSource { url }
      }
    }
  }
`;

const PUBLISH_ALT_TEXT_MUTATION = `#graphql
  mutation PublishAltText($files: [FileUpdateInput!]!) {
    fileUpdate(files: $files) {
      files {
        id
        alt
        fileStatus
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

function filenameFromUrl(...sources) {
  for (const source of sources) {
    if (!source) continue;
    try {
      const segment = new URL(source).pathname
        .split("/")
        .filter(Boolean)
        .at(-1);
      if (segment) return decodeURIComponent(segment);
    } catch {
      // Try the next Shopify-provided URL.
    }
  }
  return "文件名暂不可用";
}

function normalizeImage(node) {
  return {
    id: node.id,
    filename: filenameFromUrl(node.originalSource?.url, node.image?.url),
    url: node.image?.url || node.originalSource?.url || "",
    altText: node.alt || "",
    status: node.fileStatus,
    product: node.product || null,
    productMatch: node.productMatch || "unknown",
  };
}

async function loadMissingAltImages(admin, limit = IMAGE_BATCH_SIZE, ignoredIds = new Set()) {
  const images = [];
  let after = null;
  let skippedExisting = 0;
  let skippedIgnored = 0;

  for (
    let page = 0;
    page < MAX_IMAGE_PAGES && images.length < limit;
    page += 1
  ) {
    const response = await admin.graphql(IMAGE_PAGE_QUERY, {
      variables: { after },
    });
    const data = await readGraphqlResponse(response, "读取 Shopify 图片");
    const connection = data.files;

    for (const node of connection?.nodes || []) {
      if (String(node.alt || "").trim()) {
        skippedExisting += 1;
        continue;
      }
      if (ignoredIds.has(node.id)) {
        skippedIgnored += 1;
        continue;
      }
      images.push(node);
      if (images.length === limit) break;
    }

    if (!connection?.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
    if (!after) break;
  }

  return { images, skippedExisting, skippedIgnored };
}

async function loadActiveImages(admin, context, shop) {
  const ignored = await listIgnoredImages(context, shop);
  const result = await loadMissingAltImages(admin, IMAGE_BATCH_SIZE, new Set(ignored.map((entry) => entry.imageId)));
  return { ...result, ignored };
}

function parseBatchObject(value, label) {
  const source = String(value || "");
  if (!source || source.length > 100_000) {
    throw new Error(`${label}无效，请重新执行上一步。`);
  }
  const parsed = JSON.parse(source);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label}无效，请重新执行上一步。`);
  }
  return parsed;
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

async function readGraphqlResponse(response, operationName) {
  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(
      `${operationName}失败：${payload.errors.map((error) => error.message).join("；")}`,
    );
  }
  return payload.data;
}

export const loader = async ({ request, context }) => {
  const { admin, session } = await authenticate.admin(request);
  const { images, skippedExisting, skippedIgnored, ignored } = await loadActiveImages(admin, context, session.shop);
  const contextualImages = await attachProductContext(admin, images);
  const allowedPublishStore =
    process.env.ALT_TEXT_PUBLISH_STORE?.trim().toLowerCase() || "";

  return {
    images: contextualImages.map(normalizeImage),
    skippedExisting,
    skippedIgnored,
    ignored,
    shopDomain: session.shop,
    publishEnabled: isPublishStoreAllowed(session.shop, allowedPublishStore),
  };
};

export const action = async ({ request, context }) => {
  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");
  const imageId = String(formData.get("imageId") || "");

  try {
    if (intent === "ignore-image" || intent === "restore-image") {
      if (!imageId.startsWith("gid://shopify/MediaImage/")) {
        return { operation: intent, error: "图片 ID 无效。" };
      }
      if (intent === "restore-image") {
        await restoreIgnoredImage(context, session.shop, imageId);
        return { operation: intent, restored: true };
      }
      const response = await admin.graphql(IMAGE_FOR_DRAFT_QUERY, { variables: { id: imageId } });
      const data = await readGraphqlResponse(response, "读取待忽略图片");
      const image = data.node;
      if (!image?.id) return { operation: intent, error: "图片不存在。" };
      await ignoreImage(context, session.shop, imageId, filenameFromUrl(image.originalSource?.url, image.image?.url));
      return { operation: intent, ignored: true };
    }
    if (intent === "recognize-products") {
      const { images } = await loadActiveImages(admin, context, session.shop);
      const contextualImages = await attachProductContext(admin, images);
      const readyImages = contextualImages.filter(
        (image) => image.fileStatus === "READY",
      );

      const results = await mapWithConcurrency(
        readyImages,
        2,
        async (image) => {
          const imageUrl = image.image?.url || image.originalSource?.url;
          if (!imageUrl) {
            return { imageId: image.id, error: "Shopify 暂未提供图片 URL。" };
          }

          try {
            if (image.product) {
              return { imageId: image.id, recognition: {
                productFamily: image.product.family,
                exactModel: image.product.title,
                confidence: "high",
                safeProductLabel: image.product.title,
                visibleEvidence: "Shopify 商品媒体关联",
                needsReview: Boolean(image.product.variantAmbiguous),
                source: "shopify",
              } };
            }
            if (image.productMatch !== "none") {
              return { imageId: image.id, error: "商品媒体关系未能唯一确认，请人工审核。" };
            }
            return {
              imageId: image.id,
              recognition: await recognizeFogattiProduct({ imageUrl }),
            };
          } catch (error) {
            return { imageId: image.id, error: error.message };
          }
        },
      );

      return {
        operation: intent,
        results,
        recognizedCount: results.filter((result) => result.recognition).length,
        failedCount: results.filter((result) => result.error).length,
      };
    }

    if (intent === "generate-drafts") {
      const recognitions = parseBatchObject(
        formData.get("recognitions"),
        "批量识别结果",
      );
      const corrections = parseBatchObject(formData.get("corrections") || "{}", "产品类别更正");
      const { images } = await loadActiveImages(admin, context, session.shop);
      const contextualImages = await attachProductContext(admin, images);
      const readyImages = contextualImages.filter(
        (image) => image.fileStatus === "READY",
      );

      const results = await mapWithConcurrency(
        readyImages,
        2,
        async (image) => {
          const imageUrl = image.image?.url || image.originalSource?.url;
          if (!imageUrl) {
            return { imageId: image.id, error: "Shopify 暂未提供图片 URL。" };
          }

          const manualRecognition = !image.product && image.productMatch === "none" ? correctedPublicRecognition(corrections[image.id]) : null;
          const recognition = image.product ? null : manualRecognition || recognitions[image.id];
          if (!image.product && !recognition) {
            return {
              imageId: image.id,
              error: "缺少产品识别结果，请重新一键识别。",
            };
          }

          const productName = safeProductName(image.product, recognition).slice(0, 160);
          const candidates = keywordCandidates({ product: image.product, productFamily: recognition?.productFamily }).slice(0, 8).map((entry) => entry.keyword);

          try {
            const draft = await generateAltTextDraft({
              imageUrl,
              keywordCandidates: candidates,
              productName,
              currentAltText: "",
              productContext: image.product,
              manualProductFamily: manualRecognition?.productFamily || "",
            });
            const review = evaluateDraft({ image, draft: { ...draft, recognition, manualProductFamily: manualRecognition?.productFamily } });
            return {
              imageId: image.id,
              ...draft,
              keywordUsed: draft.selectedKeyword,
              productName,
              manualProductFamily: manualRecognition?.productFamily || "",
              review,
            };
          } catch (error) {
            return { imageId: image.id, error: error.message };
          }
        },
      );

      const checkedResults = flagDuplicateDrafts(results).map((result, index, all) => {
        const image = readyImages[index];
        const previousImage = readyImages[index - 1];
        const repeatedKeyword = Boolean(result.selectedKeyword && result.selectedKeyword === all[index - 1]?.selectedKeyword && image.product?.id && image.product.id === previousImage?.product?.id);
        return { ...result, review: result.altText ? evaluateDraft({ image, draft: result, duplicate: result.duplicate, repeatedKeyword }) : null };
      });
      return {
        operation: intent,
        results: checkedResults,
        generatedCount: results.filter((result) => result.altText).length,
        failedCount: results.filter((result) => result.error).length,
      };
    }

    if (intent === "publish-alts") {
      assertPublishStoreAllowed(
        session.shop,
        process.env.ALT_TEXT_PUBLISH_STORE,
      );
      const drafts = parseBatchObject(formData.get("drafts"), "批量草稿");
      const { images } = await loadActiveImages(admin, context, session.shop);
      const eligibleIds = new Set(
        images
          .filter((image) => image.fileStatus === "READY")
          .map((image) => image.id),
      );
      const files = Object.entries(drafts)
        .filter(([id]) => eligibleIds.has(id))
        .map(([id, value]) => ({ id, alt: String(value || "").trim() }))
        .filter((file) => isAltTextLengthValid(file.alt))
        .slice(0, IMAGE_BATCH_SIZE);

      if (!files.length) {
        return { operation: intent, error: "没有可发布的合格草稿。" };
      }

      const publishResponse = await admin.graphql(PUBLISH_ALT_TEXT_MUTATION, {
        variables: { files },
      });
      const publishData = await readGraphqlResponse(
        publishResponse,
        "批量发布 Alt Text",
      );
      const userErrors = publishData.fileUpdate?.userErrors || [];
      if (userErrors.length) {
        return {
          operation: intent,
          error: userErrors.map((error) => error.message).join("；"),
        };
      }

      const updatedFiles = publishData.fileUpdate?.files || [];
      return {
        operation: intent,
        publishedCount: updatedFiles.length,
        results: updatedFiles.map((file) => ({
          imageId: file.id,
          altText: file.alt || "",
        })),
      };
    }

    if (!imageId.startsWith("gid://shopify/MediaImage/")) {
      return { operation: intent, error: "图片 ID 无效。" };
    }
    const ignored = await listIgnoredImages(context, session.shop);
    if (ignored.some((entry) => entry.imageId === imageId)) {
      return { operation: intent, error: "这张图片已设为无需 Alt Text，请先恢复。" };
    }

    const response = await admin.graphql(IMAGE_FOR_DRAFT_QUERY, {
      variables: { id: imageId },
    });
    const data = await readGraphqlResponse(response, "读取待分析图片");
    const image = data.node;

    if (!image?.id || image.fileStatus !== "READY") {
      return { operation: intent, error: "图片不存在或尚未处于 READY 状态。" };
    }

    if (intent === "generate-draft") {
      const [contextualImage] = await attachProductContext(admin, [image]);
      const manualRecognition = !contextualImage.product && contextualImage.productMatch === "none" ? correctedPublicRecognition(String(formData.get("manualProductFamily") || "")) : null;
      const keyword = String(formData.get("keyword") || "")
        .trim()
        .slice(0, 100);
      const productName = (manualRecognition?.safeProductLabel || contextualImage.product?.title || String(formData.get("productName") || "") || safeProductName(null, { productFamily: formData.get("productFamily") }))
        .trim()
        .slice(0, 160);
      const productFamily = manualRecognition?.productFamily || (Object.hasOwn(SAFE_PRODUCT_NAMES, String(formData.get("productFamily") || "")) ? String(formData.get("productFamily")) : "");
      const imageUrl = image.image?.url || image.originalSource?.url;
      if (!imageUrl) {
        return { operation: intent, error: "Shopify 暂未提供这张图片的 URL。" };
      }

      const draft = await generateAltTextDraft({
        imageUrl,
        keyword,
        keywordCandidates: keywordCandidates({ product: contextualImage.product, productFamily }).slice(0, 8).map((entry) => entry.keyword),
        productName,
        currentAltText: image.alt || "",
        productContext: contextualImage.product,
        manualProductFamily: manualRecognition?.productFamily || "",
      });
      return { operation: intent, ...draft, keywordUsed: draft.selectedKeyword, manualProductFamily: manualRecognition?.productFamily || "", review: evaluateDraft({ image: contextualImage, draft: { ...draft, manualProductFamily: manualRecognition?.productFamily } }) };
    }

    if (intent === "recognize-product") {
      const [contextualImage] = await attachProductContext(admin, [image]);
      if (contextualImage.product) return { operation: intent, recognition: {
        productFamily: contextualImage.product.family,
        exactModel: contextualImage.product.title,
        confidence: "high",
        safeProductLabel: contextualImage.product.title,
        visibleEvidence: "Shopify 商品媒体关联",
        needsReview: Boolean(contextualImage.product.variantAmbiguous),
        source: "shopify",
      } };
      if (contextualImage.productMatch !== "none") return { operation: intent, error: "商品媒体关系未能唯一确认，请人工审核。" };
      const imageUrl = image.image?.url || image.originalSource?.url;
      if (!imageUrl) {
        return { operation: intent, error: "Shopify 暂未提供这张图片的 URL。" };
      }
      const recognition = await recognizeFogattiProduct({ imageUrl });
      return { operation: intent, recognition };
    }

    if (intent === "publish-alt") {
      assertPublishStoreAllowed(
        session.shop,
        process.env.ALT_TEXT_PUBLISH_STORE,
      );
      const altText = String(formData.get("altText") || "").trim();
      if (!altText) return { operation: intent, error: "Alt Text 不能为空。" };
      if (altText.length > 512) {
        return { operation: intent, error: "Alt Text 不能超过 512 个字符。" };
      }

      const publishResponse = await admin.graphql(PUBLISH_ALT_TEXT_MUTATION, {
        variables: { files: [{ id: imageId, alt: altText }] },
      });
      const publishData = await readGraphqlResponse(
        publishResponse,
        "发布 Alt Text",
      );
      const userErrors = publishData.fileUpdate?.userErrors || [];
      if (userErrors.length) {
        return {
          operation: intent,
          error: userErrors.map((error) => error.message).join("；"),
        };
      }

      const updatedFile = publishData.fileUpdate?.files?.find(
        (file) => file.id === imageId,
      );
      if (!updatedFile) {
        return { operation: intent, error: "Shopify 未返回已更新的图片。" };
      }

      return {
        operation: intent,
        published: true,
        altText: updatedFile.alt || "",
        previousAltText: image.alt || "",
      };
    }

    return { operation: intent, error: "不支持的操作。" };
  } catch (error) {
    if (
      (intent === "generate-draft" || intent === "generate-drafts") &&
      error.status === 401
    ) {
      return { operation: intent, error: "DeepSeek API Key 无效。" };
    }
    if (
      (intent === "generate-draft" || intent === "generate-drafts") &&
      error.status === 402
    ) {
      return { operation: intent, error: "DeepSeek API 账户余额不足。" };
    }
    const operationLabel =
      intent === "publish-alt" || intent === "publish-alts"
        ? "发布"
        : intent === "recognize-products"
          ? "批量识别"
          : intent === "generate-drafts"
            ? "批量生成"
            : intent === "recognize-product"
              ? "识别"
              : "生成";
    return {
      operation: intent,
      error: `${operationLabel}失败：${error.message}`,
    };
  }
};

function ImageCard({
  image,
  publishEnabled,
  shopDomain,
  batchResult,
  batchDraftResult,
  batchPublishResult,
  batchDraftEdited,
  approvedForBatch,
  manualProductFamily,
  isBatchGenerating,
  onDraftEdit,
  onToggleBatchApproval,
  onProductCorrection,
}) {
  const fetcher = useFetcher();
  const ignoreFetcher = useFetcher();
  const handledDraftResponse = useRef(null);
  const [keyword, setKeyword] = useState("");
  const [draft, setDraft] = useState("");
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [currentAltText, setCurrentAltText] = useState(image.altText);
  const [recognition, setRecognition] = useState(image.product ? {
    productFamily: image.product.family,
    exactModel: image.product.title,
    safeProductLabel: image.product.title,
    confidence: "high",
    needsReview: Boolean(image.product.variantAmbiguous),
    source: "shopify",
  } : null);
  const [confirmedProductName, setConfirmedProductName] = useState(image.product?.title || "");
  const draftStorageKey = useMemo(
    () => `fogatti-alt-text-draft:${shopDomain}:${image.id}`,
    [image.id, shopDomain],
  );
  const submittedIntent = fetcher.formData?.get("intent");
  const isRecognizing =
    fetcher.state !== "idle" && submittedIntent === "recognize-product";
  const isGenerating =
    fetcher.state !== "idle" && submittedIntent === "generate-draft";
  const isPublishing =
    fetcher.state !== "idle" && submittedIntent === "publish-alt";
  const isIgnoring = ignoreFetcher.state !== "idle";
  const [singleDraftInvalidated, setSingleDraftInvalidated] = useState(false);
  const effectiveRecognition = correctedPublicRecognition(manualProductFamily) || recognition;
  const recommendedKeyword = keywordCandidates({ product: image.product, productFamily: effectiveRecognition?.productFamily })[0]?.keyword || "";
  const review = batchDraftResult?.review || (!singleDraftInvalidated && fetcher.data?.operation === "generate-draft" ? fetcher.data.review : null);

  useEffect(() => {
    try {
      const savedDraft = window.localStorage.getItem(draftStorageKey);
      if (savedDraft !== null) setDraft(savedDraft);
    } catch {
      // The page still works if browser storage is unavailable.
    } finally {
      setDraftLoaded(true);
    }
  }, [draftStorageKey]);

  useEffect(() => {
    if (!draftLoaded) return;
    try {
      if (draft.trim()) {
        window.localStorage.setItem(draftStorageKey, draft);
      } else {
        window.localStorage.removeItem(draftStorageKey);
      }
    } catch {
      // Keep the in-memory draft when browser storage is unavailable.
    }
  }, [draft, draftLoaded, draftStorageKey]);

  useEffect(() => {
    if (
      fetcher.data?.operation === "recognize-product" &&
      fetcher.data.recognition
    ) {
      setRecognition(fetcher.data.recognition);
      setConfirmedProductName(safeProductName(image.product, correctedPublicRecognition(manualProductFamily) || fetcher.data.recognition));
    }
    if (fetcher.data?.operation === "generate-draft" && fetcher.data.altText && handledDraftResponse.current !== fetcher.data) {
      handledDraftResponse.current = fetcher.data;
      setDraft(fetcher.data.altText);
      setSingleDraftInvalidated(false);
      if (batchDraftResult?.altText) onDraftEdit(image.id, fetcher.data.altText);
    }
    if (fetcher.data?.operation === "publish-alt" && fetcher.data.published) {
      setCurrentAltText(fetcher.data.altText);
      setDraft("");
    }
  }, [fetcher.data, image.product, image.id, batchDraftResult?.altText, manualProductFamily, onDraftEdit]);

  useEffect(() => {
    if (!batchResult?.recognition) return;
    setRecognition(batchResult.recognition);
    setConfirmedProductName(safeProductName(image.product, correctedPublicRecognition(manualProductFamily) || batchResult.recognition));
  }, [batchResult, image.product, manualProductFamily]);

  useEffect(() => {
    if (manualProductFamily) setConfirmedProductName(SAFE_PRODUCT_NAMES[manualProductFamily] || "");
  }, [manualProductFamily]);

  useEffect(() => {
    if (batchDraftResult?.altText) setDraft(batchDraftResult.altText);
  }, [batchDraftResult]);

  useEffect(() => {
    if (!batchPublishResult?.altText) return;
    setCurrentAltText(batchPublishResult.altText);
    setDraft("");
  }, [batchPublishResult]);

  const generateDraft = () => {
    const effectiveKeyword = selectSeoKeyword(keyword, recommendedKeyword);
    fetcher.submit(
      {
        intent: "generate-draft",
        imageId: image.id,
        keyword: effectiveKeyword,
        productName: confirmedProductName,
        productFamily: effectiveRecognition?.productFamily || "",
        manualProductFamily: manualProductFamily || "",
      },
      { method: "POST" },
    );
  };

  const recognizeProduct = () => {
    if (!image.product && !manualProductFamily) {
      setRecognition(null);
      setConfirmedProductName("");
    }
    fetcher.submit(
      { intent: "recognize-product", imageId: image.id },
      { method: "POST" },
    );
  };

  const publishDraft = () => {
    const altText = draft.trim();
    if (!altText) return;

    const confirmed = window.confirm(
      `仅将这张图片的 Alt Text 更新为：\n\n${altText}\n\n确认发布到 ${shopDomain} 吗？`,
    );
    if (!confirmed) return;

    fetcher.submit(
      { intent: "publish-alt", imageId: image.id, altText },
      { method: "POST" },
    );
  };

  const editDraft = (value) => {
    setDraft(value);
    if (batchDraftResult?.altText) onDraftEdit(image.id, value);
  };

  const correctProductFamily = (family) => {
    onProductCorrection(image.id, family);
    setConfirmedProductName(safeProductName(image.product, correctedPublicRecognition(family) || recognition));
    setKeyword("");
    setDraft("");
    setSingleDraftInvalidated(true);
  };

  return (
    <s-section heading={image.filename}>
      <s-grid
        gridTemplateColumns="repeat(auto-fit, minmax(280px, 1fr))"
        gap="loose"
        alignItems="start"
      >
        <s-stack direction="block" gap="base">
          {image.url ? (
            <s-image
              src={image.url}
              alt={image.altText || image.filename}
              aspectRatio="4/3"
              objectFit="contain"
              loading="lazy"
            />
          ) : (
            <s-banner tone="warning">图片处理中</s-banner>
          )}

          <s-stack direction="inline" gap="small" alignItems="center">
            <s-badge tone={image.status === "READY" ? "success" : "info"}>
              {image.status === "READY" ? "可处理" : image.status}
            </s-badge>
            {confirmedProductName ? (
              <s-badge tone="success">{confirmedProductName}</s-badge>
            ) : null}
            <s-badge tone={image.product ? "success" : "warning"}>
              {image.product ? "Shopify 商品关联" : image.productMatch === "none" ? "公共图片" : "商品关系待确认"}
            </s-badge>
            {review ? <s-badge tone={review.tier === "auto" ? "success" : "warning"}>{review.tier === "auto" ? "可自动通过" : review.tier === "flagged" ? "生成后标记" : "必须审核"}</s-badge> : null}
          </s-stack>

          <s-box padding="base" background="subdued" borderRadius="base">
            <s-stack direction="block" gap="small">
              <s-text color="subdued">当前 Alt Text</s-text>
              <s-paragraph>{currentAltText || "未设置"}</s-paragraph>
            </s-stack>
          </s-box>
          {image.product ? <s-box padding="base" background="subdued" borderRadius="base"><s-stack direction="block" gap="small"><s-text>商品：{image.product.title}</s-text><s-text color="subdued">SKU：{image.product.sku || "未确定"} · 类型：{image.product.productType || "未设置"} · 页面：/products/{image.product.handle}</s-text></s-stack></s-box> : null}
        </s-stack>

        <s-stack direction="block" gap="base">
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-button
              variant="secondary"
              onClick={recognizeProduct}
              disabled={
                image.status !== "READY" || isGenerating || isPublishing
              }
              {...(isRecognizing ? { loading: true } : {})}
            >
              {image.product ? "核对商品" : "识别产品"}
            </s-button>

            {effectiveRecognition?.safeProductLabel ? (
              <s-badge tone={effectiveRecognition.needsReview ? "warning" : "info"}>
                {effectiveRecognition.safeProductLabel}
              </s-badge>
            ) : null}

            {!manualProductFamily && recognition?.exactModel && recognition.exactModel !== confirmedProductName ? (
              <s-button
                variant="primary"
                onClick={() =>
                  setConfirmedProductName(
                    recognition.exactModel || recognition.safeProductLabel,
                  )
                }
              >
                确认产品
              </s-button>
            ) : null}
          </s-stack>

          {!image.product && image.productMatch === "none" ? (
            <s-select
              label="修正产品类别"
              value={manualProductFamily || ""}
              disabled={isGenerating || isBatchGenerating}
              onInput={(event) => correctProductFamily(event.currentTarget.value)}
            >
              <s-option value="">使用图片识别结果</s-option>
              {Object.entries(SAFE_PRODUCT_NAMES).map(([family, name]) => (
                <s-option key={family} value={family}>{name}</s-option>
              ))}
            </s-select>
          ) : null}
          {manualProductFamily ? <s-banner tone="info">已按人工选择的产品类别处理。旧草稿已清空，请重新生成。</s-banner> : null}

          {recognition && !recognition.safeProductLabel ? (
            <s-banner tone="warning">未能确认产品</s-banner>
          ) : null}

          <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="end">
            <s-text-field
              label="SEO 关键词（不更改产品类别）"
              value={keyword}
              maxLength={100}
              placeholder={recommendedKeyword || "可选"}
              onInput={(event) => setKeyword(event.currentTarget.value)}
            />
            <s-button
              variant="secondary"
              onClick={generateDraft}
              disabled={
                image.status !== "READY" || isRecognizing || isPublishing
              }
              {...(isGenerating ? { loading: true } : {})}
            >
              生成草稿
            </s-button>
          </s-grid>

          {recommendedKeyword ? (
            <s-stack direction="inline" gap="small" alignItems="center">
              <s-text color="subdued">推荐</s-text>
              <s-badge tone="info">{recommendedKeyword}</s-badge>
            </s-stack>
          ) : null}
          {(batchDraftResult?.imageType || (!singleDraftInvalidated && fetcher.data?.imageType)) ? <s-badge tone="info">图片用途：{IMAGE_TYPES[batchDraftResult?.imageType || fetcher.data?.imageType] || "待确认"}</s-badge> : null}
          {review?.reasons?.length ? <s-banner tone="warning">{review.reasons.join("；")}</s-banner> : null}

          {fetcher.data?.error ? (
            <s-banner tone="critical">{fetcher.data.error}</s-banner>
          ) : null}
          {batchResult?.error ? (
            <s-banner tone="critical">
              批量识别失败：{batchResult.error}
            </s-banner>
          ) : null}
          {!singleDraftInvalidated && fetcher.data?.operation === "generate-draft" &&
          fetcher.data.altText ? (
            <s-banner tone={fetcher.data.keywordApplied ? "success" : "info"}>
              {fetcher.data.keywordApplied
                ? "草稿已生成并使用关键词"
                : "草稿已生成"}
              {fetcher.data.warning ? ` ${fetcher.data.warning}` : ""}
            </s-banner>
          ) : null}
          {fetcher.data?.operation === "publish-alt" &&
          fetcher.data.published ? (
            <s-banner tone="success">已发布到店铺</s-banner>
          ) : null}

          <s-text-area
            label="Alt Text 草稿"
            value={draft}
            rows={4}
            maxLength={512}
            placeholder="生成或输入 Alt Text"
            onInput={(event) => editDraft(event.currentTarget.value)}
          />

          <s-stack direction="inline" gap="base" alignItems="center">
            <s-text color="subdued">{draft.length}/512</s-text>
            {confirmedProductName ? <s-button variant="tertiary" onClick={() => editDraft(addSafeProductNameToDraft(draft, confirmedProductName, effectiveRecognition?.productFamily || image.product?.family))}>采用安全产品名称</s-button> : null}
            <s-button variant="tertiary" onClick={() => editDraft(draft.replace(/\b(?:InstaCool|InstaShower|InstaHeat|HybridShower)\s+(?:Ultra|Max|Pro|Plus|Go|\d+(?:\s+Plus|\s+Pro)?)\b/gi, "").replace(/\s+/g, " ").trim())}>删除疑似型号</s-button>
            <s-button variant="tertiary" onClick={() => editDraft("")}>
              清除
            </s-button>
            <s-button
              variant="primary"
              tone="critical"
              onClick={publishDraft}
              disabled={
                !publishEnabled ||
                !draft.trim() ||
                draft.trim() === currentAltText ||
                image.status !== "READY" ||
                isGenerating ||
                isRecognizing
              }
              {...(isPublishing ? { loading: true } : {})}
            >
              发布到店铺
            </s-button>
            <s-button
              variant="tertiary"
              disabled={isIgnoring || isPublishing || isGenerating || isRecognizing}
              {...(isIgnoring ? { loading: true } : {})}
              onClick={() => ignoreFetcher.submit({ intent: "ignore-image", imageId: image.id }, { method: "POST" })}
            >
              无需 Alt Text · 移出队列
            </s-button>
          </s-stack>
          {batchDraftResult?.altText ? (
            <s-stack direction="inline" gap="small" alignItems="center">
              {batchDraftResult.review?.tier === "auto" && !batchDraftEdited ? (
                <s-badge tone="success">已加入批量发布</s-badge>
              ) : (
                <s-button
                  variant={approvedForBatch ? "secondary" : "primary"}
                  disabled={!isAltTextLengthValid(draft) || isPublishing || isGenerating}
                  onClick={() => onToggleBatchApproval(image.id)}
                >
                  {approvedForBatch ? "取消批量发布" : "审核无误，加入批量发布"}
                </s-button>
              )}
            </s-stack>
          ) : null}
          {ignoreFetcher.data?.error ? <s-banner tone="critical">{ignoreFetcher.data.error}</s-banner> : null}
        </s-stack>
      </s-grid>
    </s-section>
  );
}

export default function Index() {
  const { images, publishEnabled, shopDomain, skippedExisting, skippedIgnored, ignored } =
    useLoaderData();
  const recognizeFetcher = useFetcher();
  const generateFetcher = useFetcher();
  const publishFetcher = useFetcher();
  const restoreFetcher = useFetcher();
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const [batchResults, setBatchResults] = useState(new Map());
  const [batchDrafts, setBatchDrafts] = useState(new Map());
  const [batchPublished, setBatchPublished] = useState(new Map());
  const [draftOverrides, setDraftOverrides] = useState(new Map());
  const [approvedDraftIds, setApprovedDraftIds] = useState(new Set());
  const [productCorrections, setProductCorrections] = useState(new Map());

  useEffect(() => {
    const restored = new Map();
    for (const image of images) {
      if (image.product || image.productMatch !== "none") continue;
      try {
        const family = window.localStorage.getItem(`fogatti-product-family:${shopDomain}:${image.id}`);
        if (correctedPublicRecognition(family)) restored.set(image.id, family);
      } catch {
        // Manual corrections remain available in memory if storage is blocked.
      }
    }
    setProductCorrections(restored);
  }, [images, shopDomain]);

  const onProductCorrection = useCallback((imageId, family) => {
    const correctedFamily = correctedPublicRecognition(family) ? family : "";
    setProductCorrections((previous) => {
      const next = new Map(previous);
      if (correctedFamily) next.set(imageId, correctedFamily);
      else next.delete(imageId);
      return next;
    });
    try {
      const key = `fogatti-product-family:${shopDomain}:${imageId}`;
      if (correctedFamily) window.localStorage.setItem(key, correctedFamily);
      else window.localStorage.removeItem(key);
    } catch {
      // Keep the correction in memory when storage is blocked.
    }
    setBatchDrafts((previous) => { const next = new Map(previous); next.delete(imageId); return next; });
    setDraftOverrides((previous) => { const next = new Map(previous); next.delete(imageId); return next; });
    setApprovedDraftIds((previous) => { const next = new Set(previous); next.delete(imageId); return next; });
  }, [shopDomain]);

  const onDraftEdit = useCallback((imageId, value) => {
    setDraftOverrides((previous) => new Map(previous).set(imageId, value));
    setApprovedDraftIds((previous) => {
      const next = new Set(previous);
      next.delete(imageId);
      return next;
    });
  }, []);

  const onToggleBatchApproval = useCallback((imageId) => {
    setApprovedDraftIds((previous) => {
      const next = new Set(previous);
      if (next.has(imageId)) next.delete(imageId);
      else next.add(imageId);
      return next;
    });
  }, []);

  useEffect(() => {
    if (recognizeFetcher.data?.operation !== "recognize-products") return;
    setBatchResults(
      new Map(
        (recognizeFetcher.data.results || []).map((result) => [
          result.imageId,
          result,
        ]),
      ),
    );
    setBatchDrafts(new Map());
    setBatchPublished(new Map());
    setDraftOverrides(new Map());
    setApprovedDraftIds(new Set());
  }, [recognizeFetcher.data]);

  useEffect(() => {
    if (generateFetcher.data?.operation !== "generate-drafts") return;
    setBatchDrafts(
      new Map(
        (generateFetcher.data.results || []).map((result) => [
          result.imageId,
          result,
        ]),
      ),
    );
    setBatchPublished(new Map());
    setDraftOverrides(new Map());
    setApprovedDraftIds(new Set());
  }, [generateFetcher.data]);

  useEffect(() => {
    if (publishFetcher.data?.operation !== "publish-alts") return;
    setBatchPublished(
      new Map(
        (publishFetcher.data.results || []).map((result) => [
          result.imageId,
          result,
        ]),
      ),
    );
  }, [publishFetcher.data]);

  const isBatchRecognizing = recognizeFetcher.state !== "idle";
  const isBatchGenerating = generateFetcher.state !== "idle";
  const isBatchPublishing = publishFetcher.state !== "idle";
  const isBatchBusy =
    isBatchRecognizing || isBatchGenerating || isBatchPublishing;
  const filteredImages = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return images.filter((image) => {
      if (!showAll && batchDrafts.size && batchDrafts.get(image.id)?.review?.tier === "auto") return false;
      return !query || `${image.filename} ${image.altText} ${image.product?.title || ""}`.toLocaleLowerCase().includes(query);
    });
  }, [images, search, batchDrafts, showAll]);

  const missingAltCount = images.length;
  const readyCount = images.filter((image) => image.status === "READY").length;
  const recognizedCount = new Set([
    ...[...batchResults.entries()].filter(([, result]) => result.recognition).map(([imageId]) => imageId),
    ...productCorrections.keys(),
  ]).size;
  const publishableDrafts = collectPublishableDrafts({ images, results: batchDrafts, overrides: draftOverrides, approvedIds: approvedDraftIds });
  const draftCount = publishableDrafts.length;
  const generatedCount = [...batchDrafts.values()].filter((result) => result.altText).length;
  const reviewableDrafts = [...batchDrafts.entries()]
    .map(([imageId, result]) => ({
      imageId,
      result,
      altText: String(draftOverrides.has(imageId) ? draftOverrides.get(imageId) : result.altText || "").trim(),
    }))
    .filter(({ imageId, result, altText }) =>
      images.some((image) => image.id === imageId && image.status === "READY") &&
      (result.review?.tier !== "auto" || draftOverrides.has(imageId)) &&
      isAltTextLengthValid(altText) &&
      !approvedDraftIds.has(imageId),
    );

  const startBatchRecognition = () => {
    setBatchResults(new Map());
    setBatchDrafts(new Map());
    setBatchPublished(new Map());
    setDraftOverrides(new Map());
    setApprovedDraftIds(new Set());
    recognizeFetcher.submit(
      { intent: "recognize-products" },
      { method: "POST" },
    );
  };

  const startBatchGeneration = () => {
    const recognitions = Object.fromEntries(
      [...batchResults.entries()]
        .filter(([, result]) => result.recognition)
        .map(([imageId, result]) => [imageId, result.recognition]),
    );
    generateFetcher.submit(
      { intent: "generate-drafts", recognitions: JSON.stringify(recognitions), corrections: JSON.stringify(Object.fromEntries(productCorrections)) },
      { method: "POST" },
    );
  };

  const approveReviewableDrafts = () => {
    if (!reviewableDrafts.length) return;
    const list = reviewableDrafts.map(({ imageId, result, altText }) =>
      `${images.find((image) => image.id === imageId)?.filename || imageId}\n${altText}\n${result.review?.reasons?.join("；") || "人工修改的草稿"}`,
    ).join("\n\n");
    if (!window.confirm(`请核对以下 ${reviewableDrafts.length} 条草稿。确认后会加入批量发布清单，尚不会写入 Shopify。\n\n${list}\n\n确认已审核这些草稿吗？`)) return;
    setApprovedDraftIds((previous) => new Set([...previous, ...reviewableDrafts.map(({ imageId }) => imageId)]));
  };

  const startBatchPublish = () => {
    const drafts = Object.fromEntries(publishableDrafts.map(({ imageId, altText }) => [imageId, altText]));
    const count = Object.keys(drafts).length;
    if (!count) return;
    if (
      !window.confirm(
        `发布前变更清单（${count} 张）：\n\n${publishableDrafts.map(({ imageId, altText, manuallyApproved }) => `${images.find((image) => image.id === imageId)?.filename || imageId} [${manuallyApproved ? "人工审核" : "自动通过"}]: ${altText}`).join("\n")}\n\n确认发布到 ${shopDomain} 吗？`,
      )
    ) {
      return;
    }
    publishFetcher.submit(
      { intent: "publish-alts", drafts: JSON.stringify(drafts) },
      { method: "POST" },
    );
  };

  return (
    <s-page heading="Alt Text 仪表盘" inlineSize="large">
      <s-stack direction="inline" gap="small" alignItems="center">
        <s-badge tone="info">{shopDomain}</s-badge>
        <s-badge tone={publishEnabled ? "warning" : "neutral"}>
          {publishEnabled ? "店铺发布已开启" : "发布已锁定"}
        </s-badge>
      </s-stack>

      <s-grid
        gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))"
        gap="base"
      >
        <s-section>
          <s-stack direction="block" gap="small">
            <s-text color="subdued">图片</s-text>
            <s-heading>{images.length}</s-heading>
          </s-stack>
        </s-section>
        <s-section>
          <s-stack direction="block" gap="small">
            <s-text color="subdued">待完善</s-text>
            <s-heading>{missingAltCount}</s-heading>
          </s-stack>
        </s-section>
        <s-section>
          <s-stack direction="block" gap="small">
            <s-text color="subdued">已自动跳过</s-text>
            <s-heading>{skippedExisting}</s-heading>
          </s-stack>
        </s-section>
        <s-section>
          <s-stack direction="block" gap="small">
            <s-text color="subdued">可处理</s-text>
            <s-heading>{readyCount}</s-heading>
          </s-stack>
        </s-section>
        <s-section>
          <s-stack direction="block" gap="small">
            <s-text color="subdued">已设为无需 Alt Text</s-text>
            <s-heading>{ignored.length}</s-heading>
          </s-stack>
        </s-section>
      </s-grid>

      <s-section heading="图片队列">
        <s-stack direction="block" gap="base">
          <s-grid
            gridTemplateColumns="minmax(240px, 1fr) auto"
            gap="base"
            alignItems="end"
          >
            <s-search-field
              label="搜索图片"
              labelAccessibilityVisibility="exclusive"
              placeholder="搜索文件名或 Alt Text"
              value={search}
              onInput={(event) => setSearch(event.currentTarget.value)}
            />
            <s-button variant="tertiary" onClick={() => setShowAll(!showAll)}>{showAll ? "只看异常" : "显示全部"}</s-button>
          </s-grid>
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-button
              variant="primary"
              disabled={isBatchBusy || readyCount === 0}
              {...(isBatchRecognizing ? { loading: true } : {})}
              onClick={startBatchRecognition}
            >
              一键识别产品
            </s-button>
            <s-button
              variant="secondary"
              disabled={isBatchBusy || recognizedCount === 0}
              {...(isBatchGenerating ? { loading: true } : {})}
              onClick={startBatchGeneration}
            >
              一键生成 Alt Text
            </s-button>
            <s-button
              variant="secondary"
              disabled={isBatchBusy || reviewableDrafts.length === 0}
              onClick={approveReviewableDrafts}
            >
              批量确认草稿{reviewableDrafts.length ? `（${reviewableDrafts.length}）` : ""}
            </s-button>
            <s-button
              variant="primary"
              tone="critical"
              disabled={!publishEnabled || isBatchBusy || draftCount === 0}
              {...(isBatchPublishing ? { loading: true } : {})}
              onClick={startBatchPublish}
            >
              一键发布到店铺{draftCount ? `（${draftCount}）` : ""}
            </s-button>
          </s-stack>
          <s-text color="subdued">
            {generatedCount === 0
              ? "先识别并生成 Alt Text 草稿，发布按钮随后可用。"
              : draftCount === 0
                ? "草稿已生成；需要审核的图片请在图片卡片中确认后加入批量发布。"
                : `已有 ${draftCount} 条草稿可批量发布；修改过的草稿需重新确认。`}
          </s-text>

          {recognizeFetcher.data?.operation === "recognize-products" ? (
            recognizeFetcher.data.error ? (
              <s-banner tone="critical">{recognizeFetcher.data.error}</s-banner>
            ) : (
              <s-banner
                tone={recognizeFetcher.data.failedCount ? "warning" : "success"}
              >
                已识别 {recognizeFetcher.data.recognizedCount} 张
                {recognizeFetcher.data.failedCount
                  ? `，${recognizeFetcher.data.failedCount} 张失败`
                  : ""}
              </s-banner>
            )
          ) : null}
          {generateFetcher.data?.operation === "generate-drafts" ? (
            generateFetcher.data.error ? (
              <s-banner tone="critical">{generateFetcher.data.error}</s-banner>
            ) : (
              <s-banner
                tone={generateFetcher.data.failedCount ? "warning" : "success"}
              >
                已生成 {generateFetcher.data.generatedCount} 条草稿
                {generateFetcher.data.failedCount
                  ? `，${generateFetcher.data.failedCount} 张失败`
                  : ""}
              </s-banner>
            )
          ) : null}
          {publishFetcher.data?.operation === "publish-alts" ? (
            publishFetcher.data.error ? (
              <s-banner tone="critical">{publishFetcher.data.error}</s-banner>
            ) : (
              <s-banner tone="success">
                已发布 {publishFetcher.data.publishedCount} 张图片
              </s-banner>
            )
          ) : null}
        </s-stack>
      </s-section>

      <s-section heading="无需 Alt Text 的图片">
        <s-stack direction="block" gap="small">
          <s-paragraph>这些图片只从本应用的待处理队列移除，Shopify 原图和商品仍保留。当前队列跳过 {skippedIgnored} 张。</s-paragraph>
          <s-button variant="tertiary" onClick={() => setShowIgnored(!showIgnored)}>{showIgnored ? "收起" : `查看已忽略（${ignored.length}）`}</s-button>
          {restoreFetcher.data?.error ? <s-banner tone="critical">{restoreFetcher.data.error}</s-banner> : null}
          {showIgnored ? ignored.length ? ignored.map((entry) => (
            <s-stack key={entry.imageId} direction="inline" gap="small" alignItems="center">
              <s-text>{entry.filename}</s-text>
              <s-button variant="tertiary" disabled={restoreFetcher.state !== "idle"} onClick={() => restoreFetcher.submit({ intent: "restore-image", imageId: entry.imageId }, { method: "POST" })}>恢复到待处理队列</s-button>
            </s-stack>
          )) : <s-paragraph>暂无已忽略图片</s-paragraph> : null}
        </s-stack>
      </s-section>

      {filteredImages.length ? (
        <s-stack direction="block" gap="base">
          {filteredImages.map((image) => (
            <ImageCard
              key={image.id}
              image={image}
              publishEnabled={publishEnabled}
              shopDomain={shopDomain}
              batchResult={batchResults.get(image.id)}
              batchDraftResult={batchDrafts.get(image.id)}
              batchPublishResult={batchPublished.get(image.id)}
              batchDraftEdited={draftOverrides.has(image.id)}
              approvedForBatch={approvedDraftIds.has(image.id)}
              manualProductFamily={productCorrections.get(image.id) || ""}
              isBatchGenerating={isBatchGenerating}
              onDraftEdit={onDraftEdit}
              onToggleBatchApproval={onToggleBatchApproval}
              onProductCorrection={onProductCorrection}
            />
          ))}
        </s-stack>
      ) : (
        <s-section>
          <s-paragraph>没有匹配的图片</s-paragraph>
        </s-section>
      )}
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
