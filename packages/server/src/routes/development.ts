import { createRequestAuthenticationCheck } from "../plugins/auth.js";
import type { FastifyInstance } from "fastify";
import type { registerDevelopmentRoutes } from "@localapp/dsh-app-development/routes";
import type AgentRuntime from "@localapp/dsh-agent-runtime" with { "resolution-mode": "import" };
import { type AsyncSettingsPersistence, createAgentSettingsOptions } from "../lib/agent-settings.js";
import { readPythonEnvironment } from "../lib/python-environment.js";
import { findUserById } from "../lib/meta-sqlite.js";
import { systemAgentEnvironment } from "../lib/system-agent-environment.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export type DevelopmentRouteOptions = Omit<Parameters<typeof registerDevelopmentRoutes>[1], "dataDir" | "user" | "isAuthenticated" | "settings" | "pythonEnvironment" | "createHarness">;
export async function createDevelopmentRoutesHost(app: FastifyInstance, options: Omit<DevelopmentRouteOptions, "projects">, multiuser: Pick<import("@localapp/dsh-agent-settings", { with: { "resolution-mode": "import" } }).default, "createStore">, persistence?: AsyncSettingsPersistence, postgres?: PostgresAuthStore): Promise<Omit<Parameters<typeof registerDevelopmentRoutes>[1], "projects">> {
  const { DeepSeekHarness } = await import("../lib/deepseek-harness.mjs");
  return {
    ...options,
    dataDir: app.config.dataDir,
    user: request => request.userId,
    isAuthenticated: createRequestAuthenticationCheck(postgres),
    accountExists: postgres ? async userId => !!await postgres.findUserById(userId) : userId => !!findUserById(userId),
    settings: multiuser.createStore(...createAgentSettingsOptions(app.config.dataDir, persistence)),
    pythonEnvironment: () => readPythonEnvironment(app.config.dataDir),
    environment: () => systemAgentEnvironment(app.config.dataDir),
    createHarness: config => new DeepSeekHarness({ ...config, publicUrl: app.config.publicUrl }),
  };
}
