function parseAllowedStores(allowedStores) {
  return String(allowedStores || "")
    .split(",")
    .map((store) => store.trim().toLowerCase())
    .filter(Boolean);
}

export function isPublishStoreAllowed(sessionShop, allowedStores) {
  const currentStore = String(sessionShop || "")
    .trim()
    .toLowerCase();
  return Boolean(
    currentStore && parseAllowedStores(allowedStores).includes(currentStore),
  );
}

export function assertPublishStoreAllowed(sessionShop, allowedStores) {
  const currentStore = String(sessionShop || "")
    .trim()
    .toLowerCase();
  const configuredStores = parseAllowedStores(allowedStores);

  if (!configuredStores.length) {
    throw new Error("未配置 ALT_TEXT_PUBLISH_STORE，发布功能已锁定。");
  }

  if (!configuredStores.includes(currentStore)) {
    throw new Error(
      `安全锁定：当前店铺 ${currentStore || "未知"} 不在允许发布的测试店名单中。`,
    );
  }

  return currentStore;
}
