import { createUserApplicationManagement } from "@localapp/dsh-app-platform/user-applications";
import { registerAdministratorApplications, type AdministratorApplicationsHost } from "@localapp/dsh-app-platform/admin-applications-routes";
import { registerAdministratorAccounts, type AdministratorAccountsHost } from "@localapp/dsh-multiuser/admin-accounts-routes";
import { accountServices } from "../lib/meta-sqlite.js";
import { FastifyInstance } from "fastify";
import { adminAuth } from "../plugins/auth.js";
import bcrypt from "bcryptjs";
import { listUsers, getDb, BOOTSTRAP_USER_ID, isProtectedUserId } from "../lib/meta-sqlite.js";
import { generateTemporaryPassword } from "../lib/credentials.js";
import { deleteAppObjects } from "../lib/s3-client.js";
import type { PostgresAnalyticsStore } from "../lib/postgres-analytics.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { PostgresApplications } from "../lib/postgres-apps.js";
import type { PostgresGroupsStore } from "../lib/postgres-groups.js";

export function createAdministratorAccountsHost(
  dataDir: string, postgres?: PostgresAuthStore, postgresApps?: PostgresApplications, postgresGroups?: PostgresGroupsStore,
): AdministratorAccountsHost {
  return {
    ...accountServices, bootstrapUserId: BOOTSTRAP_USER_ID, userId: req => req.userId,
    isProtectedUserId, generateTemporaryPassword, hashPassword: (password, rounds) => bcrypt.hash(password, rounds),
    countAdministrators: accountServices.accounts.countAdministrators.bind(accountServices.accounts),
    listUsers: postgres?.listUsers.bind(postgres),
    postgresAccounts: postgres,
    postgresGroups,
    ownsPostgresApplications: postgresApps?.ownsApplications.bind(postgresApps),
    ...createUserApplicationManagement({ dataDir, deleteAppObjects }),

  };
}

export async function adminRoutes(app: FastifyInstance) {
  adminAuth(app);
  await registerAdministratorAccounts(app, createAdministratorAccountsHost(app.config.dataDir));
  await adminApplicationRoutes(app);
}

export function createAdministratorApplicationsHost(
  dataDir: string, analytics?: PostgresAnalyticsStore, postgres?: PostgresAuthStore,
): AdministratorApplicationsHost {
  return {
    dataDir, database: getDb, deleteAppObjects, analytics,
    totalUsers: postgres?.countUsers.bind(postgres) ?? (() => listUsers(1, 1).total),
  };
}

export async function adminApplicationRoutes(app: FastifyInstance) {
  await registerAdministratorApplications(app, createAdministratorApplicationsHost(app.config.dataDir));
}
