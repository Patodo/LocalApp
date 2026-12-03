import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { DeepSeekHarness } from "../deepseek-harness.mjs";

it("creates native sessions only in the application workspace", async () => {
  const parent = path.resolve(import.meta.dirname, "../../../../../tmp/dsh-native-create");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "session-"));
  const harness = new DeepSeekHarness({ ownerId: "owner", root, llmApiKey: "test-key", llmBaseUrl: "http://model.test/v1", llmModel: "test-model", capabilities: [] });
  try {
    const native = await harness.nativeApi();
    const settings = await native.gateway.invoke({ namespace: "settings", method: "describe", args: {} });
    expect(settings).toMatchObject({ writable: false, hasDocument: false, namespaces: [
      { ns: "localapp-model", value: { provider: "localapp", model: "test-model" } },
      { ns: "ui-settings", value: { enabled: true } },
    ] });
    expect(JSON.stringify(settings)).not.toContain("test-key");
    const created = await native.gateway.invoke({ namespace: "session", method: "create", args: { request: {} } }) as { sessionId: string };
    expect(created.sessionId).toMatch(/^session-/);
    expect(JSON.stringify(await native.gateway.invoke({ namespace: "session", method: "list", args: { _request: {} } }))).toContain(created.sessionId);
    for (const sessionId of ["../escape", "/absolute", "nested/session", "", "a".repeat(129)]) {
      await expect(native.gateway.invoke({ namespace: "session", method: "create", args: { request: { sessionId } } })).rejects.toThrow("Invalid session ID");
    }
    const named = await native.gateway.invoke({ namespace: "session", method: "create", args: { request: { sessionId: "existing-session_1" } } });
    expect(named).toEqual({ sessionId: "existing-session_1" });
    const catalog = await native.gateway.invoke({ namespace: "session", method: "modelCatalog", args: {} });
    expect(JSON.stringify(catalog)).toContain("test-model");
    const selected = await native.gateway.invoke({ namespace: "session", method: "selectModel", args: { request: { sessionId: created.sessionId, provider: "localapp", model: "test-model" } } });
    expect(selected).toMatchObject({ selected: { provider: "localapp", model: "test-model" } });
    await expect(native.gateway.invoke({ namespace: "session", method: "selectModel", args: { request: { sessionId: created.sessionId, provider: "other", model: "test-model" } } })).rejects.toThrow();
    for (let index = 0; index < 8; index++) {
      await native.gateway.invoke({ namespace: "session", method: "create", args: { request: { sessionId: `capacity-${index}` } } });
    }
    await expect(native.gateway.invoke({ namespace: "session", method: "create", args: { request: {} } })).rejects.toThrow("Too many agent sessions");
    expect(await native.gateway.invoke({ namespace: "session", method: "create", args: { request: { sessionId: "existing-session_1" } } })).toEqual({ sessionId: "existing-session_1" });
  } finally { await harness.close(); await fs.rm(root, { recursive: true, force: true }); }
});

it("counts concurrent native creation before agents become available", async () => {
  const parent = path.resolve(import.meta.dirname, "../../../../../tmp/dsh-native-create");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "concurrent-"));
  const harness = new DeepSeekHarness({ ownerId: "owner", root, llmApiKey: "test-key", llmBaseUrl: "http://model.test/v1", llmModel: "test-model", capabilities: [] });
  try {
    const native = await harness.nativeApi();
    const results = await Promise.allSettled(Array.from({ length: 15 }, () => native.gateway.invoke({ namespace: "session", method: "create", args: { request: {} } })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(10);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(5);
  } finally { await harness.close(); await fs.rm(root, { recursive: true, force: true }); }
});

