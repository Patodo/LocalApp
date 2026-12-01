import type { FastifyInstance } from "fastify";
import type { LlmRoutesHost } from "@localapp/dsh-agent-runtime/llm-routes";
import type AgentSettings from "@localapp/dsh-agent-settings" with { "resolution-mode": "import" };
import { type AsyncSettingsPersistence, createAgentSettingsOptions } from "../lib/agent-settings.js";
export function createLlmRoutesHost(app: FastifyInstance, multiuser: Pick<AgentSettings, "createStore">, persistence?: AsyncSettingsPersistence): LlmRoutesHost {
  return { settings: multiuser.createStore(...createAgentSettingsOptions(app.config.dataDir, persistence)), userId: request => request.userId };
}
