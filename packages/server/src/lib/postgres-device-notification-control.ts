import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  DeviceNotificationSourceError,
  serializeDeviceNotificationControlState,
  type DeviceNotificationDisplaySettings,
  type DeviceNotificationPermissionState,
  type DeviceNotificationTestResult,
} from "@localapp/dsh-device-services/device-notification-source-store";

type NativeStatus = {
  permission: DeviceNotificationPermissionState;
  daemonVersion: string;
  adapterVersion: string;
  now?: Date;
};

export class PostgresDeviceNotificationControl {
  constructor(protected readonly pool: Pool) {}

  async controlState(userId: string) {
    return this.readControlState(this.pool, userId);
  }

  async updateDisplaySettings(input: { ownerUserId: string; expectedGeneration: number; settings: DeviceNotificationDisplaySettings }) {
    return this.transaction(async client => {
      const { quietHours, preview } = input.settings;
      const { rowCount } = await client.query(
        `UPDATE device_notification_state SET quiet_hours_start = $2, quiet_hours_end = $3,
           quiet_hours_timezone = $4, preview = $5, generation = generation + 1
         WHERE singleton = 1 AND generation = $1`,
        [input.expectedGeneration, quietHours?.start ?? null, quietHours?.end ?? null, quietHours?.timeZone ?? null, preview],
      );
      if (!rowCount) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_GENERATION_CONFLICT");
      return this.readControlState(client, input.ownerUserId);
    });
  }

  async createTestCommand(input: { ownerUserId: string; expectedGeneration: number; now?: Date }) {
    return this.transaction(async client => {
      const { rows: [state] } = await client.query<{ generation: string }>(
        "SELECT generation FROM device_notification_state WHERE singleton = 1 FOR UPDATE",
      );
      if (!state) throw new Error("DEVICE_NOTIFICATION_STATE_CORRUPT");
      const { rowCount } = await client.query("SELECT 1 FROM users WHERE id = $1", [input.ownerUserId]);
      if (!rowCount) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_ACCOUNT_NOT_FOUND");
      const generation = Number(state.generation);
      const now = input.now ?? new Date();
      const createdAt = now.toISOString();
      const { rows: [existing] } = await client.query<{ id: string; state: "pending" | "claimed" }>(
        `SELECT id, state FROM device_notification_test_commands
         WHERE user_id = $1 AND state IN ('pending', 'claimed') AND expires_at > $2
         ORDER BY created_at, id LIMIT 1`, [input.ownerUserId, createdAt],
      );
      if (existing) return { generation, test: { ...existing, result: null } };
      if (generation !== input.expectedGeneration) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_GENERATION_CONFLICT");
      await client.query("DELETE FROM device_notification_test_commands WHERE expires_at <= $1", [createdAt]);
      const id = randomUUID();
      await client.query(
        `INSERT INTO device_notification_test_commands (id, user_id, state, created_at, expires_at)
         VALUES ($1, $2, 'pending', $3, $4)`,
        [id, input.ownerUserId, createdAt, new Date(now.getTime() + 120_000).toISOString()],
      );
      await client.query(
        `DELETE FROM device_notification_test_commands WHERE state = 'completed' AND id NOT IN (
           SELECT id FROM device_notification_test_commands WHERE state = 'completed' ORDER BY completed_at DESC, id DESC LIMIT 100
         )`,
      );
      await client.query("UPDATE device_notification_state SET generation = generation + 1 WHERE singleton = 1");
      return { generation: generation + 1, test: { id, state: "pending" as const, result: null } };
    });
  }

  async claimTestCommand(now = new Date()) {
    const { rows: [command] } = await this.pool.query<{ id: string; user_id: string }>(
      `WITH expired AS (
         DELETE FROM device_notification_test_commands WHERE state <> 'completed' AND expires_at <= $1
       ), candidate AS (
         SELECT id FROM device_notification_test_commands WHERE state = 'pending' AND expires_at > $1
         ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       UPDATE device_notification_test_commands AS command SET state = 'claimed'
       FROM candidate WHERE command.id = candidate.id RETURNING command.id, command.user_id`, [now.toISOString()],
    );
    return command ? { id: command.id, type: "test-notification" as const, userId: command.user_id } : null;
  }

  async completeTestCommand(input: NativeStatus & { id: string; result: DeviceNotificationTestResult }) {
    return this.transaction(async client => {
      await client.query("SELECT singleton FROM device_notification_state WHERE singleton = 1 FOR UPDATE");
      const { rowCount } = await client.query(
        `UPDATE device_notification_test_commands SET state = 'completed', result = $2, completed_at = $3
         WHERE id = $1 AND state = 'claimed'`, [input.id, input.result, (input.now ?? new Date()).toISOString()],
      );
      if (!rowCount) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_TEST_NOT_FOUND");
      return this.writeNativeStatus(client, input, true);
    });
  }

  async reportNativeStatus(input: NativeStatus) {
    return this.transaction(client => this.writeNativeStatus(client, input, false));
  }

  private async writeNativeStatus(client: PoolClient, input: NativeStatus, alwaysIncrement: boolean) {
    const { rows: [state] } = await client.query<{ generation: string }>(
      `UPDATE device_notification_state SET native_permission = $1, daemon_version = $2, adapter_version = $3,
         native_updated_at = $4, generation = generation + 1
       WHERE singleton = 1 AND ($5 OR (native_permission, daemon_version, adapter_version) IS DISTINCT FROM ($1, $2, $3))
       RETURNING generation`,
      [input.permission, input.daemonVersion, input.adapterVersion, (input.now ?? new Date()).toISOString(), alwaysIncrement],
    );
    if (state) return { generation: Number(state.generation) };
    const { rows: [current] } = await client.query<{ generation: string }>(
      "SELECT generation FROM device_notification_state WHERE singleton = 1",
    );
    if (!current) throw new Error("DEVICE_NOTIFICATION_STATE_CORRUPT");
    return { generation: Number(current.generation) };
  }

  private async readControlState(database: Pool | PoolClient, userId: string) {
    const { rows: [state] } = await database.query<Record<string, unknown>>(
      `SELECT state.*, last.id AS test_id, last.state AS test_state, last.result AS test_result
       FROM device_notification_state AS state LEFT JOIN LATERAL (
         SELECT id, state, result FROM device_notification_test_commands WHERE user_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 1
       ) AS last ON true WHERE state.singleton = 1`, [userId],
    );
    if (!state) throw new Error("DEVICE_NOTIFICATION_STATE_CORRUPT");
    return serializeDeviceNotificationControlState(state, state.test_id ? [state.test_id, state.test_state, state.test_result] : undefined);
  }

  protected async transaction<T>(execute: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let releaseError: Error | undefined;
    try {
      await client.query("BEGIN");
      const result = await execute(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); }
      catch (cause) { releaseError = cause instanceof Error ? cause : new Error("PostgreSQL rollback failed"); }
      throw error;
    } finally {
      client.release(releaseError);
    }
  }
}
