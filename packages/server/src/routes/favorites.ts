import type { FastifyInstance } from "fastify";
import { addFavorite, removeFavorite, isFavorited, getFavoriteCount, listUserFavorites, listRecentVisits } from "../lib/meta-sqlite.js";
import { requireRequestUser, resolveRequestUser } from "../plugins/auth.js";
import type { PostgresAnalyticsStore } from "../lib/postgres-analytics.js";
import type { PostgresFavoritesStore } from "../lib/postgres-favorites.js";

import { registerApplicationFavorites, type ApplicationFavoritesHost } from "@localapp/dsh-app-platform/favorites-routes";
export function createApplicationFavoritesHost(
  analytics?: PostgresAnalyticsStore, favorites?: PostgresFavoritesStore,
): ApplicationFavoritesHost {
  return {
    addFavorite: favorites?.addFavorite.bind(favorites) ?? addFavorite,
    removeFavorite: favorites?.removeFavorite.bind(favorites) ?? removeFavorite,
    isFavorited: favorites?.isFavorited.bind(favorites) ?? isFavorited,
    getFavoriteCount: favorites?.getFavoriteCount.bind(favorites) ?? getFavoriteCount,
    listUserFavorites: favorites?.listUserFavorites.bind(favorites) ?? listUserFavorites,
    listRecentVisits: analytics?.listRecentVisits.bind(analytics) ?? listRecentVisits,
    requireRequestUser, resolveRequestUser };
}
export async function favoritesRoutes(app: FastifyInstance) {
  await registerApplicationFavorites(app, createApplicationFavoritesHost());
}
