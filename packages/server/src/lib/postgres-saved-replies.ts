import type { Pool } from "pg";
import {
  ISSUE_SAVED_REPLY_LIMIT,
  normalizeIssueSavedReplyInput,
  type IssueSavedReplyInput,
} from "@localapp/dsh-app-platform/issue-saved-replies";

interface SavedReplyRow {
  id: string;
  user_id: string;
  title: string;
  body: string;
  created_at: string;
  updated_at: string;
}

function fromRow(row: SavedReplyRow) {
  return {
    id: Number(row.id),
    userId: row.user_id,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rethrowWriteError(error: unknown): never {
  if (typeof error === "object" && error !== null && "code" in error && error.code === "23505" &&
      "constraint" in error && error.constraint === "saved_replies_user_id_title_key") {
    throw new Error("SAVED_REPLY_TITLE_CONFLICT");
  }
  throw error;
}

export class PostgresSavedRepliesStore {
  constructor(private readonly pool: Pool) {}

  async listSavedReplies(userId: string) {
    const { rows } = await this.pool.query<SavedReplyRow>(
      "SELECT * FROM saved_replies WHERE user_id = $1 ORDER BY updated_at DESC, id DESC", [userId],
    );
    return rows.map(fromRow);
  }

  async createSavedReply(userId: string, value: IssueSavedReplyInput) {
    const input = normalizeIssueSavedReplyInput(value);
    const client = await this.pool.connect();
    let releaseError: Error | undefined;
    try {
      await client.query("BEGIN");
      // Concurrent requests for this account must check the quota one at a time.
      const user = await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      if (!user.rowCount) throw new Error("INVALID_SAVED_REPLY_USER");
      const { rows: [total] } = await client.query<{ count: string }>(
        "SELECT count(*) FROM saved_replies WHERE user_id = $1", [userId],
      );
      if (Number(total.count) >= ISSUE_SAVED_REPLY_LIMIT) throw new Error("SAVED_REPLY_LIMIT_EXCEEDED");
      const { rows: [row] } = await client.query<SavedReplyRow>(
        `INSERT INTO saved_replies (user_id, title, body, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $4) RETURNING *`,
        [userId, input.title, input.body, new Date().toISOString()],
      );
      await client.query("COMMIT");
      return fromRow(row);
    } catch (error) {
      try { await client.query("ROLLBACK"); }
      catch (rollbackError) {
        releaseError = rollbackError instanceof Error ? rollbackError : new Error("PostgreSQL rollback failed");
      }
      return rethrowWriteError(error);
    } finally {
      client.release(releaseError);
    }
  }

  async updateSavedReply(userId: string, id: number, value: IssueSavedReplyInput) {
    const input = normalizeIssueSavedReplyInput(value);
    try {
      const { rows: [row] } = await this.pool.query<SavedReplyRow>(
        "UPDATE saved_replies SET title = $3, body = $4, updated_at = $5 WHERE user_id = $1 AND id = $2 RETURNING *",
        [userId, id, input.title, input.body, new Date().toISOString()],
      );
      return row ? fromRow(row) : null;
    } catch (error) { return rethrowWriteError(error); }
  }

  async deleteSavedReply(userId: string, id: number) {
    const { rowCount } = await this.pool.query("DELETE FROM saved_replies WHERE user_id = $1 AND id = $2", [userId, id]);
    return rowCount === 1;
  }
}
