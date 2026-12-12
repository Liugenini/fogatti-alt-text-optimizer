CREATE TABLE IF NOT EXISTS ignored_images (
  shop TEXT NOT NULL,
  image_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (shop, image_id)
);

CREATE INDEX IF NOT EXISTS ignored_images_shop_created_idx
  ON ignored_images (shop, created_at DESC);
