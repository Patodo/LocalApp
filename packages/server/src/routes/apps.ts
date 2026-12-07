import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ApplicationInstallHost } from "@localapp/dsh-app-platform/install-routes";
import { findUserById } from "../lib/meta-sqlite.js";

export function createApplicationInstallHost(app: FastifyInstance, postgres?: PostgresAuthStore, verify?: ApplicationInstallHost["verifyPostgresMigrations"], verifyActivation?: ApplicationInstallHost["verifyPostgresActivation"]): ApplicationInstallHost {
  return {
    verifyPostgresMigrations: verify,
    verifyPostgresActivation: verifyActivation,
    dataDir: app.config.dataDir,
    userId: request => (request as FastifyRequest).userId,
    user: postgres?.findUserById.bind(postgres) ?? findUserById,
  };
}
