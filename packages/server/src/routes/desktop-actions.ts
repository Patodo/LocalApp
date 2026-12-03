import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { FastifyInstance } from "fastify";
import { createDesktopActionRoutes } from "@localapp/dsh-device-services/desktop-actions-routes";
import { createDeviceActionStore, type AsyncDeviceActionStore } from "@localapp/dsh-device-services/desktop-actions-db";
import { getDb, flushMetaDb, findUserById, validateApiKey } from "../lib/meta-sqlite.js";
import { createRequestUserRequirement } from "../plugins/auth.js";
import { guardTimerCallback } from "../lib/timer-guard.js";
import { DESKTOP_ACTION_PROTOCOL_VERSION, wsManager } from "../lib/ws-manager.js";
const contributions = new WeakMap<FastifyInstance["server"], ReturnType<typeof createDesktopActionRoutes>>();
export function desktopActionContribution(app: FastifyInstance, factory: typeof createDesktopActionRoutes = createDesktopActionRoutes, postgres?: { store: AsyncDeviceActionStore; auth: PostgresAuthStore }) {
  let contribution = contributions.get(app.server);
  if (!contribution) {
    contribution = factory({ protocolVersion: DESKTOP_ACTION_PROTOCOL_VERSION, connection: wsManager,
      store: postgres?.store ?? createDeviceActionStore({ database: getDb, flush: flushMetaDb }),
      visitor: request => request.visitorId, requireUser: createRequestUserRequirement(postgres?.auth),
      keyOwner: postgres?.auth.validateApiKey.bind(postgres.auth) ?? validateApiKey,
      user: postgres?.auth.findUserById.bind(postgres.auth) ?? findUserById, guardTimer: guardTimerCallback });
    contributions.set(app.server, contribution);
  }
  return contribution;
}
export async function desktopActionsRoutes(app: FastifyInstance) { return desktopActionContribution(app).register(app); }
export const handleDesktopActionCreation: ReturnType<typeof createDesktopActionRoutes>["handleDesktopActionCreation"] = (request, ...args) => desktopActionContribution(request.server).handleDesktopActionCreation(request, ...args);
