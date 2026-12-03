import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { DeepSeekHarness } from "../deepseek-harness.mjs";
import {
  applicationConversationExists, clearApplicationConversation, loadApplicationConversation, resolveApplicationConversation,
  StaleApplicationConversationError,
} from "../../../../dsh-agent-runtime/dist/application-conversation.mjs";

const testRoot = path.resolve(import.meta.dirname, "../../../../../tmp/application-conversation");
const owner = "test-user";
const app = "owner/test-app";

async function fixture() {
  await fs.mkdir(testRoot, { recursive: true });
  return fs.mkdtemp(path.join(testRoot, "scope-"));
}
function legacyRoot(data: string, userId: string, appId: string, providerId: string) {
  const hash = createHash("sha256").update(JSON.stringify([userId, appId, providerId])).digest("hex");
  return path.join(data, "agent", hash);
}
async function write(filename: string, contents: string) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, contents);
}
function harness(root: string, workspaceRoot?: string) {
  return new DeepSeekHarness({
    root, workspaceRoot, ownerId: owner, llmModel: "mock-model", llmBaseUrl: "http://model.test/v1",
    llmApiKey: "mock-key", autoSessionTitles: false, capabilities: [],
  });
}
async function saveTurn(root: string, sessionId: string, prompt: string) {
  const agent = harness(root);
  try {
    await agent.run(owner, { sessionId, prompt, systemPrompt: "", tools: [] }, () => {}, new AbortController().signal);
  } finally { await agent.close(); }
}

it("reserves one provider-independent session without a model and scopes it to the user and app", async () => {
  const data = await fixture();
  try {
    expect(await applicationConversationExists(data, owner, app)).toBe(false);
    const [one, again] = await Promise.all([
      loadApplicationConversation(data, owner, app, []),
      loadApplicationConversation(data, owner, app, ["second"]),
    ]);
    expect(one).toEqual(again);
    expect(one.hasHistory).toBe(false);
    expect(await applicationConversationExists(data, owner, app)).toBe(true);
    expect(await resolveApplicationConversation(data, owner, app, ["first"])).toEqual({
      root: one.root, sessionId: one.sessionId, workspaceRoot: one.workspaceRoot,
    });
    expect(await loadApplicationConversation(data, owner, app, ["first", "second"])).toEqual(one);
    expect((await loadApplicationConversation(data, "different-user", app, [])).sessionId).not.toBe(one.sessionId);
    expect((await loadApplicationConversation(data, owner, "owner/other-app", [])).workspaceRoot).not.toBe(one.workspaceRoot);
    const agent = harness(one.root, one.workspaceRoot);
    try {
      const native = await agent.nativeApi();
      await native.gateway.invoke({ namespace: "session", method: "create", args: { request: { sessionId: one.sessionId } } });
    } finally { await agent.close(); }
    expect(await loadApplicationConversation(data, owner, app, ["first"])).toEqual({ ...one, hasHistory: true });
  } finally { await fs.rm(data, { recursive: true, force: true }); }
});

