import { Session } from "@shopify/shopify-api";

function restoreSession(serialized) {
  const values = JSON.parse(serialized);
  if (values.expires) values.expires = new Date(values.expires);
  if (values.refreshTokenExpires) {
    values.refreshTokenExpires = new Date(values.refreshTokenExpires);
  }
  return new Session(values);
}

export class CloudflareD1SessionStorage {
  constructor(database) {
    if (!database) throw new Error("缺少 Cloudflare D1 数据库绑定 DB。");
    this.database = database;
  }

  async storeSession(session) {
    const serialized = JSON.stringify(session.toObject());
    const expiresAt = session.expires ? session.expires.getTime() : null;

    await this.database
      .prepare(
        `INSERT INTO shopify_sessions (id, shop, data, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           shop = excluded.shop,
           data = excluded.data,
           expires_at = excluded.expires_at`,
      )
      .bind(session.id, session.shop, serialized, expiresAt)
      .run();

    return true;
  }

  async loadSession(id) {
    const row = await this.database
      .prepare("SELECT data FROM shopify_sessions WHERE id = ? LIMIT 1")
      .bind(id)
      .first();

    return row?.data ? restoreSession(row.data) : undefined;
  }

  async deleteSession(id) {
    await this.database
      .prepare("DELETE FROM shopify_sessions WHERE id = ?")
      .bind(id)
      .run();
    return true;
  }

  async deleteSessions(ids) {
    if (!ids.length) return true;

    const statements = ids.map((id) =>
      this.database
        .prepare("DELETE FROM shopify_sessions WHERE id = ?")
        .bind(id),
    );
    await this.database.batch(statements);
    return true;
  }

  async findSessionsByShop(shop) {
    const result = await this.database
      .prepare("SELECT data FROM shopify_sessions WHERE shop = ?")
      .bind(shop)
      .all();

    return (result.results || [])
      .filter((row) => row.data)
      .map((row) => restoreSession(row.data));
  }
}
