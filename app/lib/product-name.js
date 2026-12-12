export const SAFE_PRODUCT_NAMES = {
  rv_air_conditioner: "Fogatti RV air conditioner",
  rv_rooftop_air_conditioner: "Fogatti RV rooftop air conditioner",
  rv_window_air_conditioner: "Fogatti RV window air conditioner",
  rv_tankless_water_heater: "Fogatti RV tankless water heater",
  rv_tank_water_heater: "Fogatti RV water heater",
  portable_water_heater: "Fogatti portable water heater",
  rv_water_heater_door: "Fogatti RV water heater door",
  rv_furnace: "Fogatti RV furnace",
  rv_range_hood: "Fogatti RV range hood",
  rv_stove_oven: "Fogatti RV stove and oven",
  rv_cooktop: "Fogatti RV cooktop",
};

const GENERIC_PRODUCT_TERMS = {
  rv_air_conditioner: /\b(?:air conditioner|ac unit)\b/i,
  rv_rooftop_air_conditioner: /\b(?:rooftop air conditioner|roof air conditioner|air conditioner|ac unit)\b/i,
  rv_window_air_conditioner: /\b(?:window air conditioner|air conditioner|ac unit)\b/i,
  rv_tankless_water_heater: /\b(?:water heater)\b/i,
  rv_tank_water_heater: /\b(?:water heater)\b/i,
  portable_water_heater: /\b(?:water heater)\b/i,
  rv_water_heater_door: /\b(?:water heater door|access door|door)\b/i,
  rv_furnace: /\b(?:furnace|heater)\b/i,
  rv_range_hood: /\brange hood\b/i,
  rv_stove_oven: /\b(?:stove and oven|stove|oven)\b/i,
  rv_cooktop: /\b(?:cooktop|stove)\b/i,
};

export function safeProductName(product, recognition) {
  if (product?.title?.trim()) return product.title.trim();
  return SAFE_PRODUCT_NAMES[recognition?.productFamily] || "";
}

export function normalizePublicRecognition(classification, recognition = {}) {
  const productFamily = classification?.family || "unknown";
  const safeProductLabel = SAFE_PRODUCT_NAMES[productFamily] || "";
  const confidence = [classification?.confidence, recognition.confidence].includes("low") ? "low" : [classification?.confidence, recognition.confidence].includes("medium") ? "medium" : classification?.confidence || "low";
  return {
    productFamily,
    exactModel: String(recognition.exactModel || "").trim(),
    confidence,
    visibleEvidence: String(recognition.visibleEvidence || classification?.visibleEvidence || "").trim(),
    safeProductLabel,
    needsReview: true,
    source: "vision",
  };
}

export function correctedPublicRecognition(family) {
  if (!Object.hasOwn(SAFE_PRODUCT_NAMES, family)) return null;
  return {
    productFamily: family,
    exactModel: "",
    confidence: "high",
    visibleEvidence: "人工修正产品类别",
    safeProductLabel: SAFE_PRODUCT_NAMES[family],
    needsReview: true,
    source: "manual",
  };
}

const CONFLICTING_CATEGORIES = {
  rv_air_conditioner: /\b(?:water heater|furnace|range hood|stove|oven|cooktop)\b/i,
  rv_rooftop_air_conditioner: /\b(?:water heater|furnace|range hood|stove|oven|cooktop)\b/i,
  rv_window_air_conditioner: /\b(?:water heater|furnace|range hood|stove|oven|cooktop)\b/i,
  rv_furnace: /\b(?:water heater|air conditioner|range hood|stove|oven|cooktop)\b/i,
  rv_tankless_water_heater: /\b(?:furnace|air conditioner|range hood|stove|oven|cooktop)\b/i,
  rv_tank_water_heater: /\b(?:furnace|air conditioner|range hood|stove|oven|cooktop)\b/i,
  portable_water_heater: /\b(?:furnace|air conditioner|range hood|stove|oven|cooktop)\b/i,
  rv_water_heater_door: /\b(?:furnace|air conditioner|range hood|stove|oven|cooktop)\b/i,
  rv_range_hood: /\b(?:water heater|furnace|air conditioner|stove|oven|cooktop)\b/i,
  rv_stove_oven: /\b(?:water heater|furnace|air conditioner|range hood)\b/i,
  rv_cooktop: /\b(?:water heater|furnace|air conditioner|range hood)\b/i,
};

export function containsConflictingCategory(altText, family) {
  return Boolean(CONFLICTING_CATEGORIES[family]?.test(String(altText || "")));
}

export function addSafeProductNameToDraft(draft, name, family) {
  const text = String(draft || "").trim();
  if (!name || !text || text.toLowerCase().includes(name.toLowerCase())) return text;
  const term = GENERIC_PRODUCT_TERMS[family];
  if (term?.test(text)) return text.replace(term, name);
  return `${name} in ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}
