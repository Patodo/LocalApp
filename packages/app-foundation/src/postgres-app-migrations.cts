import { createHash } from "node:crypto";
import { Client } from "pg";
import { validateMigrationFilenames } from "./migrations.cjs";

export interface PostgresAppMigration { filename: string; digest: string; sql: string }

export async function applyPostgresAppMigrations(
  connectionString: string, schema: string, migrations: readonly PostgresAppMigration[],
  expectedHistory?: ReadonlyMap<string, string>,
): Promise<number> {
  if (!/^app_[a-z0-9_]{1,48}$/.test(schema)) throw new Error("Invalid application schema");
  const validation = validateMigrationFilenames(migrations.map(migration => migration.filename));
  if (!validation.valid) throw new Error(validation.errors.join("\n"));
  const ordered = [...migrations].sort((left,right) => Number(left.filename.slice(0,3)) - Number(right.filename.slice(0,3)));
  for (const { filename,digest,sql } of ordered) {
    if (!/^[a-f0-9]{64}$/.test(digest) || !sql.trim()) throw new Error(`Invalid migration content: ${filename}`);
    if (expectedHistory && expectedHistory.get(filename) !== digest) throw new Error(`Unexpected migration checksum: ${filename}`);
  }
  const client = new Client({ connectionString });
  await client.connect();
  const table = `"${schema}"._localapp_applied_migrations`;
  try {
    await client.query("BEGIN");
    const { rows: [database] } = await client.query(`
      SELECT current_database() AS name, pg_get_userbyid(n.nspowner) AS owner,
        r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolbypassrls OR r.rolreplication AS elevated
      FROM pg_catalog.pg_namespace n
      CROSS JOIN pg_catalog.pg_roles r
      WHERE n.nspname=$1 AND r.rolname=session_user`,[schema]);
    if (database?.name !== "localapp_apps" || database.owner !== schema+"_owner") {
      throw new Error("Migration must target an application schema in localapp_apps");
    }
    if (database.elevated) throw new Error("Use an application migration login instead of a database administrator");
    await client.query(`SET LOCAL ROLE "${schema}_owner"`);
    await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock(pg_catalog.hashtextextended($1,0))",["localapp-app-migration:"+schema]);
    await client.query(`CREATE TABLE IF NOT EXISTS ${table} (
      filename text PRIMARY KEY, checksum text NOT NULL, applied_at text NOT NULL)`);
    await client.query(`GRANT SELECT ON ${table} TO localapp_platform`);
    const history = await client.query<{ filename: string; checksum: string }>(`SELECT filename,checksum FROM ${table}`);
    if (expectedHistory) {
      for (const record of history.rows) {
        if (expectedHistory.get(record.filename) !== record.checksum) {
          throw new Error(`Migration history changed: ${record.filename}`);
        }
      }
    }
    const applied = new Map(history.rows.map(row => [row.filename, row.checksum]));
    for (const { filename, digest } of ordered) {
      if (applied.has(filename) && applied.get(filename) !== digest) {
        throw new Error(`Previously applied migration has a different original checksum: ${filename}`);
      }
    }
    const pending = ordered.filter(migration => !applied.has(migration.filename));
    for (const { filename, digest, sql } of pending) {
      // Keep the translation inside PostgreSQL's DO block. It cannot commit
      // independently of the migration history insert.
      const tag = "$localapp_" + createHash("sha256").update(sql).digest("hex") + "$";
      if (sql.includes(tag)) throw new Error("Unexpected migration delimiter");
      const body = `BEGIN EXECUTE ${tag}${sql}${tag}; END`;
      const block = tag.replace("$localapp_","$block_");
      if (body.includes(block)) throw new Error("Unexpected migration delimiter");
      await client.query(`DO LANGUAGE plpgsql ${block}${body}${block}`);
      await client.query(`INSERT INTO ${table} (filename,checksum,applied_at) VALUES ($1,$2,$3)`,
        [filename,digest,new Date().toISOString()]);
    }
    await client.query("COMMIT");
    return pending.length;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
