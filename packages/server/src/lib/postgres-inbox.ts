import type { Pool } from "pg";
import type { InboxItem, InboxPage } from "@localapp/dsh-device-services/notifications";

const columns = "id, user_id, app_owner, app_name, title, body, url, priority, data, created_at, read_at, deleted_at";
const visible = "user_id = $1 AND deleted_at IS NULL";

export class PostgresInboxStore {
  constructor(private readonly pool: Pool) {}

  async listInbox(
    userId: string,
    options: { limit?: number; cursor?: string; unreadOnly?: boolean; source?: { owner: string; app: string } } = {},
  ): Promise<InboxPage> {
    const limit = Math.min(Math.max(Number.isSafeInteger(options.limit) ? options.limit! : 20, 1), 100);
    const parameters: Array<string | number | null> = [userId, limit + 1];
    let conditions = visible;
    if (options.unreadOnly) conditions += " AND read_at IS NULL";
    if (options.cursor) {
      const [createdAt, id] = Buffer.from(options.cursor, "base64").toString("utf8").split("|");
      conditions += " AND (created_at, id) < ($3, $4)";
      parameters.push(createdAt, id ?? null);
    }
    if (options.source) {
      conditions += ` AND app_owner = $${parameters.length + 1} AND app_name = $${parameters.length + 2}`;
      parameters.push(options.source.owner, options.source.app);
    }
    const { rows } = await this.pool.query<InboxItem>(
      `SELECT ${columns} FROM notifications WHERE ${conditions} ORDER BY created_at DESC, id DESC LIMIT $2`,
      parameters,
    );
    const boundary = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      items: rows.slice(0, limit),
      cursor: boundary ? Buffer.from(`${boundary.created_at}|${boundary.id}`).toString("base64") : null,
    };
  }

  async getUnreadCount(userId: string): Promise<number> {
    const { rows: [row] } = await this.pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM notifications WHERE ${visible} AND read_at IS NULL`, [userId],
    );
    return Number(row.count);
  }

  async getInboxItem(userId: string, id: string): Promise<InboxItem | null> {
    const { rows: [item] } = await this.pool.query<InboxItem>(
      `SELECT ${columns} FROM notifications WHERE ${visible} AND id = $2`, [userId, id],
    );
    return item ?? null;
  }

  async markRead(userId: string, id: string): Promise<InboxItem | null> {
    const { rows: [item] } = await this.pool.query<InboxItem>(
      `UPDATE notifications SET read_at = $3 WHERE ${visible} AND id = $2 RETURNING ${columns}`,
      [userId, id, new Date().toISOString()],
    );
    return item ?? null;
  }

  async softDelete(userId: string, id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE notifications SET deleted_at = $3 WHERE ${visible} AND id = $2`,
      [userId, id, new Date().toISOString()],
    );
    return rowCount === 1;
  }

  async markAllRead(userId: string): Promise<number> {
    const { rowCount } = await this.pool.query(
      `UPDATE notifications SET read_at = $2 WHERE ${visible} AND read_at IS NULL`, [userId, new Date().toISOString()],
    );
    return rowCount ?? 0;
  }
}
