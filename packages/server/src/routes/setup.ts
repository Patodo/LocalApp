import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { registerSetupRoutes, type SetupHost } from "@localapp/dsh-multiuser/setup-routes";
import { accountServices } from "../lib/meta-sqlite.js";
import type { SetupTokenStore } from "../lib/setup-token-store.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export function createSetupHost(app: FastifyInstance, tokens: SetupTokenStore, postgres?: PostgresAuthStore): SetupHost {
  return { accounts: postgres ?? {
      countUsers: () => accountServices.accounts.listUsers(1, 1).total,
      createInitialAdmin: accountServices.accounts.createInitialAdmin.bind(accountServices.accounts),
    }, tokens, bootstrapApiKey: app.config.bootstrapApiKey,
    hashPassword: (password, rounds) => bcrypt.hash(password, rounds) };
}
export async function setupRoutes(app: FastifyInstance, tokens: SetupTokenStore): Promise<void> {
  await registerSetupRoutes(app, createSetupHost(app, tokens));
}
