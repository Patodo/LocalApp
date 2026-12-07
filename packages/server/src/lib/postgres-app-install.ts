import { readFile } from "node:fs/promises";
import path from "node:path";
import { applyPostgresAppMigrations, type PostgresAppMigration } from "@localapp/app-foundation/postgres-app-migrations";
import type { Pool } from "pg";
import { AppInstallError, type VerifyPostgresAppActivation, type VerifyPostgresAppMigrations } from "@localapp/app-foundation/app-installer";
import type { PostgresApplications } from "./postgres-apps.js";

const builtinWorkItems = {
  filename: "001_work_items.sql",
  checksum: "611c67b40a80b66332213827bc833c8caca4e0d3fe1ff406fe3bfb62f4d078e5",
};

interface AppMigrationApproval {
  owner: string;
  app: string;
  connectionFile: string;
  migrations: Array<{ filename: string; digest: string; sql?: string; postgresDigest?: string }>;
}

export function postgresAppMigrationVerifier(pool: Pool, apps: PostgresApplications, approvalsFile?: string): VerifyPostgresAppMigrations {
  const verifyActivation = postgresAppActivationVerifier(apps);
  const migrate: VerifyPostgresAppMigrations = async (owner, app, migrations) => {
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
      pending[0].checksum === builtinWorkItems.checksum && !pending[0].postgres) {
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
    const batch: PostgresAppMigration[] = pending.map(({filename,checksum,postgres}) => {
      const found = approval.migrations.find(row => row.filename === filename && row.digest === checksum
        && (postgres ? row.postgresDigest === postgres.digest : typeof row.sql === "string"));
      if (!found) throw required(filename);
      if (postgres) {
        return { filename, digest: checksum, sql: postgres.sql };
      }
      if (typeof found.sql !== "string") throw required(filename);
      return { filename, digest: checksum, sql: found.sql };
    });
    const connection = (await readFile(path.resolve(path.dirname(approvalsFile),approval.connectionFile),"utf8")).trim();
    try {
      await applyPostgresAppMigrations(connection,schema,batch,packaged);
    } catch (error) {
      throw new AppInstallError("APP_POSTGRES_MIGRATION_FAILED",
        "PostgreSQL application migrations could not be applied",409,undefined,{cause:error});
    }
  };
  return async (owner, app, migrations, loadContract) => {
    await migrate(owner, app, migrations);
    if (loadContract) await verifyActivation(owner, app, loadContract);
  };
}

export function postgresAppActivationVerifier(apps: PostgresApplications): VerifyPostgresAppActivation {
  return async (owner, app, loadContract) => {
    if (!apps.hasApplication(owner, app)) return;
    let issues;
    try {
      const contract = loadContract();
      if (!contract) return;
      issues = await apps.checkNamedSqlActivation(owner, app, contract);
    } catch (error) {
      throw new AppInstallError("APP_POSTGRES_NAMED_SQL_CHECK_FAILED",
        "无法检查应用的 PostgreSQL Named SQL，请检查应用后端和数据库连接。", 409, undefined, { cause: error });
    }
    if (issues.length === 0) return;
    const details = issues.slice(0, 8).map(issue => `${issue.name}：${issue.message}`);
    if (issues.length > details.length) details.push(`还有 ${issues.length - details.length} 条`);
    throw new AppInstallError("APP_POSTGRES_NAMED_SQL_INVALID",
      `PostgreSQL Named SQL 检查发现 ${issues.length} 条失败。 ${details.join("；")}`, 409, issues[0].name);
  };
}
