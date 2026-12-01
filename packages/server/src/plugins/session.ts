import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { registerBrowserSessions, type BrowserSessionHost } from "@localapp/dsh-multiuser/browser-sessions";
import { findUserById } from "../lib/meta-sqlite.js";
import { refreshAuthSession, resolveAuthSession, revokeAuthSession } from "../lib/auth-sessions.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export function createBrowserSessionHost(postgres?: PostgresAuthStore): BrowserSessionHost {
  return {
    token: req => req.cookies?.token,
    findUserById: postgres?.findUserById.bind(postgres) ?? findUserById,
    refreshAuthSession: postgres?.refreshAuthSession.bind(postgres) ?? refreshAuthSession,
    resolveAuthSession: postgres?.resolveAuthSession.bind(postgres) ?? resolveAuthSession,
    revokeAuthSession: postgres?.revokeAuthSession.bind(postgres) ?? revokeAuthSession,
  };
}
async function session(app: FastifyInstance) {
  return registerBrowserSessions(app, createBrowserSessionHost());
}
export const sessionPlugin = fp(session, { name: "session" });
