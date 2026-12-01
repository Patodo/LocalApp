import { withAppDataObjectWrite } from "@localapp/app-foundation/app-data-maintenance";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { IssueSavedViewStore } from "@localapp/dsh-app-platform/issues-routes";
import {
  IssueSavedViewLimitError, MAX_ISSUE_SAVED_VIEWS, normalizeIssueSavedViewInput, rowToSavedView,
} from "@localapp/dsh-app-platform/issue-saved-views";
import type { PostgresApplications } from "./postgres-apps.js";

export function postgresIssueSavedViews(pool: Pool, apps: PostgresApplications): IssueSavedViewStore {
  const schema = (dbPath: string) => {
    const directory = path.dirname(dbPath);
    return apps.schemaFor(path.basename(path.dirname(directory)), path.basename(directory));
  };
  const table = (dbPath: string) => `"${schema(dbPath)}"._issue_saved_views`;
  function transaction<T>(dbPath: string, userId: string, operation: (client: PoolClient) => Promise<T>): Promise<T> {
    return withAppDataObjectWrite(path.dirname(dbPath),async () => {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [JSON.stringify(["issue-saved-views", schema(dbPath), userId])]);
        const result = await operation(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { discard = true; }
        if ((error as { code?: string }).code === "23505") throw new Error("Saved view name already exists");
        throw error;
      } finally { client.release(discard); }
    });
  }
  async function assertCapacity(client: PoolClient, dbPath: string, userId: string) {
    const { rows: [row] } = await client.query(`SELECT count(*) AS count FROM ${table(dbPath)} WHERE user_id=$1`, [userId]);
    if (Number(row.count) >= MAX_ISSUE_SAVED_VIEWS) throw new IssueSavedViewLimitError();
  }
  async function insert(client: PoolClient, dbPath: string, userId: string, input: ReturnType<typeof normalizeIssueSavedViewInput>) {
    const { rows: [row] } = await client.query(`INSERT INTO ${table(dbPath)}
      (user_id,name,description,query_json,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$5) RETURNING *`,
      [userId, input.name, input.description, JSON.stringify(input.query), new Date().toISOString()]);
    return rowToSavedView(row);
  }
  return {
    async listIssueSavedViews(dbPath, userId) {
      const { rows } = await pool.query(`SELECT * FROM ${table(dbPath)} WHERE user_id=$1 ORDER BY id`, [userId]);
      return rows.map(rowToSavedView);
    },
    async createIssueSavedView(dbPath, userId, input) {
      const normalized = normalizeIssueSavedViewInput(input);
      return transaction(dbPath, userId, async client => {
        await assertCapacity(client, dbPath, userId);
        return insert(client, dbPath, userId, normalized);
      });
    },
    async updateIssueSavedView(dbPath, userId, id, input) {
      return transaction(dbPath, userId, async client => {
        const { rows: [row] } = await client.query(`SELECT * FROM ${table(dbPath)} WHERE id=$1 AND user_id=$2`, [id, userId]);
        if (!row) return null;
        const current = rowToSavedView(row);
        const next = normalizeIssueSavedViewInput({
          name: input.name ?? current.name, description: input.description ?? current.description,
          query: input.query ?? current.query,
        });
        const { rows: [updated] } = await client.query(`UPDATE ${table(dbPath)}
          SET name=$3,description=$4,query_json=$5,updated_at=$6 WHERE id=$1 AND user_id=$2 RETURNING *`,
          [id, userId, next.name, next.description, JSON.stringify(next.query), new Date().toISOString()]);
        return updated ? rowToSavedView(updated) : null;
      });
    },
    async duplicateIssueSavedView(dbPath, userId, id) {
      return transaction(dbPath, userId, async client => {
        const { rows } = await client.query(`SELECT * FROM ${table(dbPath)} WHERE user_id=$1`, [userId]);
        const currentRow = rows.find(row => Number(row.id) === id);
        if (!currentRow) return null;
        if (rows.length >= MAX_ISSUE_SAVED_VIEWS) throw new IssueSavedViewLimitError();
        const current = rowToSavedView(currentRow);
        const names = new Set(rows.map(row => row.name));
        let suffix = " copy";
        let duplicate = 2;
        const characters = Array.from(current.name);
        let name = characters.slice(0, 50 - suffix.length).join("") + suffix;
        while (names.has(name)) {
          suffix = ` copy ${duplicate++}`;
          name = characters.slice(0, 50 - suffix.length).join("") + suffix;
        }
        return insert(client, dbPath, userId, { ...current, name });
      });
    },
    async deleteIssueSavedView(dbPath, userId, id) {
      const result = await withAppDataObjectWrite(path.dirname(dbPath),() =>
        pool.query(`DELETE FROM ${table(dbPath)} WHERE id=$1 AND user_id=$2`,[id,userId]));
      return result.rowCount === 1;
    },
  };
}
