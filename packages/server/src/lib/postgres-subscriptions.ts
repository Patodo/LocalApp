import type { Pool } from "pg";
import type { SubscriptionLevel, SubscriptionRecord } from "@localapp/dsh-device-services/subscriptions";

export class PostgresSubscriptionStore {
  constructor(private readonly pool: Pool) {}

  async upsertSubscription(userId: string, appOwner: string, appName: string, level: SubscriptionLevel) {
    await this.pool.query(
      `INSERT INTO subscriptions (user_id, app_owner, app_name, level, created_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, app_owner, app_name) DO UPDATE SET level = EXCLUDED.level`,
      [userId, appOwner, appName, level, new Date().toISOString()],
    );
  }

  async deleteSubscription(userId: string, appOwner: string, appName: string) {
    await this.pool.query("DELETE FROM subscriptions WHERE user_id = $1 AND app_owner = $2 AND app_name = $3", [userId, appOwner, appName]);
  }

  async listSubscriptionsByUser(userId: string): Promise<SubscriptionRecord[]> {
    const { rows } = await this.pool.query<SubscriptionRecord>(
      "SELECT user_id, app_owner, app_name, level, created_at FROM subscriptions WHERE user_id = $1 ORDER BY app_owner, app_name",
      [userId],
    );
    return rows;
  }

  async getSubscriptionStatus(userId: string, appOwner: string, appName: string): Promise<{ level: SubscriptionLevel } | null> {
    const { rows: [status] } = await this.pool.query<{ level: SubscriptionLevel }>(
      "SELECT level FROM subscriptions WHERE user_id = $1 AND app_owner = $2 AND app_name = $3", [userId, appOwner, appName],
    );
    return status ?? null;
  }

  async resolveRecipients(appOwner: string, appName: string, to: string[] | undefined): Promise<string[]> {
    const { rows } = await this.pool.query<{user_id: string}>(
      `SELECT s.user_id FROM subscriptions AS s JOIN users AS u ON u.id = s.user_id
       WHERE s.app_owner = $1 AND s.app_name = $2 ORDER BY s.user_id COLLATE "C"`,
      [appOwner, appName],
    );
    const subscribers = rows.map(row => row.user_id);
    if (!to?.length) return subscribers;
    const subscribed = new Set(subscribers);
    return to.filter(user => subscribed.has(user));
  }
}
