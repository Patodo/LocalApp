import type { FastifyInstance } from "fastify";
import { registerApplicationInbox, type ApplicationInboxHost } from "@localapp/dsh-device-services/inbox-routes";
export { parseDeliveryQuery, type ParsedDeliveryQuery } from "@localapp/dsh-device-services/inbox-routes";
import { listInbox, getUnreadCount, markRead, softDelete, markAllRead, getInboxItem } from "../lib/notifications-db.js";
import { listDeliverableNotifications } from "../lib/notification-delivery.js";
import { requireRequestUser, createRequestUserRequirement } from "../plugins/auth.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { PostgresInboxStore } from "../lib/postgres-inbox.js";
import type { PostgresNotificationDeliveryStore } from "../lib/postgres-notification-delivery.js";
export function createApplicationInboxHost(postgres?: {
  inbox: PostgresInboxStore;
  delivery: PostgresNotificationDeliveryStore;
}, auth?: PostgresAuthStore): ApplicationInboxHost {
  if (postgres) return {
    listInbox: postgres.inbox.listInbox.bind(postgres.inbox),
    getUnreadCount: postgres.inbox.getUnreadCount.bind(postgres.inbox),
    markRead: postgres.inbox.markRead.bind(postgres.inbox),
    softDelete: postgres.inbox.softDelete.bind(postgres.inbox),
    markAllRead: postgres.inbox.markAllRead.bind(postgres.inbox),
    getInboxItem: postgres.inbox.getInboxItem.bind(postgres.inbox),
    listDeliverableNotifications: postgres.delivery.listDeliverableNotifications.bind(postgres.delivery),
    requireRequestUser: createRequestUserRequirement(auth),
  };
  return { listInbox, getUnreadCount, markRead, softDelete, markAllRead, getInboxItem,
    listDeliverableNotifications, requireRequestUser };
}
export async function inboxRoutes(app: FastifyInstance) {
  await registerApplicationInbox(app, createApplicationInboxHost());
}
