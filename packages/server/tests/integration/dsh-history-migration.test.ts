import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { buildServer } from "../../src/server.js";
import { SetupTokenStore } from "../../src/lib/setup-token-store.js";
import { findUserByName, closeMetaDb } from "../../src/lib/meta-sqlite.js";
import { AgentSettingsStore } from "../../src/lib/agent-settings.js";
import { DeepSeekHarness } from "../../src/lib/deepseek-harness.mjs";
import { createTestPage } from "./helpers.js";

it("resumes the latest application conversation across models and Server restarts", async () => {
  const parent = path.resolve(__dirname, "../../../../tmp/history-migration-server");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "data-"));
  const requests: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response('data: {"choices":[{"delta":{"content":"migration reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "Content-Type": "text/event-stream" } });
  }));
  const tokens = new SetupTokenStore();
  const options = { setupTokens: tokens, pluginCombination: "full" as const, env: { DATA_DIR: root, BOOTSTRAP_API_KEY: "migration-key", JWT_SECRET: "test-migration-secret" } };
  let app = await buildServer(options);
  try {
    expect((await app.inject({ method: "POST", url: "/api/setup/initialize", payload: { token: tokens.issue().token, username: "migration-owner", password: "test-migration-owner-password" } })).statusCode).toBe(201);
    const owner = findUserByName("migration-owner")!;
    const appId = "migration-owner/history-app";
    await createTestPage(app, "migration-owner", "history-app");
    const version = path.join(root, appId, "versions", "v1");
    await fs.mkdir(path.join(version, "assets"), { recursive: true });
    await fs.writeFile(path.join(version, "index.html"), '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/main.js"></script></body></html>');
    await fs.writeFile(path.join(version, "assets", "main.js"), 'document.getElementById("root").innerHTML="<h1>Legacy application ready</h1>";globalThis.__localapp_platform_tool_registry__.registerTools([],{},"Migration browser application");');
    await fs.writeFile(path.join(root, appId, "manifest.json"), JSON.stringify({ name: "history-app", agent: { capabilities: ["schedule"] }, shell: { agentConversation: true } }));
    const scopeHash = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
    const savedLogs = async (directory: string) => {
      const entries = await fs.readdir(directory, { recursive: true, withFileTypes: true });
      const files = entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort();
      return Promise.all(files.map(async filename => {
        const sha256 = createHash("sha256").update(await fs.readFile(filename)).digest("hex");
        return { filename, sha256 };
      }));
    };
    const legacyLogs: Array<{ directory: string; snapshot: Awaited<ReturnType<typeof savedLogs>> }> = [];
    for (const provider of ["first", "second"]) {
      const oldRoot = path.join(root, "agent", scopeHash([owner.id, appId, provider]));
      const harness = new DeepSeekHarness({ ownerId: owner.id, root: oldRoot, capabilities: [], autoSessionTitles: false, llmApiKey: "old-key", llmBaseUrl: "http://model.test/v1", llmModel: provider });
      try { await harness.run(owner.id, { sessionId: "same-id", prompt: "old " + provider, systemPrompt: "", tools: [] }, () => {}, new AbortController().signal); }
      finally { await harness.close(); }
      const directory = path.join(oldRoot, "sessions");
      legacyLogs.push({ directory, snapshot: await savedLogs(directory) });
      if (provider === "second") {
        await fs.mkdir(path.join(oldRoot, "storage"), { recursive: true });
        await fs.writeFile(path.join(oldRoot, "storage", "schedule.json"), JSON.stringify({ unit: { name: "schedule", version: 1 }, global: null, tables: { tasks: { "old-reminder": { sessionId: "same-id", status: "active", record: { id: "old-reminder", kind: "at", title: "Migrated reminder", prompt: "execute migrated reminder", scheduledAt: new Date(Date.now() - 1000).toISOString() } } } } }));
      }
    }
    new AgentSettingsStore(root).write(owner.id, { providers: ["first", "second"].map(id => ({ id, name: id, protocol: "openai-completions" as const, baseUrl: "http://model.test/v1", model: "new-" + id, apiKey: "new-key" })), defaultProviderId: "first", grants: { [appId]: ["schedule"] }, mcpServers: [] });
    const native = async (method: string, args: unknown, providerId = "first") => {
      const scope = Buffer.from(JSON.stringify({ appId, providerId })).toString("base64url");
      const response = await app.inject({ method: "POST", url: `/api/agent/native/${scope}/api/session/${method}`, headers: { "X-API-Key": "migration-key" }, payload: { type: "client-request", rpcId: "migration-" + method, method: "session/" + method, payload: { args } } });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().result.ok, response.body).toBe(true);
      return response.json().result.value;
    };
    const conversation = async () => {
      const response = await app.inject({ url: `/api/agent/conversation?${new URLSearchParams({ appId })}`, headers: { "X-API-Key": "migration-key" } });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().data;
    };
    const { sessionId } = await conversation();
    expect(await conversation()).toEqual({ sessionId: "same-id", hasHistory: true });
    const list = await native("list", { _request: {} });
    expect(list.items.map((item: { sessionId: string }) => item.sessionId)).toEqual([sessionId]);
    const conversationRoot = path.join(root, "agent", "application-conversations", scopeHash([owner.id, appId]));
    const { generation } = JSON.parse(await fs.readFile(path.join(conversationRoot, "state.json"), "utf8"));
    const migratedRoot = path.join(conversationRoot, "generations", generation);
    const nativePage = async (providerId: string) => {
      const projections = await native("projections", { request: { sessionId } }, providerId);
      return JSON.stringify(await native("page", { request: { address: { kind: "session", sessionId }, throughSeq: projections.asOfSeq } }, providerId));
    };
    try { await expect.poll(() => requests.some(request => JSON.stringify(request.messages).includes("execute migrated reminder")), { timeout: 5000 }).toBe(true); }
    catch (error) { throw new Error(await fs.readFile(path.join(migratedRoot, "storage", "schedule.json"), "utf8"), { cause: error }); }
    expect(requests.filter(request => JSON.stringify(request.messages).includes("execute migrated reminder")).every(request => request.model === "new-first")).toBe(true);
    await expect.poll(async () => JSON.parse(await fs.readFile(path.join(migratedRoot, "storage", "schedule.json"), "utf8")).tables.tasks["old-reminder"].status).toBe("inactive");
    const deliveredTask = JSON.parse(await fs.readFile(path.join(migratedRoot, "storage", "schedule.json"), "utf8")).tables.tasks["old-reminder"];
    expect(deliveredTask.lastDelivery.messageId).toBeTruthy();
    expect(deliveredTask.deliveryHistory.records).toHaveLength(1);
    await app.close(); closeMetaDb(); app = await buildServer(options);
    expect(await conversation()).toEqual({ sessionId, hasHistory: true });
    expect(JSON.parse(await fs.readFile(path.join(migratedRoot, "storage", "schedule.json"), "utf8")).tables.tasks["old-reminder"]).toEqual(deliveredTask);
    const selectedPage = await nativePage("second");
    expect(selectedPage).toContain("old second");
    expect(selectedPage).not.toContain("old first");
    requests.length = 0;
    const run = await app.inject({ method: "POST", url: "/api/agent/run", headers: { "X-API-Key": "migration-key" }, payload: { appId, providerId: "second", sessionId, prompt: "continue migrated conversation", systemPrompt: "", tools: [] } });
    expect(run.statusCode, run.body).toBe(200);
    expect(run.body).toContain('"type":"done"');
    expect(requests.some(request => JSON.stringify(request.messages).includes("old second"))).toBe(true);
    expect(requests.every(request => request.model === "new-second")).toBe(true);
    await app.close(); closeMetaDb(); app = await buildServer(options);
    expect(await conversation()).toEqual({ sessionId, hasHistory: true });
    expect(await nativePage("first")).toContain("continue migrated conversation");
    for (const { directory, snapshot } of legacyLogs) expect(await savedLogs(directory)).toEqual(snapshot);
    if (process.env.LOCALAPP_NATIVE_BROWSER_VERIFY === "1") {
      await app.listen({ port: 0, host: "127.0.0.1" });
      const address = app.server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const { chromium } = await import("@playwright/test");
      const browser = await chromium.launch({ channel: "chrome", headless: true });
      const page = await browser.newPage();
      const errors: string[] = [];
      const transport: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error") transport.push(message.text()); });
      page.on("response", response => { if (response.status() >= 400) transport.push(`${response.status()} ${response.url()}`); });
      page.on("websocket", socket => {
        socket.on("framesent", frame => { if (String(frame.payload).includes("prompt")) transport.push("sent " + frame.payload); });
        socket.on("framereceived", frame => { if (String(frame.payload).includes('"ok":false')) transport.push("received " + frame.payload); });
      });
      page.setDefaultTimeout(5000);
      await page.addInitScript(() => { (window as any).migrationMessages = []; window.addEventListener("message", event => { if (event.data?.type?.startsWith("localapp:native-prepar")) (window as any).migrationMessages.push(event.data); }); });
      try {
        expect((await page.request.post(baseUrl + "/api/auth/login", { data: { username: "migration-owner", password: "test-migration-owner-password" } })).status()).toBe(200);
        await page.goto(baseUrl + "/" + appId + "/");
        await page.getByText("Legacy application ready", { exact: true }).waitFor();
        const input = page.getByRole("textbox", { name: "应用对话消息", exact: true });
        if (!await input.isVisible()) await page.getByRole("button", { name: "AI 助手", exact: true }).click();
        const expand = page.getByRole("button", { name: "展开应用对话", exact: true });
        if (await expand.isVisible()) await expand.click();
        const frame = page.frameLocator('iframe[title="原生应用用户对话"]');
        await frame.getByText("old second", { exact: true }).first().waitFor();
        await frame.getByText("continue migrated conversation", { exact: true }).first().waitFor();
        expect(await frame.getByText("old first", { exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "切换历史对话", exact: true }).count()).toBe(0);
        await frame.getByText("轨迹", { exact: true }).click();
        await frame.getByText("continue migrated conversation", { exact: true }).first().waitFor();
        await frame.getByText("对话", { exact: true }).click();
        const repliesBefore = await frame.getByText("migration reply", { exact: true }).count();
        await input.fill("browser continues migrated conversation");
        await page.getByRole("button", { name: "发送对话消息", exact: true }).click();
        await expect.poll(() => requests.some(request => request.model === "new-first" && JSON.stringify(request.messages).includes("browser continues migrated conversation") && JSON.stringify(request.messages).includes("old second") && !JSON.stringify(request.messages).includes("old first")), { timeout: 5000 }).toBe(true);
        await expect.poll(() => frame.getByText("migration reply", { exact: true }).count(), { timeout: 5000 }).toBe(repliesBefore + 1);
        expect(errors).toEqual([]);
        const artifacts = path.join(parent, "browser-evidence");
        await fs.mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: path.join(artifacts, "migrated-formal-application.png"), fullPage: true });
      } finally {
        const artifacts = path.join(parent, "browser-evidence");
        await fs.mkdir(artifacts, { recursive: true });
        await page.screenshot({ path: path.join(artifacts, "migrated-formal-debug.png"), fullPage: true });
        await fs.writeFile(path.join(artifacts, "migrated-formal-debug.json"), JSON.stringify({ errors, transport, url: page.url(), text: await page.locator("body").innerText(), frames: await Promise.all(page.frames().map(async frame => ({ url: frame.url(), text: await frame.locator("body").innerText().catch(() => ""), messages: await frame.evaluate(() => (window as any).migrationMessages) }))), requests: requests.map(request => ({ model: request.model, messages: request.messages })) }, null, 2));
        await browser.close();
      }
    }
  } finally { await app.close(); closeMetaDb(); vi.unstubAllGlobals(); await fs.rm(root, { recursive: true, force: true }); }
}, 40000);
