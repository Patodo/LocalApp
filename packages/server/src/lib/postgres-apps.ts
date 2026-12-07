import type { RecordCollaborationCommit } from "@localapp/dsh-collaboration/collaboration-handler";
import { createHash, createHmac, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool, types, type PoolConfig, type PoolClient } from "pg";
import { createNamedSqlPostgresExecutor } from "@localapp/app-foundation/named-sql-postgres";
import type {
  BackendContract,
  NamedSqlPostgresExecutor,
  NamedSqlPostgresTransaction,
} from "@localapp/app-foundation/backend-contract";
import { LocalAppRuntimeError } from "@localapp/app-foundation/runtime-errors";
import {
  checkPostgresNamedSqlActivation,
  type PostgresNamedSqlActivationIssue,
} from "./postgres-named-sql-activation.js";

export type { PostgresNamedSqlActivationIssue } from "./postgres-named-sql-activation.js";

type ContentAttachment = { mutation: string; keyParam: string };

interface AppConnection {
  owner: string;
  app: string;
  schema: string;
  password: string;
  identityKey: string;
  contentReadQuery?: string;
  contentAttachment?: ContentAttachment | ContentAttachment[];
  sqlOverrides?: {
    queries?: Record<string, { sourceSha256: string; sql: string }>;
    mutations?: Record<string, { sourceSha256: string; sql: string }>;
  };
}

interface AppDatabaseConfig {
  connectionString: string;
  apps: AppConnection[];
}

type RegistryRow = { owner_id: string; app_name: string; schema_name: string; key_fingerprint: string };

