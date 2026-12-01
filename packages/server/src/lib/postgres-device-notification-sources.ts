import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { apiKeyStorageValue } from "@localapp/dsh-multiuser/api-keys";
import {
  DeviceNotificationSourceError, internalNotificationSource, isVerifiedPeer,
  localCredentialAad, publicNotificationSource, sourceRow,
  type DeviceNotificationConnectionState, type DeviceNotificationSecrets, type NotificationPeer,
} from "@localapp/dsh-device-services/device-notification-source-store";
import { PostgresDeviceNotificationControl } from "./postgres-device-notification-control.js";

type Row = Record<string, unknown>;
type EnableInput = { ownerUserId: string; sourceLabel: string; expectedGeneration: number };
type PeerRow = {
  id: string; name: string; base_url: string; credential: string; connection_version: string;
  verified_user_id: string | null; verified_user_name: string | null;
  verified_user_display_name: string | null; verified_at: string | null;
};

function peerFromRow(row: PeerRow): NotificationPeer {
  return {
    id: row.id, name: row.name, baseUrl: row.base_url, credential: row.credential,
    connectionVersion: Number(row.connection_version),
    verifiedUserId: row.verified_user_id, verifiedUserName: row.verified_user_name,
    verifiedUserDisplayName: row.verified_user_display_name, verifiedAt: row.verified_at,
  };
}

export class PostgresDeviceNotificationSources extends PostgresDeviceNotificationControl {
  constructor(pool: Pool, private readonly secrets: DeviceNotificationSecrets) { super(pool); }

  async generation(): Promise<number> {
    return this.readGeneration(this.pool);
  }

  async listPublic(userId: string) {
    const { rows } = await this.pool.query<Row & { peer: PeerRow | null }>(
      `SELECT s.*, row_to_json(p) AS peer FROM device_notification_sources s
       LEFT JOIN peers p ON p.id = s.peer_id WHERE s.owner_user_id = $1 ORDER BY s.created_at, s.id`, [userId],
    );
    return rows.map(row => publicNotificationSource(sourceRow(row), this.secrets, row.peer ? peerFromRow(row.peer) : null));
  }

  async getPublic(userId: string, sourceId: string) {
    const { rows: [row] } = await this.pool.query<Row & { peer: PeerRow | null }>(
      `SELECT s.*, row_to_json(p) AS peer FROM device_notification_sources s
       LEFT JOIN peers p ON p.id = s.peer_id WHERE s.owner_user_id = $1 AND s.id = $2`, [userId, sourceId],
    );
    return row ? publicNotificationSource(sourceRow(row), this.secrets, row.peer ? peerFromRow(row.peer) : null) : null;
  }

  async listPeerCandidates(userId: string) {
    const { rows } = await this.pool.query<PeerRow>(
      `SELECT p.* FROM peers p WHERE NOT EXISTS (
        SELECT FROM device_notification_sources s WHERE s.owner_user_id = $1 AND s.kind = 'peer' AND s.peer_id = p.id
      )`, [userId],
    );
    return rows.map(peerFromRow).filter(isVerifiedPeer).map(peer => ({
      peerId: peer.id, sourceLabel: peer.name, accountLabel: peer.verifiedUserDisplayName ?? peer.verifiedUserName,
    })).sort((left, right) => left.sourceLabel.localeCompare(right.sourceLabel) || left.peerId.localeCompare(right.peerId));
  }

  async enableLocal(input: EnableInput & { sourceOrigin: string }) {
    return this.enable(input, input.sourceOrigin, null);
  }

  async enablePeer(input: EnableInput & { peerId: string }) {
    return this.enable(input, null, input.peerId);
  }

