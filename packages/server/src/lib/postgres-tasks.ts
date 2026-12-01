import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { taskFromRow, type TaskMetadata } from "@localapp/dsh-app-development/task-store";

export function postgresTasks(pool: Pool): TaskMetadata {
  async function get(id: string) {
    const { rows: [row] } = await pool.query("SELECT * FROM tasks WHERE id=$1",[id]);
    return row ? taskFromRow(row) : null;
  }
  async function transition(id: string, sql: string, values: unknown[]) {
    const { rows: [row] } = await pool.query(sql,[id,...values]);
    if (row) return taskFromRow(row);
    const current = await get(id);
    if (!current) throw new Error("TASK_NOT_FOUND");
    return current;
  }
  return {
    async create(input) {
      const id = input.id ?? randomUUID();
      const now = new Date().toISOString();
      const status = input.status ?? "running";
      const { rows: [row] } = await pool.query(`INSERT INTO tasks
        (id,workspace_id,kind,executable,args_json,timeout_ms,requested_by,output_path,status,
         pid,process_identity,created_at,started_at,completed_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$12) RETURNING *`,
      [id,input.workspaceId,input.kind,input.executable,JSON.stringify(input.args),input.timeoutMs,input.requestedBy,
        input.outputPath,status,input.pid ?? null,input.processIdentity ?? null,now,
        status === "running" ? now : null,status === "running" ? null : now]);
      return taskFromRow(row);
    },
    get,
    async list(requestedBy) {
      return (await pool.query("SELECT * FROM tasks WHERE requested_by=$1 ORDER BY created_at DESC,id DESC",
        [requestedBy])).rows.map(taskFromRow);
    },
    async outputPath(id) {
      return (await pool.query<{ output_path: string }>("SELECT output_path FROM tasks WHERE id=$1",[id])).rows[0]?.output_path ?? null;
    },
    setPid(id,pid,processIdentity) {
      return transition(id,"UPDATE tasks SET pid=$2,process_identity=$3,updated_at=$4 WHERE id=$1 AND status='running' RETURNING *",
        [pid,processIdentity,new Date().toISOString()]);
    },
    finish(id,status,input) {
      return transition(id,`UPDATE tasks SET status=$2,exit_code=$3,error=$4,completed_at=$5,updated_at=$5
        WHERE id=$1 AND status='running' RETURNING *`,
      [status,input?.exitCode ?? null,input?.error ?? null,new Date().toISOString()]);
    },
    async listRunning() {
      return (await pool.query("SELECT * FROM tasks WHERE status='running' ORDER BY created_at,id")).rows.map(taskFromRow);
    },
  };
}
