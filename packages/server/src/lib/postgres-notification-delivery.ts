import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import {
  MAX_NOTIFICATION_DELIVERY_SEQUENCE,
  prepareNotificationBatch,
  type CommittedNotification,
  type DeliveryPage,
  type ListDeliveryOptions,
  type NotificationRecord,
} from "@localapp/dsh-device-services/notification-delivery";

import { validateRelativeUrl } from "@localapp/dsh-device-services/notify-payload";
import type { DeliveryNotification } from "@localapp/dsh-device-services/notification-types";

export class PostgresNotificationDeliveryStore {
  constructor(private readonly pool: Pool) {}

  async commitNotificationBatch(records: readonly NotificationRecord[]): Promise<CommittedNotification[]> {
    if (!records.length) return [];
    const prepared = prepareNotificationBatch(records);
    const createdAt = new Date().toISOString();
    const rows = prepared.map((record, index) => ({
      id: randomBytes(16).toString("hex"),
      user_id: record.userId,
      app_owner: record.appOwner,
      app_name: record.appName,
      title: record.title,
      body: record.body,
      url: record.url,
      priority: record.priority,
      data: record.data,
      ordinal: index + 1,
    }));

    // The singleton update serializes writers. Inserting in the same statement
    // rolls back sequence allocation if any recipient row fails.
    const result = await this.pool.query<{ id: string; delivery_seq: string; delivery_eligible: string }>(
      `WITH allocation AS (
        UPDATE notification_delivery_state SET high_water = high_water + $1::bigint
        WHERE singleton = 1 AND high_water BETWEEN 0 AND $2::bigint - $1::bigint
        RETURNING high_water - $1::bigint AS base
      )
      INSERT INTO notifications (
        id, user_id, app_owner, app_name, title, body, url, priority, data,
        created_at, delivery_seq, delivery_eligible
      )
      SELECT n.id, n.user_id, n.app_owner, n.app_name, n.title, n.body, n.url,
        n.priority, n.data, $4, allocation.base + n.ordinal,
        CASE WHEN s.level IS NULL OR s.level = 'all' OR (s.level = 'important' AND n.priority = 'high')
          THEN 1 ELSE 0 END
      FROM allocation CROSS JOIN jsonb_to_recordset($3::jsonb) AS n(
        id text, user_id text, app_owner text, app_name text, title text, body text,
        url text, priority text, data text, ordinal bigint
      )
      LEFT JOIN subscriptions s ON (s.user_id, s.app_owner, s.app_name) = (n.user_id, n.app_owner, n.app_name)
      RETURNING id, delivery_seq, delivery_eligible`,
      [rows.length, MAX_NOTIFICATION_DELIVERY_SEQUENCE, JSON.stringify(rows), createdAt],
    );
    if (result.rowCount !== rows.length) {
      throw new RangeError("Notification delivery state is missing or the sequence safe-integer range is exhausted");
    }

    const committed = new Map(result.rows.map(row => [row.id, row]));
    return rows.map(row => {
      const persisted = committed.get(row.id)!;
      const sequence = Number(persisted.delivery_seq);
      return {
        id: row.id,
        userId: row.user_id,
        sequence,
        eligible: Number(persisted.delivery_eligible) === 1,
        delivery: {
          id: row.id, sequence, app_owner: row.app_owner, app_name: row.app_name,
          title: row.title, body: row.body, url: row.url, priority: row.priority, created_at: createdAt,
        },
      };
    });
  }

  async getNotificationDeliveryHighWater(): Promise<number> {
    const { rows: [row] } = await this.pool.query<{ high_water: string }>(
      "SELECT high_water FROM notification_delivery_state WHERE singleton = 1",
    );
    const highWater = Number(row?.high_water);
    if (!Number.isSafeInteger(highWater) || highWater < 0) {
      throw new Error("Notification delivery high-water is invalid");
    }
    return highWater;
  }

  async listDeliverableNotifications(userId: string, options: ListDeliveryOptions): Promise<DeliveryPage> {
    const {rows: [page]} = await this.pool.query<{
      high_water: string; count: string; items: DeliveryNotification[];
    }>(
      `WITH state AS (
        SELECT high_water FROM notification_delivery_state WHERE singleton = 1
      ), eligible AS (
        SELECT id, delivery_seq AS sequence, app_owner, app_name, title, body, url, priority, created_at
        FROM notifications, state
        WHERE user_id = $1 AND deleted_at IS NULL AND delivery_eligible = 1
          AND delivery_seq > $2 AND delivery_seq <= state.high_water
          AND ($3::text IS NULL OR created_at >= $3)
      )
      SELECT high_water, (SELECT count(*) FROM eligible) AS count,
        COALESCE((SELECT jsonb_agg(page ORDER BY sequence) FROM (
          SELECT * FROM eligible ORDER BY sequence LIMIT $4
        ) AS page), '[]'::jsonb) AS items
      FROM state`,
      [userId, options.afterSequence, options.since ?? null, options.limit],
    );
    const snapshotHighWater = Number(page?.high_water);
    if (!Number.isSafeInteger(snapshotHighWater) || snapshotHighWater < 0) {
      throw new Error("Notification delivery high-water is invalid");
    }
    const items = page.items.map(item => ({
      ...item,
      url: item.url !== null && validateRelativeUrl(item.url) ? item.url : null,
      priority: item.priority === "high" ? "high" as const : "normal" as const,
    }));
    const omittedCount = Number(page.count) - items.length;
    return {
      items,
      nextSequence: items.at(-1)?.sequence ?? Math.max(options.afterSequence, snapshotHighWater),
      snapshotHighWater,
      hasMore: omittedCount > 0,
      omittedCount,
    };
  }
}