  private async enable(input: EnableInput, localOrigin: string | null, peerId: string | null) {
    return this.transaction(async client => {
      // Keep account deletion, peer changes and generation updates in lock order.
      const { rows: [user] } = await client.query<{ name: string; display_name: string | null }>(
        "SELECT name, display_name FROM users WHERE id = $1 FOR UPDATE", [input.ownerUserId],
      );
      if (!user) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_ACCOUNT_NOT_FOUND");
      const peer = peerId ? await this.peer(client, peerId, true) : null;
      if (peerId && !isVerifiedPeer(peer)) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_PEER_NOT_VERIFIED");
      const verifiedPeer = isVerifiedPeer(peer) ? peer : null;
      const generation = await this.readGeneration(client, true);
      const kind = verifiedPeer ? "peer" : "local";
      const target = verifiedPeer?.verifiedUserId ?? input.ownerUserId;
      const origin = verifiedPeer?.baseUrl ?? localOrigin;
      const account = verifiedPeer ? verifiedPeer.verifiedUserDisplayName ?? verifiedPeer.verifiedUserName : user.display_name ?? user.name;
      const { rows: [current] } = await client.query<Row>(
        "SELECT * FROM device_notification_sources WHERE owner_user_id = $1 AND kind = $2 AND target_user_id = $3",
        [input.ownerUserId, kind, target],
      );
      const existing = current ? sourceRow(current) : null;
      const samePeer = existing?.peerId === (verifiedPeer?.id ?? null)
        && existing?.peerConnectionVersion === (verifiedPeer?.connectionVersion ?? null);
      if (existing?.desiredEnabled && samePeer && existing.sourceOrigin === origin && existing.sourceLabel === input.sourceLabel) {
        return { generation, source: publicNotificationSource(existing, this.secrets, verifiedPeer) };
      }
      if (generation !== input.expectedGeneration) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_GENERATION_CONFLICT");

      const id = existing?.id ?? randomUUID();
      const now = new Date().toISOString();
      let credential = existing?.encryptedCredential ?? null;
      let revocation = existing?.revocationKey ?? null;
      if (kind === "local" && !existing?.desiredEnabled) {
        const key = randomBytes(24).toString("hex");
        revocation = apiKeyStorageValue(key);
        credential = this.secrets.seal(key, localCredentialAad(id));
        await client.query("INSERT INTO api_keys(key,user_id,created_at) VALUES ($1,$2,$3)", [revocation, input.ownerUserId, now]);
      }
      const next = await this.increment(client);
      const { rows: [row] } = await client.query<Row>(
        `INSERT INTO device_notification_sources (
          id, owner_user_id, kind, target_user_id, peer_id, peer_connection_version,
          source_origin, source_label, account_label, desired_enabled, encrypted_credential,
          revocation_key, config_generation, status_state, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12,'pending',$13,$13)
        ON CONFLICT (id) DO UPDATE SET
          peer_id=excluded.peer_id, peer_connection_version=excluded.peer_connection_version,
          source_origin=excluded.source_origin, source_label=excluded.source_label, account_label=excluded.account_label,
          desired_enabled=1, encrypted_credential=excluded.encrypted_credential, revocation_key=excluded.revocation_key,
          config_generation=excluded.config_generation, status_generation=NULL, status_state='pending',
          status_cursor=NULL, status_last_event_at=NULL, status_error_code=NULL, status_error_message=NULL,
          updated_at=excluded.updated_at RETURNING *`,
        [id, input.ownerUserId, kind, target, verifiedPeer?.id ?? null, verifiedPeer?.connectionVersion ?? null,
          origin, input.sourceLabel, account, credential, revocation, next, now],
      );
      return { generation: next, source: publicNotificationSource(sourceRow(row), this.secrets, verifiedPeer) };
    });
  }

