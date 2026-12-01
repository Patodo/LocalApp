import type { Pool, PoolClient, QueryConfig } from "pg";
import type { NamedSqlExecutionContext, NamedSqlPostgresExecutor } from "./backend-contract.cjs";
import { LocalAppRuntimeError } from "./runtime-errors.cjs";

export function createNamedSqlPostgresExecutor(
  pool: Pool,
  establishIdentity: (client: PoolClient, context: NamedSqlExecutionContext) => Promise<void>,
  beforeCommit?: (client: PoolClient, context: NamedSqlExecutionContext) => Promise<void>,
): NamedSqlPostgresExecutor {
  return {
    async transaction(context, execute) {
      const client = await pool.connect();
      let releaseError: Error | undefined;
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '10s'");
        await establishIdentity(client, context);
        const value = await execute({
          async query(sql, params, budget) {
            // A cursor bounds what is sent to Node without rewriting query order or pagination.
            // Extended protocol also rejects multiple statements, even with zero bind values.
            const declaration: QueryConfig & { queryMode: "extended" } = {
              text: `DECLARE localapp_named_sql NO SCROLL CURSOR FOR ${stripTerminator(sql)}`,
              values: params,
              queryMode: "extended",
            };
            await client.query(declaration);
            const rows: Record<string, unknown>[] = [];
            let columns: string[] = [];
            let bytes = 0;
            for (;;) {
              const batchSize = Math.min(32, budget.maxRows - rows.length + 1);
              const batch = await client.query(`FETCH FORWARD ${batchSize} FROM localapp_named_sql`);
              if (columns.length === 0) {
                columns = batch.fields.map(field => field.name);
                bytes = Buffer.byteLength(JSON.stringify({ columns, rows: [] }));
              }
              for (const row of batch.rows) {
                rows.push(row);
                bytes += Buffer.byteLength(JSON.stringify(row)) + (rows.length > 1 ? 1 : 0);
              }
              if (rows.length > budget.maxRows || bytes > budget.maxBytes) {
                throw new LocalAppRuntimeError("Named SQL result exceeded platform budget. Use pagination or more selective filters.", {
                  status: 413,
                  code: "named_sql_result_too_large",
                });
              }
              if (batch.rows.length < batchSize) break;
            }
            await client.query("CLOSE localapp_named_sql");
            return { columns, rows };
          },
          async mutate(sql, params) {
            const query: QueryConfig & { queryMode: "extended" } = {
              text: sql,
              values: params,
              queryMode: "extended",
            };
            const result = await client.query(query);
            const returnedId = result.rows[0]?.id;
            const lastInsertRowId = result.command === "INSERT" && result.rowCount === 1 &&
              (typeof returnedId === "number" || (typeof returnedId === "string" && /^-?\d+$/.test(returnedId))) &&
              Number.isSafeInteger(Number(returnedId)) ? Number(returnedId) : undefined;
            return { changes: result.rowCount ?? 0, lastInsertRowId };
          },
        });
        await beforeCommit?.(client, context);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          releaseError = rollbackError instanceof Error ? rollbackError : new Error("PostgreSQL rollback failed");
        }
        throw error;
      } finally {
        if (!releaseError) {
          try {
            await client.query("DISCARD ALL");
          } catch (resetError) {
            releaseError = resetError instanceof Error ? resetError : new Error("PostgreSQL session reset failed");
          }
        }
        client.release(releaseError);
      }
    },
  };
}

function stripTerminator(sql: string): string {
  return sql.trimEnd().replace(/;$/, "");
}