function passwordVerifier(password: string): string {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password,salt,4096,32,"sha256");
  const clientKey = createHmac("sha256",salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest("base64");
  const serverKey = createHmac("sha256",salted).update("Server Key").digest("base64");
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${storedKey}:${serverKey}`;
}

function sqlForApplication(app: AppConnection): NonNullable<NamedSqlPostgresTransaction["sqlFor"]> {
  return (kind, name, sql) => {
    const overrides = kind === "query" ? app.sqlOverrides?.queries : app.sqlOverrides?.mutations;
    if (!overrides || !Object.hasOwn(overrides, name)) return sql;
    const translation = overrides[name];
    if (createHash("sha256").update(sql).digest("hex") !== translation.sourceSha256) {
      throw new LocalAppRuntimeError("PostgreSQL Named SQL translation needs to be updated for this app version", {
        status: 503, code: "db_contract_error",
      });
    }
    return translation.sql;
  };
}

export class PostgresApplications {
  private readonly connections = new Map<string, AppConnection>();
  private readonly previewConnections = new Set<string>();
  private readonly pools = new Map<string, Pool>();
  private provisioning?: { pool: Pool; key: Buffer };

  static async fromFile(file: string): Promise<PostgresApplications> {
    const config = JSON.parse(await readFile(file, "utf8")) as AppDatabaseConfig;
    return new PostgresApplications(config);
  }

  constructor(private readonly config: AppDatabaseConfig) {
    const destination = new URL(config.connectionString);
    if (!["postgresql:", "postgres:"].includes(destination.protocol) ||
        destination.username || destination.password ||
        [...destination.searchParams.keys()].some(key => !["sslmode", "sslrootcert"].includes(key))) {
      throw new Error("Application database URL must omit credentials and role overrides");
    }
    const schemas = new Set<string>();
    for (const app of config.apps) {
      const key = JSON.stringify([app.owner, app.app]);
      if (!app.owner || !app.app || !/^app_[a-z0-9_]{1,48}$/.test(app.schema) ||
          !app.password || !/^[a-f0-9]{64}$/.test(app.identityKey) ||
          this.connections.has(key) || schemas.has(app.schema)) {
        throw new Error("Invalid or duplicate PostgreSQL application database entry");
      }
      for (const overrides of [app.sqlOverrides?.queries, app.sqlOverrides?.mutations]) {
        for (const translation of Object.values(overrides ?? {})) {
          if (!/^[a-f0-9]{64}$/.test(translation.sourceSha256) ||
              typeof translation.sql !== "string" || !translation.sql.trim()) {
            throw new Error("Invalid PostgreSQL Named SQL translation");
          }
        }
      }
      if (app.contentReadQuery !== undefined &&
          (typeof app.contentReadQuery !== "string" || !/^\s*SELECT\b/i.test(app.contentReadQuery) || !/\$1\b/.test(app.contentReadQuery))) {
        throw new Error("Invalid PostgreSQL content permission query");
      }
      if (app.contentAttachment !== undefined &&
          (!app.contentReadQuery || [app.contentAttachment].flat().some(attachment =>
            !attachment || typeof attachment.mutation !== "string" || !attachment.mutation ||
            typeof attachment.keyParam !== "string" || !attachment.keyParam))) {
        throw new Error("Invalid PostgreSQL content attachment configuration");
      }
      this.connections.set(key, app);
      schemas.add(app.schema);
    }
  }

  async enableProvisioning(pool: Pool, key: Buffer): Promise<void> {
    if (key.length !== 32) throw new Error("PostgreSQL provisioning key must be exactly 32 bytes");
    const { rows: [registry] } = await pool.query<{ previews: boolean }>(
      "SELECT to_regclass('localapp_app_registry.previews') IS NOT NULL AS previews",
    );
    const { rows } = await pool.query<RegistryRow>(
      "SELECT owner_id,app_name,schema_name,key_fingerprint FROM localapp_app_registry.applications a" +
      (registry.previews ? " WHERE NOT EXISTS (SELECT 1 FROM localapp_app_registry.previews p WHERE p.schema_name=a.schema_name)" : ""),
    );
    for (const row of rows) {
      const entry = this.provisionedConnection(key,row.owner_id,row.app_name);
      if (entry.schema !== row.schema_name || this.provisioningFingerprint(entry) !== row.key_fingerprint ||
          this.hasApplication(entry.owner,entry.app)) {
        throw new Error("PostgreSQL provisioning registry does not match the configured application key");
      }
      this.connections.set(JSON.stringify([entry.owner,entry.app]),entry);
    }
    this.provisioning = { pool, key: Buffer.from(key) };
  }

  async ensureApplication(owner: string, app: string): Promise<string> {
    if (this.hasApplication(owner,app) || !this.provisioning) return this.schemaFor(owner,app);
    const { pool, key } = this.provisioning;
    const entry = this.provisionedConnection(key,owner,app);
    const { rows: [row] } = await pool.query<{ schema: string }>(
      "SELECT localapp_app_registry.provision_application($1,$2,$3,$4) AS schema",
      [owner,app,passwordVerifier(entry.password),entry.identityKey],
    );
    if (row.schema !== entry.schema) throw new Error("Unexpected application schema");
    this.connections.set(JSON.stringify([owner,app]),entry);
    return entry.schema;
  }

  async provisionPreview(owner: string, app: string, sourceOwner?: string): Promise<void> {
    if (!this.provisioning) throw new Error("PostgreSQL preview provisioning is not configured");
    const { pool, key } = this.provisioning;
    const entry = this.provisionedConnection(key, owner, app);
    const { rows: [row] } = await pool.query<{ schema: string }>(
      "SELECT localapp_app_registry.provision_preview($1,$2,$3,$4) AS schema",
      [owner, app, passwordVerifier(entry.password), entry.identityKey],
    );
    if (row.schema !== entry.schema) throw new Error("Unexpected preview schema");
    const scope = JSON.stringify([owner, app]);
    const source = sourceOwner === undefined ? undefined : this.connections.get(JSON.stringify([sourceOwner, app]));
    this.connections.set(scope, { ...entry, sqlOverrides: source?.sqlOverrides });
    this.previewConnections.add(scope);
  }

  async disposePreview(owner: string, app: string, cleanup: () => Promise<void>): Promise<void> {
    if (!this.provisioning) return;
    const key = JSON.stringify([owner, app]);
    const entry = this.connections.get(key);
    if (!entry || !this.previewConnections.has(key)) return;
    const role = entry.schema + "_run";
    const pool = this.pools.get(role);
    this.pools.delete(role);
    this.connections.delete(key);
    try {
      if (pool) await pool.end();
      await cleanup();
      await this.provisioning.pool.query("SELECT localapp_app_registry.dispose_preview($1,$2)", [owner, app]);
      this.previewConnections.delete(key);
    } catch (error) {
      this.connections.set(key, entry);
      throw error;
    }
  }

  private provisionedConnection(key: Buffer, owner: string, app: string): AppConnection {
    const scope = JSON.stringify([owner,app]);
    const derive = (purpose: string) => createHmac("sha256",key).update(purpose+"\0"+scope).digest("hex");
    return {
      owner, app, schema: "app_" + createHash("sha256").update(`${owner}/${app}`).digest("hex").slice(0,32),
      password: derive("postgres-runtime-password"), identityKey: derive("postgres-request-identity"),
    };
  }

  private provisioningFingerprint(entry: AppConnection): string {
    return createHash("sha256").update(Buffer.from(entry.identityKey,"hex")).digest("hex");
  }

  platformConnectionString(platformUrl: string): string {
    const platform = new URL(platformUrl);
    const applications = new URL(this.config.connectionString);
    if (platform.host !== applications.host) {
      throw new Error("The platform and application databases must use the same PostgreSQL endpoint");
    }
    platform.pathname = applications.pathname;
    return platform.toString();
  }

  schemaFor(owner: string, application: string): string {
    return this.requireApplication(owner, application).schema;
  }

  private requireApplication(owner: string, application: string): AppConnection {
    const app = this.connections.get(JSON.stringify([owner, application]));
    if (!app) throw new LocalAppRuntimeError("This application lacks a PostgreSQL database configuration", {
      status: 503, code: "db_contract_error",
    });
    return app;
  }

  async checkNamedSqlActivation(
    owner: string,
    application: string,
    contract: BackendContract,
  ): Promise<PostgresNamedSqlActivationIssue[]> {
    const app = this.requireApplication(owner, application);
    const role = app.schema + "_run";
    return checkPostgresNamedSqlActivation(this.pool(app, role), role, contract, sqlForApplication(app));
  }

  executor(
    owner: string,
    application: string,
    isUploader?: (key: string, user: string) => boolean,
    commit?: RecordCollaborationCommit,
  ): NamedSqlPostgresExecutor {
    const app = this.requireApplication(owner, application);
    const role = app.schema + "_run";
    const recordRevision = commit && (async (client: PoolClient, actor: string | null, action: "read" | "commit") => {
      const { rows: [row] } = await client.query<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid");
      const payload = JSON.stringify({
        role, transaction: row.xid, expires: Math.floor(Date.now()/1000)+30, action,
        owner, app: application, resource: commit.resource, recordId: commit.recordId,
        ...(action === "commit" ? {
          id: randomUUID(), actor, baseRevision: commit.baseRevision, operationId: commit.operationId,
          operationKind: commit.operationKind, now: commit.now, payload: JSON.stringify({ params: commit.params }),
        } : {}),
      });
      const proof = createHmac("sha256", Buffer.from(app.identityKey,"hex")).update("record-collaboration:"+payload).digest("hex");
      const result = await client.query<{ revision: number }>(
        "SELECT localapp_identity.record_collaboration($1,$2) AS revision", [payload,proof]);
      return Number(result.rows[0].revision);
    });
    // Resolve the pool at the start of each transaction so an idle pool can
    // be evicted without invalidating an executor retained by a route.
    return {
      transaction: (context, execute) => createNamedSqlPostgresExecutor(
        this.pool(app, role),
        async (client, identity) => {
          const { rows: [row] } = await client.query<{ transaction: string; role: string }>(
            "SELECT pg_current_xact_id()::text AS transaction, session_user::text AS role",
          );
          if (row.role !== role) throw new Error("PostgreSQL application connection used an unexpected role");
          const claims = JSON.stringify({
            role, transaction: row.transaction, user: identity.visitorId,
            expires: Math.floor(Date.now() / 1000) + 30,
          });
          const signed = createHmac("sha256", Buffer.from(app.identityKey, "hex")).update(claims).digest("hex");
          await client.query("SELECT set_config('localapp.identity', $1, true), set_config('localapp.identity_signature', $2, true)", [claims, signed]);
          if (recordRevision && commit) {
            const current = await recordRevision(client,identity.visitorId,"read");
            if (current !== commit.baseRevision) {
              throw Object.assign(new Error("Revision conflict"), { code: "revision_conflict", serverRevision: current });
            }
          }
        },
        recordRevision ? async (client, identity) => { await recordRevision(client,identity.visitorId,"commit"); } : undefined,
      ).transaction(context, transaction => execute({
        ...transaction,
        authorizeMutation(name, params) {
          const attachment = [app.contentAttachment].flat().find(entry => entry?.mutation === name);
          if (!attachment) return;
          const key = params[attachment.keyParam];
          if (!context.visitorId || typeof key !== "string" || !isUploader?.(key, context.visitorId)) {
            throw new LocalAppRuntimeError("Attachment must be uploaded by the current user", {
              status: 403, code: "db_contract_error",
            });
          }
        },
        sqlFor: sqlForApplication(app),
      })),
    };
  }

  hasApplication(owner: string, application: string): boolean {
    return this.connections.has(JSON.stringify([owner, application]));
  }

  async databaseSize(owner: string, application: string): Promise<number | undefined> {
    const entry = this.connections.get(JSON.stringify([owner, application]));
    if (!entry) return undefined;
    const { rows: [row] } = await this.pool(entry, entry.schema + "_run").query<{ size: string }>(
      `SELECT COALESCE(sum(pg_total_relation_size(c.oid)), 0)::bigint AS size
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relkind IN ('r', 'm', 'S')`, [entry.schema],
    );
    return Number(row.size);
  }

  ownsApplications(owner: string): boolean {
    return [...this.connections.values()].some(app => app.owner === owner);
  }

  protectedContent(owner: string, application: string) {
    const sql = this.connections.get(JSON.stringify([owner, application]))?.contentReadQuery;
    if (!sql) return undefined;
    const readKeys = (keys: string[], visitorId: string) => this.executor(owner, application).transaction(
      { visitorId, ownerId: owner, now: new Date() },
      async transaction => {
        const result = await transaction.query(
          `SELECT files.key FROM unnest($1::text[]) AS files(key)
           WHERE EXISTS (${sql.replace(/\$1\b/g, "files.key")})`,
          [[...new Set(keys)]], { maxRows: keys.length, maxBytes: keys.length * 256 },
        );
        return new Set(result.rows.map(row => String(row.key)));
      },
    );
    return {
      readKeys,
      canRead: async (key: string, visitorId: string) => (await readKeys([key], visitorId)).has(key),
    };
  }

  async close(): Promise<void> {
    const pools = [...this.pools.values()];
    this.pools.clear();
    await Promise.all(pools.map(pool => pool.end()));
  }

  private pool(app: AppConnection, role: string): Pool {
    const existing = this.pools.get(role);
    if (existing) {
      this.pools.delete(role);
      this.pools.set(role, existing);
      return existing;
    }
    if (this.pools.size >= 32) {
      const idle = [...this.pools].find(([, candidate]) =>
        candidate.totalCount === candidate.idleCount && candidate.waitingCount === 0);
      if (!idle) throw new LocalAppRuntimeError("PostgreSQL application connections are busy", {
        status: 503, code: "db_queue_timeout",
      });
      this.pools.delete(idle[0]);
      void idle[1].end();
    }
    const connectionString = new URL(this.config.connectionString);
    connectionString.username = role;
    connectionString.password = app.password;
    const options: PoolConfig = {
      connectionString: connectionString.toString(),
      max: 1,
      idleTimeoutMillis: 15_000,
      connectionTimeoutMillis: 5_000,
      types: {
        getTypeParser(oid, format) {
          if (oid === types.builtins.INT8 && format !== "binary") {
            return (value: string) => {
              const number = Number(value);
              return Number.isSafeInteger(number) ? number : value;
            };
          }
          return types.getTypeParser(oid, format);
        },
      },
    };
    const pool = new Pool(options);
    pool.on("error", () => console.error("[localapp] PostgreSQL idle application connection failed"));
    this.pools.set(role, pool);
    return pool;
  }
}