  async disable(input: { ownerUserId: string; sourceId: string; expectedGeneration: number }) {
    return this.transaction(async client => {
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [input.ownerUserId]);
      const generation = await this.readGeneration(client, true);
      const { rows: [current] } = await client.query<Row>(
        "SELECT * FROM device_notification_sources WHERE owner_user_id = $1 AND id = $2", [input.ownerUserId, input.sourceId],
      );
      if (!current) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_SOURCE_NOT_FOUND");
      const existing = sourceRow(current);
      if (!existing.desiredEnabled) {
        return { generation, source: publicNotificationSource(existing, this.secrets, await this.peer(client, existing.peerId)) };
      }
      if (generation !== input.expectedGeneration) throw new DeviceNotificationSourceError("DEVICE_NOTIFICATION_GENERATION_CONFLICT");
      if (existing.revocationKey) {
        await client.query("DELETE FROM api_keys WHERE key = $1 AND user_id = $2", [existing.revocationKey, input.ownerUserId]);
      }
      const next = await this.increment(client);
      const { rows: [row] } = await client.query<Row>(
        `UPDATE device_notification_sources SET desired_enabled=0, encrypted_credential=NULL, revocation_key=NULL,
         config_generation=$3, status_generation=NULL, status_state='disabled', status_cursor=NULL,
         status_last_event_at=NULL, status_error_code=NULL, status_error_message=NULL, updated_at=$4
         WHERE owner_user_id=$1 AND id=$2 RETURNING *`,
        [input.ownerUserId, input.sourceId, next, new Date().toISOString()],
      );
      return { generation: next, source: publicNotificationSource(sourceRow(row), this.secrets, null) };
    });
  }

  async snapshot() {
    const { rows } = await this.pool.query<{ generation: string; source: Row | null; peer: PeerRow | null }>(
      `SELECT state.generation, row_to_json(s) AS source, row_to_json(p) AS peer
       FROM device_notification_state state LEFT JOIN device_notification_sources s ON true
       LEFT JOIN peers p ON p.id=s.peer_id WHERE state.singleton=1 ORDER BY s.created_at,s.id`,
    );
    return {
      generation: this.validGeneration(rows[0]?.generation),
      sources: rows.flatMap(row => row.source ? [
        internalNotificationSource(sourceRow(row.source), this.secrets, row.peer ? peerFromRow(row.peer) : null),
      ] : []),
    };
  }

  async reportStatus(sourceId: string, input: {
    generation: number; state: Exclude<DeviceNotificationConnectionState, "disabled">;
    cursor: number | null; lastEventAt: string | null; error: { code: string; message: string } | null;
  }) {
    const { rows: [row] } = await this.pool.query<Row>(
      `UPDATE device_notification_sources SET status_generation=$2, status_state=$3, status_cursor=$4,
       status_last_event_at=$5, status_error_code=$6, status_error_message=$7, updated_at=$8
       WHERE id=$1 AND desired_enabled=1 AND config_generation=$2 RETURNING *`,
      [sourceId, input.generation, input.state, input.cursor, input.lastEventAt, input.error?.code ?? null,
        input.error ? "Notification source reported an error" : null, new Date().toISOString()],
    );
    if (!row) {
      const result = await this.pool.query("SELECT 1 FROM device_notification_sources WHERE id=$1", [sourceId]);
      throw new DeviceNotificationSourceError(result.rowCount ? "DEVICE_NOTIFICATION_STALE_STATUS" : "DEVICE_NOTIFICATION_SOURCE_NOT_FOUND");
    }
    const source = sourceRow(row);
    return publicNotificationSource(source, this.secrets, await this.peer(this.pool, source.peerId));
  }

  async waitForGeneration(current: number, timeoutMs: number, signal: AbortSignal) {
    const deadline = Date.now() + timeoutMs;
    while (!signal.aborted && Date.now() < deadline && await this.generation() === current) {
      try { await delay(Math.max(0, Math.min(250, deadline - Date.now())), undefined, { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }
  }

  private async peer(db: Pool | PoolClient, id: string | null, lock = false) {
    if (!id) return null;
    const { rows: [row] } = await db.query<PeerRow>(
      `SELECT * FROM peers WHERE id=$1 ${lock ? "FOR SHARE" : ""}`, [id],
    );
    return row ? peerFromRow(row) : null;
  }

  private validGeneration(value: string | undefined) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0) throw new Error("DEVICE_NOTIFICATION_STATE_CORRUPT");
    return number;
  }

  private async readGeneration(db: Pool | PoolClient, lock = false) {
    const { rows: [row] } = await db.query<{ generation: string }>(
      `SELECT generation FROM device_notification_state WHERE singleton=1 ${lock ? "FOR UPDATE" : ""}`,
    );
    return this.validGeneration(row?.generation);
  }

  private async increment(client: PoolClient) {
    const { rows: [row] } = await client.query<{ generation: string }>(
      "UPDATE device_notification_state SET generation=generation+1 WHERE singleton=1 RETURNING generation",
    );
    return this.validGeneration(row?.generation);
  }
}