it("reopens saved native history after releasing a closed idle view at capacity", async () => {
  const parent = path.resolve(import.meta.dirname, "../../../../../tmp/dsh-native-create");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "reuse-"));
  const harness = new DeepSeekHarness({ ownerId: "owner", root, llmApiKey: "test-key", llmBaseUrl: "http://model.test/v1", llmModel: "test-model", capabilities: [] });
  const cleanup: Array<() => void | Promise<void>> = [];
  try {
    const { gateway } = await harness.nativeApi();
    const invoke = (method: string, request: object) => gateway.invoke({ namespace: "session", method, args: { request } });
    const list = async () => (await gateway.invoke({ namespace: "session", method: "list", args: { _request: {} } }) as {
      items: Array<{ sessionId: string; agentAvailable: boolean }>;
    }).items;
    const openView = async (sessionId: string) => {
      const controller = new AbortController();
      const stream = await gateway.stream({ namespace: "session", method: "follow", args: { request: { address: { kind: "session", sessionId } } }, signal: controller.signal });
      const iterator = stream[Symbol.asyncIterator]();
      const close = async () => { controller.abort(); await iterator.return?.(); };
      cleanup.push(close);
      const opening = await iterator.next();
      expect(opening.value).toMatchObject({ type: "snapshot" });
      return { opening: opening.value, close };
    };

    for (let index = 0; index < 10; index++) await invoke("create", { sessionId: `retained-${index}` });
    const open = await openView("retained-0");
    const watched = await openView("retained-1");
    cleanup.push(harness.subscribe("retained-1", () => {}));
    await watched.close();
    const closed = await openView("retained-2");
    await invoke("rename", { sessionId: "retained-2", title: "报销凭证历史" });
    await closed.close();

    await expect(invoke("create", { sessionId: "capacity-reused" })).resolves.toEqual({ sessionId: "capacity-reused" });
    const after = await list();
    expect(after.filter(item => item.agentAvailable)).toHaveLength(10);
    expect(after).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: "retained-0", agentAvailable: true }),
      expect.objectContaining({ sessionId: "retained-1", agentAvailable: true }),
      expect.objectContaining({ sessionId: "retained-2", agentAvailable: false }),
    ]));

    await open.close();
    await invoke("create", { sessionId: "retained-2" });
    const reopened = await openView("retained-2");
    expect(JSON.stringify(reopened.opening)).toContain("报销凭证历史");
    expect((await list()).filter(item => item.agentAvailable)).toHaveLength(10);
  } finally {
    for (const close of cleanup.reverse()) await close();
    await harness.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("opens only the current application conversation and resumes it when the runtime changes", async () => {
  const parent = path.resolve(import.meta.dirname, "../../../../../tmp/dsh-native-create");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "application-conversation-"));
  const workspace = path.join(directory, "workspace");
  const config = {
    ownerId: "owner", root: path.join(directory, "current"), applicationSessionId: "current-session", applicationWorkspaceRoot: workspace,
    llmApiKey: "test-key", llmBaseUrl: "http://model.test/v1", llmModel: "test-model", capabilities: [],
  };
  let harness: DeepSeekHarness | undefined;
  try {
    harness = new DeepSeekHarness({ ...config, root: path.join(directory, "previous"), applicationSessionId: "old-session" });
    const previous = await harness.nativeApi();
    await previous.gateway.invoke({ namespace: "session", method: "create", args: { request: {} } });
    await previous.gateway.invoke({ namespace: "session", method: "rename", args: { request: { sessionId: "old-session", title: "旧会话" } } });
    await harness.close();

    harness = new DeepSeekHarness(config);
    const native = await harness.nativeApi();
    const invoke = (method: string, request: object) => native.gateway.invoke({ namespace: "session", method, args: { request } });
    const defaultWorkspace = await native.gateway.invoke({ namespace: "workspace", method: "initializeDefault", args: {} });
    expect(defaultWorkspace).toMatchObject({ workspace: { path: workspace } });
    const created = await Promise.all(Array.from({ length: 12 }, (_, index) => invoke("create", index % 2 ? { sessionId: "current-session" } : {})));
    expect(created).toEqual(Array.from({ length: 12 }, () => ({ sessionId: "current-session" })));
    expect(await harness.listSessions()).toEqual([expect.objectContaining({ id: "current-session" })]);
    expect(await invoke("search", { query: "旧会话" })).toEqual({ items: [], hasMore: false });
    await expect(invoke("create", { sessionId: "old-session" })).rejects.toThrow("已清空");
    await expect(invoke("fork", { sessionId: "current-session" })).rejects.toThrow("不能创建分支");
    await expect(invoke("prompt", { sessionId: "old-session", requestId: "stale", content: [{ type: "text", text: "旧对话请求" }], mode: "queue" })).rejects.toThrow("已清空");
    await expect(invoke("page", { address: { kind: "session", sessionId: "old-session" }, throughSeq: -1 })).rejects.toThrow("已清空");
    const oldFollow = await native.gateway.stream({ namespace: "session", method: "follow", args: { request: { address: { kind: "session", sessionId: "old-session" } } } });
    await expect(oldFollow[Symbol.asyncIterator]().next()).rejects.toThrow("已清空");
    await expect(harness.history("old-session")).rejects.toThrow("已清空");
    await expect(native.resolveAgent("old-session")).rejects.toThrow("已清空");
    expect(() => harness!.subscribe("old-session", () => {})).toThrow("已清空");
    await invoke("rename", { sessionId: "current-session", title: "当前会话" });
    await harness.close();

    harness = new DeepSeekHarness({ ...config, llmModel: "another-model" });
    const resumed = await harness.nativeApi();
    expect(await resumed.gateway.invoke({ namespace: "session", method: "create", args: { request: {} } })).toEqual({ sessionId: "current-session" });
    expect(await harness.listSessions()).toEqual([expect.objectContaining({ id: "current-session", title: "当前会话" })]);
  } finally {
    await harness?.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
