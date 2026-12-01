import type { PostgresAppDataArchiveManifest } from "@localapp/app-foundation/app-data-archive";
import { postgresAppArchives } from "../lib/postgres-app-archive.js";
import { postgresAppBackups } from "../lib/postgres-app-backups.js";
import type { FastifyInstance } from "fastify";
import { registerApplicationSettings, type ApplicationSettingsHost } from "@localapp/dsh-app-platform/settings-routes";
import { registerApplicationDataSettings, type ApplicationDataSettingsHost } from "@localapp/dsh-app-platform/data-settings-routes";
export function createApplicationSettingsHost(app: FastifyInstance): ApplicationSettingsHost {
  return { dataDir: app.config.dataDir, visitorId: req => req.visitorId };
}
import type { PostgresApplications } from "../lib/postgres-apps.js";
export function createApplicationDataSettingsHost(app: FastifyInstance, postgres?: PostgresApplications, dumpCommand?: string, restoreCommand?: string,
  archiveSignature?: {
    signManifest(manifest: PostgresAppDataArchiveManifest): string;
    verifyManifest(manifest: PostgresAppDataArchiveManifest): boolean;
  },
): ApplicationDataSettingsHost {
  return { ...createApplicationSettingsHost(app),
    ...(postgres && dumpCommand ? postgresAppArchives(dumpCommand,postgres,app.config.dataDir,{
      maxCompressedBytes:app.config.appDataArchiveMaxBytes,maxExpandedBytes:app.config.appDataExpandedMaxBytes,
      maxFileEntries:app.config.appDataArchiveMaxFiles,
    },archiveSignature,restoreCommand) : {}),
    postgresBackups: postgres && dumpCommand
      ? postgresAppBackups(dumpCommand,postgres,app.config.dataDir,app.config.appDataArchiveMaxBytes,restoreCommand) : undefined,
    usesPostgres: postgres?.hasApplication.bind(postgres), postgresDatabaseSize: postgres?.databaseSize.bind(postgres), appDataArchiveMaxBytes: app.config.appDataArchiveMaxBytes,
    appDataExpandedMaxBytes: app.config.appDataExpandedMaxBytes, appDataArchiveMaxFiles: app.config.appDataArchiveMaxFiles };
}
export async function appSettingsRoutes(app: FastifyInstance) {
  await registerApplicationSettings(app, createApplicationSettingsHost(app));
  await appDataSettingsRoutes(app);
}
export async function appDataSettingsRoutes(app: FastifyInstance) {
  await registerApplicationDataSettings(app, createApplicationDataSettingsHost(app));
}
