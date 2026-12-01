import type { Pool } from "pg";
import type { WorkspaceMetadata, WorkspaceRecord } from "@localapp/dsh-app-development/workspace-store";

export function postgresWorkspaces(pool: Pool): WorkspaceMetadata {
  const columns = 'id,owner_id AS "ownerId",name,created_at AS "createdAt",updated_at AS "updatedAt"';
  return {
    async list(owner) {
      return (await pool.query<WorkspaceRecord>(`SELECT ${columns} FROM workspaces WHERE owner_id=$1
        ORDER BY created_at DESC,id DESC`,[owner])).rows;
    },
    async get(id) {
      return (await pool.query<WorkspaceRecord>(`SELECT ${columns} FROM workspaces WHERE id=$1`,[id])).rows[0] ?? null;
    },
    async insert(record) {
      await pool.query("INSERT INTO workspaces(id,owner_id,name,created_at,updated_at) VALUES($1,$2,$3,$4,$5)",
        [record.id,record.ownerId,record.name,record.createdAt,record.updatedAt]);
    },
    async touch(id,owner,updatedAt) {
      await pool.query("UPDATE workspaces SET updated_at=$3 WHERE id=$1 AND owner_id=$2",[id,owner,updatedAt]);
    },
    async remove(id,owner) {
      return (await pool.query("DELETE FROM workspaces WHERE id=$1 AND owner_id=$2",[id,owner])).rowCount === 1;
    },
  };
}
