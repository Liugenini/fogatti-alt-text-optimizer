CREATE TABLE IF NOT EXISTS shopify_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  shop TEXT NOT NULL,
  data TEXT NOT NULL,
  expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS shopify_sessions_shop_idx
  ON shopify_sessions (shop);
