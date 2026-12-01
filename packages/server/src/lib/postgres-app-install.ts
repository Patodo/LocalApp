import { readFile } from "node:fs/promises";
import path from "node:path";
import { applyPostgresAppMigrations, type PostgresAppMigration } from "@localapp/app-foundation/postgres-app-migrations";
import type { Pool } from "pg";
import { AppInstallError, type VerifyPostgresAppMigrations } from "@localapp/app-foundation/app-installer";
import type { PostgresApplications } from "./postgres-apps.js";

const builtinWorkItems = {
  filename: "001_work_items.sql",
  checksum: "611c67b40a80b66332213827bc833c8caca4e0d3fe1ff406fe3bfb62f4d078e5",
};

interface AppMigrationApproval {
  owner: string;
  app: string;
  connectionFile: string;
  migrations: PostgresAppMigration[];
}

export function postgresAppMigrationVerifier(pool: Pool, apps: PostgresApplications, approvalsFile?: string): VerifyPostgresAppMigrations {
  return async (owner, app, migrations) => {
    const schema = await apps.ensureApplication(owner,app);
    const table = `"${schema}"._localapp_applied_migrations`;
    const exists = (await pool.query<{ available: boolean }>(
      "SELECT to_regclass($1) IS NOT NULL AS available", [table],
    )).rows[0].available;
    const rows = exists
      ? (await pool.query<{ filename: string; checksum: string }>(`SELECT filename,checksum FROM ${table}`)).rows
      : [];
    const applied = new Map(rows.map(row => [row.filename,row.checksum]));
    const packaged = new Map(migrations.map(row => [row.filename,row.checksum]));
    for (const [filename, checksum] of applied) {
      if (packaged.get(filename) !== checksum) {
        const reason = packaged.has(filename) ? "has a different checksum" : "is missing from this package";
        throw new AppInstallError("APP_MIGRATION_CONFLICT",
          `Migration ${filename} is already applied in PostgreSQL but ${reason}. Restore the original file.`,409,filename);
      }
    }
    const pending = migrations.filter(migration => !applied.has(migration.filename));
    if (pending.length === 0) return;
    if (pending.length === 1 && pending[0].filename === builtinWorkItems.filename &&
      pending[0].checksum === builtinWorkItems.checksum) {
      const result = await pool.query<{ available: boolean }>(
        "SELECT to_regprocedure('localapp_app_registry.install_builtin_work_items(name)') IS NOT NULL AS available",
      );
      if (result.rows[0].available) {
        await pool.query("SELECT localapp_app_registry.install_builtin_work_items($1)", [schema]);
        return;
      }
    }
    const required = (filename: string) => new AppInstallError("APP_POSTGRES_MIGRATION_REQUIRED",
      `Migration ${filename} needs a matching PostgreSQL migration before activation.`,409,filename);
    if (!approvalsFile) throw required(pending[0].filename);
    const approvals = JSON.parse(await readFile(approvalsFile,"utf8")) as AppMigrationApproval[];
    const approval = approvals.find(row => row.owner === owner && row.app === app);
    if (!approval) throw required(pending[0].filename);
    const batch = pending.map(({filename,checksum}) => {
      const found = approval.migrations.find(row => row.filename === filename && row.digest === checksum);
      if (!found) throw required(filename);
      return found;
    });
    const connection = (await readFile(path.resolve(path.dirname(approvalsFile),approval.connectionFile),"utf8")).trim();
    try {
      await applyPostgresAppMigrations(connection,schema,batch,packaged);
    } catch (error) {
      throw new AppInstallError("APP_POSTGRES_MIGRATION_FAILED",
        "PostgreSQL application migrations could not be applied",409,undefined,{cause:error});
    }
  };
}
