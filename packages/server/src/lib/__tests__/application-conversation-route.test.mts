import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import websocket from "@fastify/websocket";
import { registerAgentRoutes } from "@localapp/dsh-agent-runtime/agent-routes";
import { AgentSettingsStore } from "@localapp/dsh-agent-settings/settings";
import Multiuser from "@localapp/dsh-multiuser";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import { DeepSeekHarness } from "../deepseek-harness.mjs";

it("clears only the confirmed idle application conversation and disconnects its followers", async () => {
  const parent = path.resolve(import.meta.dirname, "../../../../../tmp/application-conversation-route");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "data-"));
  const context = new Context();
  const app = Fastify();
  const values = new Map<string, string>();
  const sockets: WebSocket[] = [];
  const feeds = new AbortController();
  const primary = "owner/receipts";
  const other = "owner/tasks";
  const instances = new Map<string, { harness: DeepSeekHarness; root: string }>();
  const settings = new AgentSettingsStore(root, {
    users: () => [...values.keys()],
    read: id => values.get(id),
    write: (id, value) => { values.set(id, value); },
  }, []);
  for (const user of ["alice", "bob"]) {
    settings.write(user, {
      providers: ["first", "second"].map(id => ({
        id, name: id, model: id, apiKey: id, protocol: "openai-completions", baseUrl: "http://127.0.0.1:1/v1",
      })),
      defaultProviderId: "first", grants: {}, mcpServers: [],
    });
  }
  try {
    await context.plugin(Multiuser);
    await app.register(websocket);
    await registerAgentRoutes(app, {
      dataDir: root, settings, runtimes: context.localappMultiuser,
      userId: req => String(req.headers["x-test-user"] ?? ""),
      isAuthenticated: (_req, id) => values.has(id),
      resolveApp: (id, appId) => {
        if (!appId || !(appId === primary || appId === other && id === "alice")) throw new Error("Application unavailable");
        return { id: appId, capabilities: [] };
      },
      environment: async () => { throw new Error("Not used in this fixture"); },
      clientAssets: async () => { throw new Error("Not used in this fixture"); },
      createHarness: config => {
        const harness = new DeepSeekHarness(config);
        instances.set(config.applicationSessionId!, { harness, root: config.root! });
        return harness;
      },
    });
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const headers = (user: string) => ({ "x-test-user": user });
    const conversation = (appId: string) => base + "/api/agent/conversation?" + new URLSearchParams({ appId });
    const clear = (user: string, appId: string, sessionId?: string) => fetch(conversation(appId), {
      method: "DELETE", headers: { ...headers(user), "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }),
    });
    const metadata = async (user: string, appId: string) => {
      const response = await fetch(conversation(appId), { headers: headers(user) });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return (await response.json()).data as { sessionId: string; hasHistory: boolean };
    };
    const scope = (appId: string, providerId: string) => Buffer.from(JSON.stringify({ appId, providerId })).toString("base64url");
    const rpc = async (user: string, appId: string, providerId: string, method: string, request: object) => {
      const response = await fetch(`${base}/api/agent/native/${scope(appId, providerId)}/api/session/${method}`, {
        method: "POST", headers: { ...headers(user), "Content-Type": "application/json" },
        body: JSON.stringify({ type: "client-request", rpcId: method, method: `session/${method}`, payload: { args: { request } } }),
      });
      expect(response.status).toBe(200);
      return (await response.json()).result;
    };
    const connect = async (user: string, appId: string, providerId: string) => {
      const socket = new WebSocket(`${base.replace("http:", "ws:")}/api/agent/native/${scope(appId, providerId)}/api/remote.mux`, { headers: headers(user) });
      sockets.push(socket);
      await once(socket, "open");
      return socket;
    };
    const events = (user: string, appId: string, sessionId: string, providerId = "first") => {
      const query = new URLSearchParams({ appId, sessionId, providerId });
      return fetch(`${base}/api/agent/events?${query}`, { headers: headers(user), signal: feeds.signal });
    };

    expect((await fetch(conversation(primary))).status).toBe(401);
    expect((await clear("alice", primary)).status).toBe(400);
    expect((await fetch(conversation(other), { headers: headers("bob") })).ok).toBe(false);

    const original = await metadata("alice", primary);
    const bob = await metadata("bob", primary);
    const tasks = await metadata("alice", other);
    expect(new Set([original.sessionId, bob.sessionId, tasks.sessionId]).size).toBe(3);
    expect(original.hasHistory).toBe(false);
    expect((await clear("", primary, original.sessionId)).status).toBe(401);
    expect((await clear("bob", primary, original.sessionId)).status).toBe(409);

    expect((await rpc("alice", primary, "first", "create", {})).value).toEqual({ sessionId: original.sessionId });
    await rpc("alice", primary, "first", "rename", { sessionId: original.sessionId, title: "Old receipts conversation" });
    expect((await rpc("alice", primary, "second", "create", {})).value).toEqual({ sessionId: original.sessionId });
    expect(await metadata("alice", primary)).toEqual({ sessionId: original.sessionId, hasHistory: true });

    const aliceSocket = await connect("alice", primary, "second");
    const snapshot = once(aliceSocket, "message");
    aliceSocket.send(JSON.stringify({
      type: "open", streamId: "receipt", endpoint: "session/follow",
      payload: { args: { request: { address: { kind: "session", sessionId: original.sessionId } } } },
    }));
    expect((await snapshot)[0].toString()).toContain("Old receipts conversation");
    const bobSocket = await connect("bob", primary, "first");
    const tasksSocket = await connect("alice", other, "first");
    const feed = await events("alice", primary, original.sessionId, "second");
    expect(feed.status).toBe(200);
    const current = instances.get(original.sessionId)!;
    const running = vi.spyOn(current.harness, "isRunning").mockReturnValue(true);
    try {
      const busy = await clear("alice", primary, original.sessionId);
      expect(busy.status).toBe(409);
      expect((await busy.json()).error).toContain("正在运行");
      expect((await metadata("alice", primary)).sessionId).toBe(original.sessionId);
      expect(aliceSocket.readyState).toBe(WebSocket.OPEN);
    } finally { running.mockRestore(); }

    const socketClosed = once(aliceSocket, "close");
    const feedClosed = feed.text();
    const attempts = await Promise.all([clear("alice", primary, original.sessionId), clear("alice", primary, original.sessionId)]);
    expect(attempts.map(response => response.status).sort()).toEqual([200, 409]);
    const fresh = (await attempts.find(response => response.ok)!.json()).data;
    expect(fresh).toMatchObject({ hasHistory: false });
    expect(fresh.sessionId).not.toBe(original.sessionId);
    await socketClosed;
    expect(await feedClosed).toContain('"type":"connection_closed"');
    expect(bobSocket.readyState).toBe(WebSocket.OPEN);
    expect(tasksSocket.readyState).toBe(WebSocket.OPEN);
    await expect(fs.access(current.root)).rejects.toHaveProperty("code", "ENOENT");

    expect((await events("alice", primary, original.sessionId)).status).toBe(409);
    const history = base + `/api/agent/sessions/${original.sessionId}?` + new URLSearchParams({ appId: primary });
    expect((await fetch(history, { headers: headers("alice") })).status).toBe(404);
    expect((await rpc("alice", primary, "first", "create", { sessionId: original.sessionId })).value).toBeUndefined();
    expect(await metadata("alice", primary)).toEqual(fresh);
    expect(await metadata("bob", primary)).toEqual(bob);
    expect(await metadata("alice", other)).toEqual(tasks);
  } finally {
    feeds.abort();
    for (const socket of sockets) socket.terminate();
    await app.close();
    await context.fiber.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 20_000);
