import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { Pool } from "pg";
import type { PostgresApplications } from "./postgres-apps.js";
import type { VerifyPostgresAppMigrations } from "@localapp/app-foundation/app-installer";
import { VerificationSessionError, type VerificationPostgresStore } from "@localapp/dsh-app-platform/verification-sessions";

const runCommand = promisify(execFile);

async function cloneVerificationSchema(command: string, source: string, target: string): Promise<void> {
  if (!path.isAbsolute(command) || ![source, target].every(value => /^app_[a-f0-9]{32}$/.test(value))) {
    throw new Error("Invalid PostgreSQL schema clone configuration");
  }
  await runCommand(command, [source, target], { timeout: 120_000, maxBuffer: 256 * 1024 });
}

export async function copyPostgresApplicationRows(pool: Pool, sourceSchema: string, temporaryOwner: string, app: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    const { rows: [result] } = await client.query<{ tables: number }>(
      "SELECT localapp_app_registry.copy_preview_data($1::name,$2,$3) AS tables",
      [sourceSchema, temporaryOwner, app],
    );
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function postgresVerificationStore(apps: PostgresApplications, pool: Pool,
  verifyMigrations: VerifyPostgresAppMigrations, cloneCommand?: string,
): VerificationPostgresStore {
  return {
    applies: (owner, app) => apps.hasApplication(owner, app),
    async create(input, temporaryOwner, maxBytes) {
      if ((await apps.databaseSize(input.owner, input.app) ?? Infinity) > maxBytes) {
        throw new VerificationSessionError("Application database exceeds verification copy limit", "verification_database_too_large", 413);
      }
      const source = apps.schemaFor(input.owner, input.app);
      try {
        await apps.provisionPreview(temporaryOwner, input.app, input.owner);
        if (cloneCommand) {
          await cloneVerificationSchema(cloneCommand, source, apps.schemaFor(temporaryOwner, input.app));
        } else {
          const table = `"${source}"._localapp_applied_migrations`;
          const { rows } = await pool.query<{ filename: string; checksum: string }>(`SELECT filename,checksum FROM ${table}`);
          await verifyMigrations(temporaryOwner, input.app, rows);
        }
        await copyPostgresApplicationRows(pool, source, temporaryOwner, input.app);
      } catch {
        throw new VerificationSessionError("Could not prepare an isolated PostgreSQL copy for this application", "verification_database_copy_failed", 409);
      }
    },
    dispose: (owner, app) => apps.disposePreview(owner, app, async () => {}),
  };
}
