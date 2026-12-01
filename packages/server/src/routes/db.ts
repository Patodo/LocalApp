import type { FastifyInstance } from "fastify";
import type { ApplicationDatabaseHost } from "@localapp/dsh-app-platform/db-routes";
import type { PostgresApplications } from "../lib/postgres-apps.js";
import { exportPostgresAppSnapshot } from "../lib/postgres-app-snapshot.js";

export function createApplicationDatabaseHost(app: FastifyInstance, postgres?: PostgresApplications, command?: string): ApplicationDatabaseHost {
  return {
    dataDir: app.config.dataDir,
    userId: req => req.userId,
    usesPostgres: postgres?.hasApplication.bind(postgres),
    postgresSnapshot: postgres && command ? (owner,name) => exportPostgresAppSnapshot(
      command,postgres.schemaFor(owner,name),app.config.dataDir,app.config.appDataArchiveMaxBytes,
    ) : undefined,
  };
}
