import type { FastifyInstance } from "fastify";
import { registerDeviceNotifications, type DeviceNotificationRoutesHost } from "@localapp/dsh-device-services/device-notifications-routes";
import type { DeviceNotificationSourceStore } from "../lib/device-notification-source-store.js";
import { getUserRole } from "../lib/meta-sqlite.js";
import { requestPublicOrigin } from "../lib/request-origin.js";
import { createRequestUserRequirement } from "../plugins/auth.js";
export { parseDeviceNotificationJson } from "@localapp/dsh-device-services/device-notifications-routes";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export function createDeviceNotificationRoutesHost(app: FastifyInstance, auth?: PostgresAuthStore): DeviceNotificationRoutesHost {
  return { config: app.config, requireUser: createRequestUserRequirement(auth), userRole: auth ? async id => (await auth.findUserById(id))?.role ?? null : getUserRole, publicOrigin: requestPublicOrigin };
}
export async function deviceNotificationsRoutes(app: FastifyInstance, store: DeviceNotificationSourceStore): Promise<void> {
  return registerDeviceNotifications(app, store, createDeviceNotificationRoutesHost(app));
}
