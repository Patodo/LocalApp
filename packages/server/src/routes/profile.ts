import { registerOwnApplicationPages, type OwnApplicationPagesHost } from "@localapp/dsh-app-platform/own-pages-routes";
import type { FastifyInstance } from "fastify";
import {
  getDb,
  updateUserProfile,
  updateUserAvatar,
  listAllUsersBasic,
} from "../lib/meta-sqlite.js";
import { deleteAppObjects } from "../lib/s3-client.js";
import { registerProfileRoutes, type ProfileHost } from "@localapp/dsh-multiuser/profile-routes";
import { createAuthenticationHost } from "./auth.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export function createProfileHost(app: FastifyInstance, postgres?: PostgresAuthStore): ProfileHost {
  return { ...createAuthenticationHost(app, postgres), dataDir: app.config.dataDir,
    updateUserProfile: postgres?.updateUserProfile.bind(postgres) ?? updateUserProfile,
    updateUserAvatar: postgres?.updateUserAvatar.bind(postgres) ?? updateUserAvatar,
    listAllUsersBasic: postgres?.listAllUsersBasic.bind(postgres) ?? listAllUsersBasic,
    file: req => req.file(),
  };
}
export async function profileRoutes(app: FastifyInstance) {
  await registerProfileRoutes(app, createProfileHost(app));
  await profilePageRoutes(app);
}
export function createOwnApplicationPagesHost(
  app: FastifyInstance, analytics?: import("../lib/postgres-analytics.js").PostgresAnalyticsStore, postgres?: PostgresAuthStore,
): OwnApplicationPagesHost {
  return {
    dataDir: app.config.dataDir, visitorId: req => req.visitorId, deleteAppObjects,
    marketAuthors: async () => {
      const users = postgres ? await postgres.listAllUsersBasic() : listAllUsersBasic();
      return new Map(users.map(user => [user.id, user.displayName?.trim() || user.name || user.id]));
    },
    marketVisits: analytics?.marketVisits.bind(analytics) ?? (async (paths, days) => {
      const permitted = new Set(paths);
      const visits = new Map<string, number>();
      const statement = getDb().prepare(`
        SELECT page_path, COUNT(*) AS visits FROM page_views
        WHERE created_at >= datetime('now', ?) GROUP BY page_path
      `);
      try {
        statement.bind([`-${days} days`]);
        while (statement.step()) {
          const { page_path, visits: count } = statement.getAsObject() as { page_path: string; visits: number };
          if (permitted.has(page_path)) visits.set(page_path, count);
        }
      } finally { statement.free(); }
      return visits;
    }),
  };
}
export async function profilePageRoutes(app: FastifyInstance) {
  return registerOwnApplicationPages(app, createOwnApplicationPagesHost(app));
}
