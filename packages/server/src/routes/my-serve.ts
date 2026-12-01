import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { FastifyInstance } from "fastify";
import path from "node:path";
import { registerPersonalPages, type PersonalPagesHost } from "@localapp/dsh-multiuser/personal-pages";
import { getUserRole } from "../lib/meta-sqlite.js";
export function createPersonalPagesHost(options: { webRoot?: string; postgres?: PostgresAuthStore } = {}): PersonalPagesHost {
  const userRole = options.postgres ? async (userId: string) => (await options.postgres!.findUserById(userId))?.role ?? null : getUserRole;
  return { webRoot: options.webRoot ?? path.resolve(__dirname, "../../../web/out"), visitor: request => request.visitorId, userRole };
}
export async function myServeRoutes(app: FastifyInstance, options: { webRoot?: string } = {}) { return registerPersonalPages(app, createPersonalPagesHost(options)); }
