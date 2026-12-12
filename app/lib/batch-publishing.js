export function collectPublishableDrafts({ images, results, overrides, approvedIds }) {
  const readyIds = new Set(images.filter((image) => image.status === "READY").map((image) => image.id));
  return [...results.entries()]
    .map(([imageId, result]) => {
      const edited = overrides.has(imageId);
      const altText = String(edited ? overrides.get(imageId) : result.altText || "").trim();
      return { imageId, altText, manuallyApproved: approvedIds.has(imageId), autoApproved: result.review?.tier === "auto" && !edited };
    })
    .filter(({ imageId, altText, manuallyApproved, autoApproved }) =>
      readyIds.has(imageId) &&
      isAltTextLengthValid(altText) &&
      (autoApproved || manuallyApproved),
    );
}
import { isAltTextLengthValid } from "./alt-text-validation.js";
