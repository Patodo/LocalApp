import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { syncJobFromRow, type SyncJobStatus, type SyncJobRecord } from "@localapp/dsh-app-sync/sync-job-store";

type Row = Record<string, unknown>;
const unfinished = "status NOT IN ('completed','rolled-back','failed','recovery-required')";
const history = `(CASE WHEN pg_input_is_valid(history_json, 'jsonb') THEN
  CASE WHEN jsonb_typeof(history_json::jsonb) = 'array' THEN history_json::jsonb ELSE '[]'::jsonb END
  ELSE '[]'::jsonb END)`;

export class PostgresSyncJobStore {
  constructor(private readonly pool: Pool) {}

  async create(input: { ownerId: string; appName: string; peerId: string; syncId: string; withData: boolean }) {
    const now = new Date().toISOString();
    return this.write(
      `INSERT INTO sync_jobs (id,owner_id,app_name,peer_id,sync_id,with_data,status,history_json,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$8,$8) RETURNING *`,
      [randomUUID(), input.ownerId, input.appName, input.peerId, input.syncId, Number(input.withData),
        JSON.stringify([{ status: "queued", at: now }]), now],
    );
  }

  async get(id: string) {
    return this.find("SELECT * FROM sync_jobs WHERE id=$1", [id]);
  }

  async getOwned(id: string, ownerId: string) {
    return this.find("SELECT * FROM sync_jobs WHERE id=$1 AND owner_id=$2", [id, ownerId]);
  }

  async list(ownerId: string) {
    const { rows } = await this.pool.query<Row>("SELECT * FROM sync_jobs WHERE owner_id=$1 ORDER BY created_at DESC,id DESC", [ownerId]);
    return rows.map(syncJobFromRow);
  }

  async setPackage(id: string, input: { appVersion: string; packageDigest: string; packageSize: number }) {
    return this.write(
      `UPDATE sync_jobs SET app_version=$2,package_digest=$3,package_size=$4,updated_at=$5 WHERE id=$1 RETURNING *`,
      [id,input.appVersion,input.packageDigest,input.packageSize,new Date().toISOString()],
    );
  }

  async setData(id: string, input: { dataDigest: string; dataSize: number }) {
    return this.write(
      "UPDATE sync_jobs SET data_digest=$2,data_size=$3,updated_at=$4 WHERE id=$1 RETURNING *",
      [id,input.dataDigest,input.dataSize,new Date().toISOString()],
    );
  }

  async transition(id: string, status: SyncJobStatus, error?: string, backupId?: string) {
    const at = new Date().toISOString();
    const entry = { status, at, ...(error ? { error } : {}), ...(backupId ? { backupId } : {}) };
    const updated = await this.find(
      `UPDATE sync_jobs SET status=$2, history_json=(${history} || $3::jsonb)::text, error=$4,
       updated_at=$5,completed_at=CASE WHEN $2 IN ('completed','rolled-back','failed','recovery-required') THEN $5 ELSE NULL END
       WHERE id=$1 AND ${unfinished} RETURNING *`,
      [id,status,JSON.stringify([entry]),error ?? null,at],
    );
    const job = updated ?? await this.get(id);
    if (!job) throw new Error("SYNC_JOB_NOT_FOUND");
    return job;
  }

  async reconcileInterrupted(): Promise<number> {
    const status = "CASE WHEN status IN ('activating','installing','backing-up') THEN 'recovery-required' ELSE 'failed' END";
    const { rowCount } = await this.pool.query(
      `UPDATE sync_jobs SET status=${status},
         history_json=(${history} || jsonb_build_array(jsonb_build_object('status',${status},'at',$1::text,'error',$2::text)))::text,
         error=$2,updated_at=$1,completed_at=$1 WHERE ${unfinished}`,
      [new Date().toISOString(),"Server restarted during synchronization"],
    );
    return rowCount ?? 0;
  }

  private async find(sql: string, params: unknown[]): Promise<SyncJobRecord | null> {
    const { rows: [row] } = await this.pool.query<Row>(sql, params);
    return row ? syncJobFromRow(row) : null;
  }

  private async write(sql: string, params: unknown[]): Promise<SyncJobRecord> {
    const record = await this.find(sql, params);
    if (!record) throw new Error("SYNC_JOB_NOT_FOUND");
    return record;
  }
}
