const localIgnoredImages = new Map();

function localShopImages(shop) {
  if (!localIgnoredImages.has(shop)) localIgnoredImages.set(shop, new Map());
  return localIgnoredImages.get(shop);
}

function cloudflareDatabase(context) {
  return context?.cloudflare?.env?.DB || null;
}

export async function listIgnoredImages(context, shop) {
  const database = cloudflareDatabase(context);
  if (database) {
    const result = await database
      .prepare("SELECT image_id, filename, created_at FROM ignored_images WHERE shop = ? ORDER BY created_at DESC")
      .bind(shop)
      .all();
    return (result.results || []).map((row) => ({
      imageId: row.image_id,
      filename: row.filename,
      createdAt: row.created_at,
    }));
  }
  return [...localShopImages(shop).values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function ignoreImage(context, shop, imageId, filename) {
  const database = cloudflareDatabase(context);
  if (database) {
    await database
      .prepare("INSERT INTO ignored_images (shop, image_id, filename) VALUES (?, ?, ?) ON CONFLICT(shop, image_id) DO UPDATE SET filename = excluded.filename")
      .bind(shop, imageId, filename)
      .run();
    return;
  }
  localShopImages(shop).set(imageId, { imageId, filename, createdAt: new Date().toISOString() });
}

export async function restoreIgnoredImage(context, shop, imageId) {
  const database = cloudflareDatabase(context);
  if (database) {
    await database.prepare("DELETE FROM ignored_images WHERE shop = ? AND image_id = ?").bind(shop, imageId).run();
    return;
  }
  localShopImages(shop).delete(imageId);
}
