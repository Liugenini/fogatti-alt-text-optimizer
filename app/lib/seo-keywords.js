const SEO_KEYWORDS_BY_PRODUCT_FAMILY = {
  rv_air_conditioner: "Fogatti RV air conditioner",
  rv_furnace: "Fogatti RV furnace",
  rv_range_hood: "Fogatti RV range hood",
  rv_stove_oven: "Fogatti RV stove and oven",
  rv_tankless_water_heater: "Fogatti RV tankless water heater",
};

export function getRecommendedSeoKeyword(productFamily) {
  return SEO_KEYWORDS_BY_PRODUCT_FAMILY[String(productFamily || "").trim()] || "";
}

export function selectSeoKeyword(customKeyword, recommendedKeyword) {
  return String(customKeyword || "").trim() || String(recommendedKeyword || "").trim();
}
