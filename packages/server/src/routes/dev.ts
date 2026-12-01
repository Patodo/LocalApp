import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { FastifyInstance } from "fastify";
import { createDevToolkit, type DevToolkitHost } from "@localapp/dsh-app-development/dev-toolkit-routes";
import { findUserById, listAllUsersBasic, validateApiKey } from "../lib/meta-sqlite.js";
import { listRecentRequestLogs } from "../lib/request-logger.js";
const contributions = new WeakMap<FastifyInstance["server"], ReturnType<typeof createDevToolkit>>();
export function devToolkitContribution(app: FastifyInstance, factory: typeof createDevToolkit = createDevToolkit, postgres?: {
  auth: PostgresAuthStore;
  usesPostgres: DevToolkitHost["usesPostgres"];
  postgresBackups: DevToolkitHost["postgresBackups"];
  recentRequests?: DevToolkitHost["recentRequests"];
}) {
  let contribution = contributions.get(app.server);
  if (!contribution) {
    contribution = factory({ dataDir: app.config.dataDir, user: postgres?.auth.findUserById.bind(postgres.auth) ?? findUserById,
      users: postgres?.auth.listAllUsersPlatform.bind(postgres.auth) ?? listAllUsersBasic,
      keyOwner: postgres?.auth.validateApiKey.bind(postgres.auth) ?? validateApiKey,
      userId: request => request.userId,
      recentRequests: postgres?.recentRequests ?? listRecentRequestLogs,
      usesPostgres: postgres?.usesPostgres, postgresBackups: postgres?.postgresBackups,
      setIdentity(request, user) {
        request.visitorId = user?.id ?? null; request.visitorName = user?.name ?? null;
        request.visitorRole = user?.role === "admin" ? "admin" : user ? "user" : null; request.userId = user?.id ?? "";
      } });
    contributions.set(app.server, contribution);
  }
  return contribution;
}
export async function installDevRequestContext(app: FastifyInstance): Promise<void> { return devToolkitContribution(app).installRequestContext(app); }
export async function devRoutes(app: FastifyInstance): Promise<void> { return devToolkitContribution(app).register(app); }
