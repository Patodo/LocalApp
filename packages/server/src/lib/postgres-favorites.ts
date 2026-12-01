import type { Pool } from "pg";
import type { FavoriteRecord } from "@localapp/dsh-app-platform/favorites";

export class PostgresFavoritesStore {
  constructor(private readonly pool: Pool) {}

  async addFavorite(userId: string, pagePath: string, pageName?: string, ownerName?: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO favorites (user_id, page_path, page_name, owner_name)
       VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, page_path) DO NOTHING`,
      [userId, pagePath, pageName ?? null, ownerName ?? null],
    );
  }

  async removeFavorite(userId: string, pagePath: string): Promise<void> {
    await this.pool.query("DELETE FROM favorites WHERE user_id = $1 AND page_path = $2", [userId, pagePath]);
  }

  async isFavorited(userId: string, pagePath: string): Promise<boolean> {
    const { rows } = await this.pool.query("SELECT 1 FROM favorites WHERE user_id = $1 AND page_path = $2", [userId, pagePath]);
    return rows.length !== 0;
  }

  async getFavoriteCount(pagePath: string): Promise<number> {
    const { rows: [row] } = await this.pool.query<{ count: string }>(
      "SELECT count(*) AS count FROM favorites WHERE page_path = $1", [pagePath],
    );
    return Number(row.count);
  }

  async listUserFavorites(userId: string, limit: number): Promise<FavoriteRecord[]> {
    const { rows } = await this.pool.query<{
      id: string; user_id: string; page_path: string; page_name: string | null; owner_name: string | null; created_at: string;
    }>(
      `SELECT id, user_id, page_path, page_name, owner_name, created_at
       FROM favorites WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [userId, limit],
    );
    return rows.map(row => ({
      id: Number(row.id), userId: row.user_id, pagePath: row.page_path,
      pageName: row.page_name, ownerName: row.owner_name, createdAt: row.created_at,
    }));
  }
}
