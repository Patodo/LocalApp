import type { FastifyInstance } from "fastify";
import { registerWebSocket, type WebSocketRoutesHost } from "@localapp/dsh-app-platform/ws-routes";
import { validateApiKey } from "../lib/meta-sqlite.js";
import { getUnreadInboxItems } from "../lib/notifications-db.js";
import { getNotificationDeliveryHighWater } from "../lib/notification-delivery.js";
import { wsManager } from "../lib/ws-manager.js";
export { MAX_WS_INSTALLATION_ID_LENGTH, parseWsConnectionMetadata, buildWsReadyMessage, shouldSendLegacyMissed } from "@localapp/dsh-app-platform/ws-routes";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { PostgresInboxStore } from "../lib/postgres-inbox.js";
import type { PostgresNotificationDeliveryStore } from "../lib/postgres-notification-delivery.js";
export function createWebSocketHost(auth?: PostgresAuthStore, notifications?: {
  inbox: PostgresInboxStore;
  delivery: PostgresNotificationDeliveryStore;
}): WebSocketRoutesHost {
  if (auth && notifications) return {
    connections: wsManager,
    keyOwner: auth.validateApiKey.bind(auth),
    unread: async (id, limit) => (await notifications.inbox.listInbox(id, { limit, unreadOnly: true })).items,
    highWater: notifications.delivery.getNotificationDeliveryHighWater.bind(notifications.delivery),
  };
  return { connections: wsManager, keyOwner: validateApiKey, unread: getUnreadInboxItems, highWater: getNotificationDeliveryHighWater };
}
export async function wsRoutes(app: FastifyInstance) { return registerWebSocket(app, createWebSocketHost()); }
