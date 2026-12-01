import type { FastifyInstance } from "fastify";
import { registerKeyRoutes, type KeyRoutesHost } from "@localapp/dsh-multiuser/keys-routes";
import { createApiKey, getUserRole, listApiKeysByUser } from "../lib/meta-sqlite.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export function createKeyRoutesHost(postgres?: PostgresAuthStore): KeyRoutesHost {
  if (postgres) return {
    createApiKey: postgres.createApiKey.bind(postgres),
    getUserRole: async id => (await postgres.findUserById(id))?.role ?? null,
    listApiKeysByUser: postgres.listApiKeysByUser.bind(postgres),
    userId: req => req.userId,
  };
  return { createApiKey, getUserRole, listApiKeysByUser, userId: req => req.userId };
}
export async function keysRoutes(app: FastifyInstance) {
  return registerKeyRoutes(app, createKeyRoutesHost());
}
