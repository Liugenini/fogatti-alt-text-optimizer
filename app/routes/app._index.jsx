/* eslint-disable react/prop-types */
/* global process */
import { useEffect, useMemo, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import {
  generateAltTextDraft,
  isAltTextLengthValid,
} from "../lib/deepseek.server";
import { recognizeFogattiProduct } from "../lib/product-recognition.server";
import {
  assertPublishStoreAllowed,
  isPublishStoreAllowed,
} from "../lib/publishing.server";
import {
  getRecommendedSeoKeyword,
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
  };
}

async function loadMissingAltImages(admin, limit = IMAGE_BATCH_SIZE) {
  const images = [];
  let after = null;
  let skippedExisting = 0;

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
      images.push(node);
      if (images.length === limit) break;
    }

    if (!connection?.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
    if (!after) break;
  }

  return { images, skippedExisting };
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

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const { images, skippedExisting } = await loadMissingAltImages(admin);
  const allowedPublishStore =
    process.env.ALT_TEXT_PUBLISH_STORE?.trim().toLowerCase() || "";

  return {
    images: images.map(normalizeImage),
    skippedExisting,
    shopDomain: session.shop,
    publishEnabled: isPublishStoreAllowed(session.shop, allowedPublishStore),
  };
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");
  const imageId = String(formData.get("imageId") || "");

  try {
    if (intent === "recognize-products") {
      const { images } = await loadMissingAltImages(admin);
      const readyImages = images.filter(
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
      const { images } = await loadMissingAltImages(admin);
      const readyImages = images.filter(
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

          const recognition = recognitions[image.id];
          if (!recognition) {
            return {
              imageId: image.id,
              error: "缺少产品识别结果，请重新一键识别。",
            };
          }

          const productName = recognition.needsReview
            ? ""
            : String(
                recognition.exactModel || recognition.safeProductLabel || "",
              ).slice(0, 160);
          const keyword = getRecommendedSeoKeyword(recognition.productFamily);

          try {
            const draft = await generateAltTextDraft({
              imageUrl,
              keyword,
              productName,
              currentAltText: "",
            });
            return {
              imageId: image.id,
              ...draft,
              keywordUsed: keyword,
              productName,
            };
          } catch (error) {
            return { imageId: image.id, error: error.message };
          }
        },
      );

      return {
        operation: intent,
        results,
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
      const { images } = await loadMissingAltImages(admin);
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

    const response = await admin.graphql(IMAGE_FOR_DRAFT_QUERY, {
      variables: { id: imageId },
    });
    const data = await readGraphqlResponse(response, "读取待分析图片");
    const image = data.node;

    if (!image?.id || image.fileStatus !== "READY") {
      return { operation: intent, error: "图片不存在或尚未处于 READY 状态。" };
    }

    if (intent === "generate-draft") {
      const keyword = String(formData.get("keyword") || "")
        .trim()
        .slice(0, 100);
      const productName = String(formData.get("productName") || "")
        .trim()
        .slice(0, 160);
      const imageUrl = image.image?.url || image.originalSource?.url;
      if (!imageUrl) {
        return { operation: intent, error: "Shopify 暂未提供这张图片的 URL。" };
      }

      const draft = await generateAltTextDraft({
        imageUrl,
        keyword,
        productName,
        currentAltText: image.alt || "",
      });
      return { operation: intent, ...draft, keywordUsed: keyword };
    }

    if (intent === "recognize-product") {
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
}) {
  const fetcher = useFetcher();
  const [keyword, setKeyword] = useState("");
  const [draft, setDraft] = useState("");
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [currentAltText, setCurrentAltText] = useState(image.altText);
  const [recognition, setRecognition] = useState(null);
  const [confirmedProductName, setConfirmedProductName] = useState("");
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
  const recommendedKeyword = confirmedProductName
    ? getRecommendedSeoKeyword(recognition?.productFamily)
    : "";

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
      setConfirmedProductName("");
    }
    if (fetcher.data?.operation === "generate-draft" && fetcher.data.altText) {
      setDraft(fetcher.data.altText);
    }
    if (fetcher.data?.operation === "publish-alt" && fetcher.data.published) {
      setCurrentAltText(fetcher.data.altText);
      setDraft("");
    }
  }, [fetcher.data]);

  useEffect(() => {
    if (!batchResult?.recognition) return;
    setRecognition(batchResult.recognition);
    setConfirmedProductName(
      batchResult.recognition.needsReview
        ? ""
        : batchResult.recognition.exactModel ||
            batchResult.recognition.safeProductLabel ||
            "",
    );
  }, [batchResult]);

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
      },
      { method: "POST" },
    );
  };

  const recognizeProduct = () => {
    setRecognition(null);
    setConfirmedProductName("");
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
          </s-stack>

          <s-box padding="base" background="subdued" borderRadius="base">
            <s-stack direction="block" gap="small">
              <s-text color="subdued">当前 Alt Text</s-text>
              <s-paragraph>{currentAltText || "未设置"}</s-paragraph>
            </s-stack>
          </s-box>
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
              识别产品
            </s-button>

            {recognition?.safeProductLabel ? (
              <s-badge tone={recognition.needsReview ? "warning" : "info"}>
                {recognition.safeProductLabel}
              </s-badge>
            ) : null}

            {recognition?.safeProductLabel && !confirmedProductName ? (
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

          {recognition && !recognition.safeProductLabel ? (
            <s-banner tone="warning">未能确认产品</s-banner>
          ) : null}

          <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="end">
            <s-text-field
              label="SEO 关键词"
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

          {fetcher.data?.error ? (
            <s-banner tone="critical">{fetcher.data.error}</s-banner>
          ) : null}
          {batchResult?.error ? (
            <s-banner tone="critical">
              批量识别失败：{batchResult.error}
            </s-banner>
          ) : null}
          {fetcher.data?.operation === "generate-draft" &&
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
            onInput={(event) => setDraft(event.currentTarget.value)}
          />

          <s-stack direction="inline" gap="base" alignItems="center">
            <s-text color="subdued">{draft.length}/512</s-text>
            <s-button variant="tertiary" onClick={() => setDraft("")}>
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
          </s-stack>
        </s-stack>
      </s-grid>
    </s-section>
  );
}

export default function Index() {
  const { images, publishEnabled, shopDomain, skippedExisting } =
    useLoaderData();
  const recognizeFetcher = useFetcher();
  const generateFetcher = useFetcher();
  const publishFetcher = useFetcher();
  const [search, setSearch] = useState("");
  const [batchResults, setBatchResults] = useState(new Map());
  const [batchDrafts, setBatchDrafts] = useState(new Map());
  const [batchPublished, setBatchPublished] = useState(new Map());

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
    if (!query) return images;
    return images.filter((image) =>
      `${image.filename} ${image.altText}`.toLocaleLowerCase().includes(query),
    );
  }, [images, search]);

  const missingAltCount = images.length;
  const readyCount = images.filter((image) => image.status === "READY").length;
  const recognizedCount = [...batchResults.values()].filter(
    (result) => result.recognition,
  ).length;
  const draftCount = [...batchDrafts.values()].filter(
    (result) => result.altText,
  ).length;

  const startBatchRecognition = () => {
    setBatchResults(new Map());
    setBatchDrafts(new Map());
    setBatchPublished(new Map());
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
      { intent: "generate-drafts", recognitions: JSON.stringify(recognitions) },
      { method: "POST" },
    );
  };

  const startBatchPublish = () => {
    const drafts = Object.fromEntries(
      [...batchDrafts.entries()]
        .filter(([, result]) => result.altText)
        .map(([imageId, result]) => [imageId, result.altText]),
    );
    const count = Object.keys(drafts).length;
    if (!count) return;
    if (
      !window.confirm(
        `即将把 ${count} 张图片的 Alt Text 发布到 ${shopDomain}。\n\n已有 Alt Text 的图片不会被修改。确认发布吗？`,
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
      </s-grid>

      <s-section heading="图片队列">
        <s-stack direction="block" gap="base">
          <s-grid
            gridTemplateColumns="minmax(240px, 1fr) auto auto auto"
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
              variant="primary"
              tone="critical"
              disabled={!publishEnabled || isBatchBusy || draftCount === 0}
              {...(isBatchPublishing ? { loading: true } : {})}
              onClick={startBatchPublish}
            >
              一键发布到店铺
            </s-button>
          </s-grid>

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
