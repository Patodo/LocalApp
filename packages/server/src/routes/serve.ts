import type { FastifyInstance, FastifyRequest } from "fastify";
import path from "node:path";
import {getPageDir} from "@localapp/dsh-app-platform/page-storage";
import {getDbPath} from "@localapp/dsh-app-platform/app-db";
import { registerApplicationEntry, type ApplicationEntryHost } from "@localapp/dsh-app-platform/application-entry-routes";
import { pushPageView } from "../lib/request-logger.js";
import { listUsers, validateApiKey, findUserById } from "../lib/meta-sqlite.js";
import { resolveRecipients, persistNotifications } from "../lib/notifications-db.js";
import { putObject, getObject, openObject } from "../lib/s3-client.js";
import { handleDesktopActionCreation } from "./desktop-actions.js";
import { handleDeviceActionCreation } from "./device-actions.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export function createApplicationEntryHost(app: FastifyInstance, options: {
  webRoot?: string;
  pushPageView?: ApplicationEntryHost["pushPageView"];
  collaborationPostgres?: ApplicationEntryHost["collaborationPostgres"];
  crdtPersistence?: ApplicationEntryHost["crdtPersistence"];
  postgresNamedSql?: ApplicationEntryHost["postgresNamedSql"];
  postgresAuth?: PostgresAuthStore;
  protectedContent?: ApplicationEntryHost["protectedContent"];
  notifications?: ApplicationEntryHost["notifications"];
} = {}): ApplicationEntryHost {
  const apiKeyUsers = new WeakMap<FastifyRequest, Promise<{ id: string; name: string } | null>>();
  const postgresAuth = options.postgresAuth;
  function apiKeyVisitor(request: FastifyRequest) {
    const key = request.headers["x-api-key"];
    if (!postgresAuth || typeof key !== "string") return Promise.resolve(null);
    const cached = apiKeyUsers.get(request);
    if (cached) return cached;
    const user = postgresAuth.validateApiKey(key)
      .then(id => id ? postgresAuth.findUserById(id) : null);
    apiKeyUsers.set(request, user);
    return user;
  }
  return { webRoot: options.webRoot ?? path.resolve(__dirname, "../../../web/out"),
    collaborationPostgres: options.collaborationPostgres,
    crdtPersistence: options.crdtPersistence,
    crdtUser: postgresAuth?.findUserById.bind(postgresAuth),
    crdtKeyOwner: postgresAuth?.validateApiKey.bind(postgresAuth),
    postgresNamedSql: options.postgresNamedSql,
    protectedContent: options.protectedContent,
    apiKeyVisitor: postgresAuth ? apiKeyVisitor : undefined,
    dataDir: request => request?.developmentPreview?.dataDir ?? app.config.dataDir,
    isDevelopmentPreview: request => Boolean(request.developmentPreview),
    previewData: request => {
      const preview = request.developmentPreview;
      return preview?.productionOwner
        ? { postgres: preview.postgres, databasePath: getDbPath(getPageDir(app.config.dataDir,preview.productionOwner,preview.app)), ownerId: preview.productionOwner, readSource: preview.readSource ?? preview.dataMode ?? "test", writeSource: preview.writeSource ?? "test" } : undefined;
    },
    visitorId: request => request.visitorId, visitorName: request => request.visitorName,
    userId: request => request.userId, now: request => request.devNow,
    keyOwner: postgresAuth?.validateApiKey.bind(postgresAuth) ?? validateApiKey,
    user: postgresAuth?.findUserById.bind(postgresAuth) ?? findUserById,
    userCount: () => postgresAuth ? postgresAuth.countUsers() : listUsers(1, 1).total,
    pushPageView: options.pushPageView ?? pushPageView,
    notifications: options.notifications ?? { resolveRecipients, persistNotifications }, storage: { putObject, getObject, openObject },
    sessions: app.verificationSessions, desktopAction: handleDesktopActionCreation, deviceAction: handleDeviceActionCreation };
}
export async function serveRoutes(app: FastifyInstance, options: { webRoot?: string } = {}) { return registerApplicationEntry(app, createApplicationEntryHost(app, options)); }
