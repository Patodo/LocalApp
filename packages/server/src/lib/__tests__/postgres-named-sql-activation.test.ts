import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { BackendContract } from "@localapp/app-foundation/backend-contract";
import { checkPostgresNamedSqlActivation } from "../postgres-named-sql-activation.js";

describe("PostgreSQL Named SQL activation", () => {
  it.each([150000, 170000])("plans but does not execute statements on PostgreSQL %d", async version => {
    const role = "app_test_run";
    const denied = Object.assign(new Error("permission denied for table items"), { code: "42501" });
    const checked = {
      files: [],
      resources: {},
      queries: {
        list: {
          kind: "query",
          sql: "SELECT name FROM items WHERE name = :name OR name = :name",
          params: { name: { type: "string" } },
        },
      },
      mutations: {
        remove: {
          kind: "mutation",
          sql: "DELETE FROM items WHERE id = :id",
          params: { id: { type: "number" } },
        },
      },
    } satisfies BackendContract;
    const query = vi.fn(async (request: string | { text: string; values: unknown[] }) => {
      if (typeof request === "string") {
        if (request.startsWith("SELECT session_user")) return { rows: [{ role, version }] };
        return { rows: [] };
      }
      if (request.text.includes("DELETE FROM items")) throw denied;
      return { rows: [{ "QUERY PLAN": [{ Plan: { "Node Type": "Seq Scan" } }] }] };
    });
    const release = vi.fn();
    const pool = { connect: async () => ({ query, release }) } as unknown as Pool;

    await expect(checkPostgresNamedSqlActivation(pool, role, checked, (_kind, _name, sql) => sql))
      .resolves.toEqual([{ kind: "mutation", name: "remove", code: "42501", message: denied.message }]);

    const statements = query.mock.calls.map(([request]) => request);
    expect(statements[0]).toBe("BEGIN READ ONLY");
    expect(statements.at(-1)).toBe("ROLLBACK");
    expect(release).toHaveBeenCalledOnce();
    const generic = version >= 160000 ? "GENERIC_PLAN TRUE, " : "";
    expect(statements.filter(request => typeof request !== "string")).toEqual([
      {
        text: `EXPLAIN (${generic}VERBOSE TRUE, FORMAT JSON, COSTS OFF) DECLARE localapp_named_sql NO SCROLL CURSOR FOR SELECT name FROM items WHERE name = $1 OR name = $2`,
        values: [null, null],
        queryMode: "extended",
      },
      {
        text: `EXPLAIN (${generic}VERBOSE TRUE, FORMAT JSON, COSTS OFF) DELETE FROM items WHERE id = $1`,
        values: [null],
        queryMode: "extended",
      },
    ]);
  });
});
