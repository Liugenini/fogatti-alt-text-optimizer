const MODEL_TERMS = /\b(instacool|instashower|instaheat|hybridshower)\s*(?:ultra|max|pro|plus|go|\d+(?:\s*plus|\s*pro)?)?\b|\b\d{2},?\d{3}\s*btu\b/gi;

export const IMAGE_TYPES = {
  product_main: "商品主图",
  lifestyle: "生活场景图",
  detail: "功能细节图",
  installation: "安装图",
  specification: "参数或结构图",
  promo: "促销海报",
  comparison: "对比图",
};

function modelTerms(value) {
  return [...String(value || "").toLowerCase().matchAll(MODEL_TERMS)].map((match) => match[0].replace(/\s+/g, " "));
}

export function evaluateDraft({ image, draft, duplicate = false, repeatedKeyword = false }) {
  const reasons = [];
  const product = image.product;
  if (image.productMatch !== "exact") reasons.push("未确认唯一商品关联");
  if (product?.variantAmbiguous) reasons.push("商品变体或 SKU 不唯一");
  if (draft?.visualConflict) reasons.push("图片与商品资料冲突");
  if (draft?.imageType === "unknown") reasons.push("图片用途不确定");
  if (draft?.confidence === "low") reasons.push("视觉判断置信度低");
  if (draft?.confidence === "medium") reasons.push("视觉判断需抽查");
  if (draft?.manualProductFamily) reasons.push("产品类别由人工修正，请核对草稿");
  if (duplicate) reasons.push("Alt Text 与队列中的其他图片重复");
  if (repeatedKeyword) reasons.push("相邻商品图片重复使用同一关键词");
  const known = `${product?.title || ""} ${product?.variantTitle || ""} ${product?.sku || ""}`.toLowerCase();
  if (product && modelTerms(draft?.altText).some((term) => !known.includes(term))) {
    reasons.push("草稿包含商品资料中没有的型号或规格");
  }
  if (!product && draft?.recognition?.needsReview) reasons.push("仅识别到产品类别");
  const tier = reasons.length ? (reasons.some((reason) => /冲突|没有的型号|未确认唯一|置信度低/.test(reason)) ? "review" : "flagged") : "auto";
  return { tier, reasons };
}

export function flagDuplicateDrafts(results) {
  const seen = new Map();
  return results.map((result) => {
    if (!result.altText) return result;
    const key = result.altText.toLowerCase().replace(/\s+/g, " ").trim();
    const duplicate = seen.has(key);
    seen.set(key, result.imageId);
    return { ...result, duplicate };
  });
}
