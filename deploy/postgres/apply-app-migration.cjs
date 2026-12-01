// Run with a connection as the target application's schema owner or a
// dedicated login allowed to assume that owner. Supply a reviewed translation.
const { createHash } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const path = require("node:path");
const serverRequire = createRequire(path.resolve(__dirname, "../../packages/server/package.json"));
const { applyPostgresAppMigrations } = serverRequire("@localapp/app-foundation/postgres-app-migrations");
const { validateMigrationFilenames } = serverRequire("@localapp/app-foundation/migrations");

async function main() {
  const [schema, ...files] = process.argv.slice(2);
  if (!schema || !/^app_[a-z0-9_]{1,48}$/.test(schema) || files.length === 0 || files.length % 2 !== 0) {
    throw new Error("Usage: node apply-app-migration.cjs <app_schema> <original.sql> <postgres.sql> [<original.sql> <postgres.sql> ...]");
  }
  const migrations = [];
  const names = files.filter((_, index) => index % 2 === 0).map(file => path.basename(file));
  const validation = validateMigrationFilenames(names);
  if (!validation.valid) throw new Error(validation.errors.join("\n"));
  for (let index = 0; index < files.length; index += 2) {
    const [originalFile, postgresFile] = files.slice(index, index + 2);
    const filename = path.basename(originalFile);
    const [original, sql] = await Promise.all([readFile(originalFile), readFile(postgresFile, "utf8")]);
    if (!sql.trim()) throw new Error(`PostgreSQL migration is empty: ${filename}`);
    migrations.push({ filename, digest: createHash("sha256").update(original).digest("hex"), sql });
  }
  const connectionFile = process.env.LOCALAPP_POSTGRES_MIGRATION_URL_FILE;
  if (!connectionFile) throw new Error("Set LOCALAPP_POSTGRES_MIGRATION_URL_FILE to the private connection file");
  const applied = await applyPostgresAppMigrations((await readFile(connectionFile, "utf8")).trim(),schema,migrations);
  if (migrations.length === 1) {
    process.stdout.write(applied ? "Migration applied\n" : "Migration already applied\n");
  } else {
    process.stdout.write(`Migrations applied: ${applied}, already applied: ${migrations.length - applied}\n`);
  }
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
