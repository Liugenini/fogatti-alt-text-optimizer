export const ALT_TEXT_MIN_LENGTH = 40;
export const ALT_TEXT_MAX_LENGTH = 125;

export function isAltTextLengthValid(value) {
  const length = String(value || "").trim().length;
  return length >= ALT_TEXT_MIN_LENGTH && length <= ALT_TEXT_MAX_LENGTH;
}
