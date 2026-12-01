import { withAppDataObjectWrite } from "@localapp/app-foundation/app-data-maintenance";
import type { Pool, PoolClient } from "pg";
import type { CrdtPersistence } from "@localapp/dsh-collaboration/crdt-store";

export function postgresCrdt(pool: Pool, schema: string, pageDir?: string): CrdtPersistence {
  if (!/^app_[a-z0-9_]{1,48}$/.test(schema)) throw new Error("Invalid application schema");
  const table = `"${schema}"._localapp_crdt_documents`;
  async function read(client: Pool | PoolClient, resource: string, documentId: string) {
    return (await client.query<{ snapshot: Buffer }>(`SELECT snapshot FROM ${table} WHERE resource=$1 AND document_id=$2`,
      [resource,documentId])).rows[0]?.snapshot ?? null;
  }
  const store: CrdtPersistence = {
    read: (resource,documentId) => read(pool,resource,documentId),
    async update(resource,documentId,actorId,apply) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [JSON.stringify(["localapp-crdt",schema,resource,documentId])]);
        const { snapshot, updatedAt, result } = await apply(await read(client,resource,documentId));
        await client.query(`INSERT INTO ${table} (resource,document_id,snapshot,updated_by,updated_at)
          VALUES ($1,$2,$3,$4,$5) ON CONFLICT (resource,document_id) DO UPDATE SET
          snapshot=excluded.snapshot,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
        [resource,documentId,Buffer.from(snapshot),actorId,updatedAt]);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { discard = true; }
        throw error;
      } finally {
        client.release(discard);
      }
    },
  };
  if (!pageDir) return store;
  return {
    read: (resource,documentId) => withAppDataObjectWrite(pageDir,() => store.read(resource,documentId)),
    update: (resource,documentId,actorId,apply) => withAppDataObjectWrite(pageDir,() => store.update(resource,documentId,actorId,apply)),
  };
}
