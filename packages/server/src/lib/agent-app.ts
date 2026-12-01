import { notificationServices } from "./notification-state.js";
import { createPostgresRequestLogger, requestLogger } from "./request-logger.js";
import { findUserByName, findUserById, analytics } from "./meta-sqlite.js";
import { getPageDir, readPageMeta } from "../plugins/storage.js";
import { readManifestState } from "./app-manifest.js";
import { checkPageAccess } from "./access-control.js";
import type { ApplicationStore } from "@localapp/dsh-app-platform" with { "resolution-mode": "import" };
import type { PostgresAnalyticsStore } from "./postgres-analytics.js";
import type { PostgresAuthStore } from "./postgres-auth.js";
import type { PostgresGroupsStore } from "./postgres-groups.js";
import { checkPageAccessAsync, withGroupMembershipResolver } from "@localapp/app-foundation/access-control";

export function applicationStore(dataDir: string, postgres?: {
  analytics: PostgresAnalyticsStore; auth: PostgresAuthStore; groups: PostgresGroupsStore;
}): ApplicationStore {
  return {
    requestLogger: postgres ? createPostgresRequestLogger(postgres.analytics) : requestLogger,
    analytics: postgres?.analytics ?? analytics,
    notificationServices,
    owner: identity => findUserByName(identity) ?? findUserById(identity) ?? undefined,
    ownerAsync: postgres ? async identity =>
      await postgres.auth.findUserByName(identity) ?? await postgres.auth.findUserById(identity) ?? undefined : undefined,
    application: (ownerId, name) => {
      const meta = readPageMeta(dataDir, ownerId, name);
      if (!meta) return;
      return {
        ownerId: meta.userId, access: meta.pageAccess, offline: meta.lifecycle?.status === "offline",
        get capabilities() {
          const manifest = readManifestState(getPageDir(dataDir, ownerId, name), meta).effectiveManifest;
          return (manifest.agent as { capabilities?: unknown } | undefined)?.capabilities;
        },
      };
    },
    canAccess: (access, userId, ownerId) => checkPageAccess(access as Parameters<typeof checkPageAccess>[0], userId, ownerId),
    canAccessAsync: postgres ? (access, userId, ownerId) => withGroupMembershipResolver(
      postgres.groups.isUserInAnyGroup.bind(postgres.groups),
      () => checkPageAccessAsync(access as Parameters<typeof checkPageAccess>[0], userId, ownerId),
    ) : undefined,
  };
}
