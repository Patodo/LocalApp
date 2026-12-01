import { registerPlatformData, type PlatformDataHost } from "@localapp/dsh-app-platform/platform-data-routes";
import type { FastifyInstance } from "fastify";
import { findGroupById, findUserById, listAllUsersPlatform, listSystemGroups, validateApiKey } from "../lib/meta-sqlite.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { PostgresGroupsStore } from "../lib/postgres-groups.js";

export function createPlatformDataHost(postgres?: { auth: PostgresAuthStore; groups: PostgresGroupsStore }): PlatformDataHost {
  if (postgres) return {
    users: postgres.auth.listAllUsersPlatform.bind(postgres.auth),
    user: postgres.auth.findUserById.bind(postgres.auth),
    groups: postgres.groups.listSystemGroups.bind(postgres.groups),
    group: postgres.groups.findGroupById.bind(postgres.groups),
    async allow(request) {
      if (request.visitorId) return true;
      const key = request.headers["x-api-key"];
      return typeof key === "string" && !!await postgres.auth.validateApiKey(key);
    },
  };
  return { users: listAllUsersPlatform, user: findUserById, groups: listSystemGroups, group: findGroupById,
    allow: request => { const key = request.headers["x-api-key"]; return Boolean(typeof key === "string" && validateApiKey(key) || request.visitorId); } };
}
export async function platformDataRoutes(app: FastifyInstance) { return registerPlatformData(app, createPlatformDataHost()); }