it("copies the latest real legacy conversation and attachments, then erases chat history only on explicit clear", async () => {
  const data = await fixture();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(
    'data: {"choices":[{"delta":{"content":"fixture reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  )));
  try {
    const old = legacyRoot(data, owner, app, "first");
    const recent = legacyRoot(data, owner, app, "second");
    const otherUser = legacyRoot(data, "other-user", app, "second");
    const otherApp = legacyRoot(data, owner, "owner/other-app", "second");
    await saveTurn(old, "older-chat", "Older preserved text");
    await saveTurn(recent, "latest-chat", "Latest imported text");
    const blank = harness(recent);
    try {
      const native = await blank.nativeApi();
      await native.gateway.invoke({ namespace: "session", method: "create", args: { request: { sessionId: "newer-but-empty" } } });
    } finally { await blank.close(); }
    const receipt = path.join("attachments", "default", "objects", "sample");
    await write(path.join(recent, receipt), "attachment bytes");
    await write(path.join(recent, "cache", "attachments", "request-images", "variant"), "conversation image cache");
    const schedule = (id: string, sessionId: string) => ({ sessionId, status: "inactive", record: {
      id, kind: "at", title: id, prompt: "reminder", scheduledAt: "2030-01-01T00:00:00.000Z",
    } });
    const schedulePath = path.join("storage", "schedule.json");
    await write(path.join(recent, schedulePath), JSON.stringify({ unit: { name: "schedule", version: 1 }, global: null,
      tables: { tasks: { selected: schedule("selected", "latest-chat"), unrelated: schedule("unrelated", "newer-but-empty") } } }));
    await write(path.join(old, "workspace", "keep.txt"), "application files");
    await write(path.join(recent, "workspace", ".localapp-attachments", "old.txt"), "chat workspace attachment");
    await write(path.join(otherUser, "sessions", "untouched"), "other user's data");
    await write(path.join(otherApp, "attachments", "untouched"), "other application's data");
    await write(path.join(data, "agent-settings.json"), "model preferences");

    const active = await loadApplicationConversation(data, owner, app, ["first", "second"]);
    expect(active).toMatchObject({ sessionId: "latest-chat", hasHistory: true });
    expect(await loadApplicationConversation(data, owner, app, ["first"])).toEqual(active);
    expect(await fs.readFile(path.join(active.root, receipt), "utf8")).toBe("attachment bytes");
    expect(await fs.readFile(path.join(recent, receipt), "utf8")).toBe("attachment bytes");
    const importedSchedule = JSON.parse(await fs.readFile(path.join(active.root, schedulePath), "utf8"));
    expect(importedSchedule.tables.tasks).toEqual({ selected: schedule("selected", "latest-chat") });
    expect(JSON.parse(await fs.readFile(path.join(recent, schedulePath), "utf8")).tables.tasks).toHaveProperty("unrelated");
    const reopened = harness(active.root, active.workspaceRoot);
    try {
      await reopened.run(owner, { sessionId: active.sessionId, prompt: "Append new text", systemPrompt: "", tools: [] }, () => {}, new AbortController().signal);
      const native = await reopened.nativeApi();
      const projection = await native.gateway.invoke({ namespace: "session", method: "projections", args: { request: { sessionId: active.sessionId } } }) as { asOfSeq: number };
      const page = await native.gateway.invoke({ namespace: "session", method: "page", args: { request: { address: { kind: "session", sessionId: active.sessionId }, throughSeq: projection.asOfSeq } } });
      expect(JSON.stringify(page)).toContain("Latest imported text");
      expect(JSON.stringify(page)).toContain("Append new text");
      expect(JSON.stringify(page)).not.toContain("Older preserved text");
    } finally { await reopened.close(); }

    const [clear, stale] = await Promise.allSettled([
      clearApplicationConversation(data, owner, app, ["first"], active.sessionId),
      clearApplicationConversation(data, owner, app, ["first"], active.sessionId),
    ]);
    expect(clear.status).toBe("fulfilled");
    if (clear.status !== "fulfilled") throw clear.reason;
    expect(stale).toEqual({ status: "rejected", reason: expect.any(StaleApplicationConversationError) });
    expect(clear.value).toMatchObject({ workspaceRoot: active.workspaceRoot, hasHistory: false });
    expect(clear.value.root).not.toBe(active.root);
    expect(clear.value.sessionId).not.toBe(active.sessionId);
    expect(await loadApplicationConversation(data, owner, app, ["second"])).toEqual(clear.value);
    for (const filename of [active.root, path.join(old, "sessions"), path.join(recent, receipt),
      path.join(recent, "workspace", ".localapp-attachments"), path.join(recent, "session-search.sqlite"),
      path.join(recent, "cache", "attachments"), path.join(recent, schedulePath)]) {
      await expect(fs.lstat(filename)).rejects.toMatchObject({ code: "ENOENT" });
    }
    expect(await fs.readFile(path.join(old, "workspace", "keep.txt"), "utf8")).toBe("application files");
    expect(await fs.readFile(path.join(otherUser, "sessions", "untouched"), "utf8")).toBe("other user's data");
    expect(await fs.readFile(path.join(otherApp, "attachments", "untouched"), "utf8")).toBe("other application's data");
    expect(await fs.readFile(path.join(data, "agent-settings.json"), "utf8")).toBe("model preferences");
  } finally {
    vi.unstubAllGlobals();
    await fs.rm(data, { recursive: true, force: true });
  }
}, 30_000);

it("resumes a staged clear and does not follow linked artifacts outside the conversation", async () => {
  const data = await fixture();
  try {
    const active = await loadApplicationConversation(data, owner, app, ["first"]);
    const scopeState = path.resolve(active.root, "..", "..", "state.json");
    const previous = JSON.parse(await fs.readFile(scopeState, "utf8"));
    const strandedSessionId = "session-after-interrupted-clear";
    const outside = path.join(data, "untouched", "file.txt");
    await write(outside, "outside scope");
    await write(path.join(active.root, "private.txt"), "old conversation");
    await fs.symlink(path.dirname(outside), path.join(active.root, "outside"));
    await write(scopeState, JSON.stringify({ ...previous, generation: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", sessionId: strandedSessionId, clearing: true }));

    const recovered = await loadApplicationConversation(data, owner, app, ["first"]);
    expect(recovered).toMatchObject({ sessionId: strandedSessionId, hasHistory: false });
    await expect(fs.lstat(active.root)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readFile(outside, "utf8")).toBe("outside scope");
    expect(JSON.parse(await fs.readFile(scopeState, "utf8"))).not.toHaveProperty("clearing");
    await expect(clearApplicationConversation(data, owner, app, ["first"], active.sessionId)).rejects.toBeInstanceOf(StaleApplicationConversationError);
  } finally { await fs.rm(data, { recursive: true, force: true }); }
});
