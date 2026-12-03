import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import Fastify from "fastify";
import { Context } from "@deepseek-ai/cordis";
import Multiuser from "@localapp/dsh-multiuser";
import { AgentSettingsStore } from "@localapp/dsh-agent-settings/settings";
import { registerAgentRoutes } from "@localapp/dsh-agent-runtime/agent-routes";
import { expect, it } from "vitest";
import { resolveApplicationConversation } from "../../../../dsh-agent-runtime/dist/application-conversation.mjs";

it.each(["platform", "owner/application"])("restores the scheduled %s workspace using the default provider", async appId => {
  const parent = path.resolve(import.meta.dirname, "../../../../../tmp/schedule-restoration");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "data-"));
  const hash = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
  const values = new Map<string, string>();
  const settings = new AgentSettingsStore(root, { users: () => [...values.keys()], read: id => values.get(id), write: (id, value) => { values.set(id, value); } }, []);
  settings.write("alice", { providers: ["first", "default", "third"].map(id => ({ id, name: id, protocol: "openai-completions", baseUrl: "http://localhost:1/v1", model: id, apiKey: id })), defaultProviderId: "default", grants: { [appId]: ["schedule"], "owner/unopened": ["schedule"] }, mcpServers: [] });
  const initialized: any[] = [];
  const context = new Context();
  const app = Fastify();
  try {
    let expectedRoot: string;
    let sessionId: string | undefined;
    if (appId === "platform") {
      const oldDirectory = hash(["alice", appId, "deleted"]);
      const associations = path.join(root, "agent", "associations");
      await fs.mkdir(associations, { recursive: true });
      await fs.writeFile(path.join(associations, hash(["alice", appId]) + ".json"), JSON.stringify({ version: 1, directory: oldDirectory }));
      expectedRoot = path.join(root, "agent", oldDirectory);
    } else {
      // The app conversation was reserved before its first model was configured.
      const reserved = await resolveApplicationConversation(root, "alice", appId, []);
      expectedRoot = reserved.root;
      sessionId = reserved.sessionId;
    }
    await context.plugin(Multiuser);
    await registerAgentRoutes(app, {
      dataDir: root, settings, runtimes: context.localappMultiuser,
      userId: () => "alice", isAuthenticated: () => true, resolveApp: (_id, requested) => ({ id: requested ?? "platform", capabilities: ["schedule"] }),
      environment: async () => ({ checks: [] }) as any,
      clientAssets: async () => { throw new Error("Not used during restoration"); },
      createHarness: config => ({ initialize: async () => { initialized.push(config); }, close: async () => {}, isRunning: () => false }) as any,
    });
    expect(initialized).toHaveLength(1);
    expect(initialized[0].llmModel).toBe("default");
    expect(initialized[0].llmApiKey).toBe("default");
    expect(initialized[0].root).toBe(expectedRoot);
    expect(initialized[0].applicationSessionId).toBe(sessionId);
    expect(initialized[0].capabilities).toEqual(["schedule"]);
    expect(context.localappMultiuser.forUser("alice")).toHaveLength(1);
  } finally { await app.close(); await context.fiber.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});
