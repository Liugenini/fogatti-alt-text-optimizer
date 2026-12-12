import source from "./seo-keywords.source.js";

function familyForEntry(entry) {
  const text = `${entry.keyword} ${entry.url}`.toLowerCase();
  if (/range.?hood/.test(text)) return "rv_range_hood";
  if (/stove|oven|cooktop/.test(text)) return "rv_stove_oven";
  if (/furnace|propane heater|rv heater/.test(text)) return "rv_furnace";
  if (/air.?condition|\bac\b|ac unit|ac for|instacool/.test(text)) return "rv_air_conditioner";
  if (/water.?heater|instashower|hybridshower/.test(text)) return "rv_tankless_water_heater";
  return "";
}

export const SEO_KEYWORD_LIBRARY = source
  .map((entry) => ({ ...entry, family: familyForEntry(entry) }))
  .filter((entry) => entry.family);

function compatibleWithProduct(entry, product) {
  const keyword = entry.keyword.toLowerCase();
  const detail = `${product?.title || ""} ${product?.handle || ""} ${product?.productType || ""}`.toLowerCase();
  if (/window/.test(keyword) && !/window/.test(detail)) return false;
  if (/roof|rooftop/.test(keyword) && !/roof|rooftop/.test(detail)) return false;
  if (/portable/.test(keyword) && !/portable|outdoor|go\b/.test(detail)) return false;
  if (/\b6 gal|6 gallon|six gallon/.test(keyword) && !/\b6 gal|6 gallon|six gallon/.test(detail)) return false;
  if (/10 gallon/.test(keyword) && !/10 gallon/.test(detail)) return false;
  if (/15000|15,000/.test(keyword) && !/15000|15,000/.test(detail)) return false;
  if (/13 500|13500|13,500/.test(keyword) && !/13 500|13500|13,500/.test(detail)) return false;
  if (/propane|\blp\b|gas/.test(keyword) && !/propane|\blp\b|gas/.test(detail)) return false;
  if (/electric/.test(keyword) && !/electric/.test(detail)) return false;
  if (/tankless/.test(keyword) && /hybridshower|\b6 gallon|\b10 gallon/.test(detail)) return false;
  const path = new URL(entry.url).pathname;
  if (path.startsWith("/products/") && product?.handle && path !== `/products/${product.handle}`) return false;
  return true;
}

export function keywordCandidates({ product, productFamily, imageType = "product_main" } = {}) {
  const family = product?.family || productFamily || "";
  if (!family || imageType === "promo") return [];
  return SEO_KEYWORD_LIBRARY
    .filter((entry) => entry.family === family && compatibleWithProduct(entry, product))
    .map((entry) => {
      const path = new URL(entry.url).pathname;
      const pageMatch = product?.handle && path === `/products/${product.handle}`;
      const score = (pageMatch ? 100 : 0) + Math.log10(entry.volume + 1) * 10 + (entry.position > 3 ? 5 : 0) - (entry.position > 20 ? 10 : 0);
      return { ...entry, score };
    })
    .sort((a, b) => b.score - a.score);
}

export function getRecommendedSeoKeyword(productFamily) {
  return keywordCandidates({ productFamily })[0]?.keyword || "";
}

export function selectSeoKeyword(customKeyword, recommendedKeyword) {
  return String(customKeyword || "").trim() || String(recommendedKeyword || "").trim();
}
