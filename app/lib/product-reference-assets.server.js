import instaCoolMax from "../assets/product-references/instacool-max.webp?inline";
import instaCoolUltra from "../assets/product-references/instacool-ultra.webp?inline";
import instaHeatFurnace from "../assets/product-references/instaheat-furnace-generic.jpg?inline";
import instaShower7 from "../assets/product-references/instashower-7.webp?inline";
import instaShower8Plus from "../assets/product-references/instashower-8-plus.webp?inline";
import instaShower9Pro from "../assets/product-references/instashower-9-pro.webp?inline";
import instaShowerUltra from "../assets/product-references/instashower-ultra.webp?inline";
import rvRangeHood from "../assets/product-references/rv-range-hood.webp?inline";
import rvStoveOven from "../assets/product-references/rv-stove-oven.webp?inline";

const REFERENCE_IMAGE_DATA_URLS = {
  "instacool-max.webp": instaCoolMax,
  "instacool-ultra.webp": instaCoolUltra,
  "instaheat-furnace-generic.jpg": instaHeatFurnace,
  "instashower-7.webp": instaShower7,
  "instashower-8-plus.webp": instaShower8Plus,
  "instashower-9-pro.webp": instaShower9Pro,
  "instashower-ultra.webp": instaShowerUltra,
  "rv-range-hood.webp": rvRangeHood,
  "rv-stove-oven.webp": rvStoveOven,
};

export function referenceImageDataUrl(filename) {
  const dataUrl = REFERENCE_IMAGE_DATA_URLS[filename];
  if (!dataUrl?.startsWith("data:image/")) {
    throw new Error(`缺少产品参考图片：${filename}`);
  }
  return dataUrl;
}
