import type { FastifyInstance } from "fastify";
import { registerApplicationSubscriptions, type SubscriptionRoutesHost } from "@localapp/dsh-device-services/subscription-routes";
import { upsertSubscription, deleteSubscription, listSubscriptionsByUser, getSubscriptionStatus } from "../lib/subscriptions-db.js";
export function createSubscriptionRoutesHost(postgres?: SubscriptionRoutesHost["store"]): SubscriptionRoutesHost {
  return { userId: req => req.visitorId || req.userId || null,
    store: postgres ?? { upsertSubscription, deleteSubscription, listSubscriptionsByUser, getSubscriptionStatus } };
}
export async function subscribeRoutes(app: FastifyInstance) {
  await registerApplicationSubscriptions(app, createSubscriptionRoutesHost());
}
