import { afterEach, expect, it, vi } from "vitest";
import { installNativeNavigationBridge } from "../../dsh-app-platform/src/native-navigation-bridge.js";

afterEach(() => vi.unstubAllGlobals());

it("uses public navigation and accepts only the enclosing same-origin page", async () => {
  const parent = { postMessage: vi.fn() };
  let receive!: (event: any) => void;
  let update!: () => void;
  const unsubscribe = vi.fn();
  const removeEventListener = vi.fn();
  vi.stubGlobal("window", {
    parent, location: { origin: "http://localhost" },
    addEventListener: (_: string, handler: any) => { receive = handler; }, removeEventListener,
  });
  const row = { id: "one", displayTitle: "应用开发", updatedAt:123, running: true, retainedBy: { mainView: 1 } };
  const sessions = { create: vi.fn(async () => "created-one"), list: { getSnapshot: () => ({ ids:["one","child"],byId: { one: row,child:{...row,id:"child",parentId:"one",origin:"subagent",retainedBy:{}} } }), subscribe: (callback: () => void) => { update = callback; return unsubscribe; } } };
  const navigation = { openSession: vi.fn() };
  const dispose = installNativeNavigationBridge(sessions as any, navigation);
  expect(parent.postMessage).toHaveBeenCalledWith({ type: "localapp:native-selection", state: { sessionId: "one", title: "应用开发", running: true } }, "http://localhost");
  expect(parent.postMessage).toHaveBeenCalledWith({type:"localapp:native-catalog",sessions:[{id:"one",title:"应用开发",updatedAt:123,pinned:false}]},"http://localhost");
  receive({ source: parent, origin: "https://foreign.invalid", data: { type: "localapp:native-select", sessionId: "one" } });
  receive({ source: {}, origin: "http://localhost", data: { type: "localapp:native-new-session" } });
  receive({ source: parent, origin: "http://localhost", data: { type: "localapp:native-select", sessionId: "missing" } });
  expect(navigation.openSession).not.toHaveBeenCalled();
  expect(sessions.create).not.toHaveBeenCalled();
  receive({ source: parent, origin: "http://localhost", data: { type: "localapp:native-select", sessionId: "one" } });
  expect(navigation.openSession).toHaveBeenCalledWith("one");
  receive({ source: parent, origin: "http://localhost", data: { type: "localapp:native-new-session" } });
  await vi.waitFor(() => expect(navigation.openSession).toHaveBeenLastCalledWith("created-one"));
  expect(sessions.create).toHaveBeenCalledOnce();
  update(); expect(parent.postMessage).toHaveBeenCalledTimes(2);
  row.running = false; update(); expect(parent.postMessage).toHaveBeenCalledTimes(3);
  row.displayTitle="新的名称";update();expect(parent.postMessage).toHaveBeenCalledTimes(5);
  dispose(); update(); expect(parent.postMessage).toHaveBeenCalledTimes(5);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(removeEventListener).toHaveBeenCalledWith("message", receive);
});


it("synchronizes archive and pin changes without losing forked conversations", () => {
  const parent = { postMessage: vi.fn() };
  vi.stubGlobal("window", {
    parent, location: { origin: "http://localhost" },
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  });
  let workspaceChanged!: () => void;
  const unsubscribe = vi.fn();
  const snapshot = { archivedSessionIds: [] as string[], pinnedSessionIds: [] as string[] };
  const row = { id: "fork", parentId: "original", origin: "fork", displayTitle: "分叉会话", updatedAt: 456, running: false, retainedBy: {} };
  const sessions = { list: { getSnapshot: () => ({ ids: ["fork"], byId: { fork: row } }), subscribe: () => () => {} } };
  const workspaces = { list: { getSnapshot: () => snapshot, subscribe: (callback: () => void) => { workspaceChanged = callback; return unsubscribe; } } };
  const dispose = installNativeNavigationBridge(sessions as any, { openSession: vi.fn() }, workspaces as any);
  snapshot.pinnedSessionIds = ["fork"];
  workspaceChanged();
  expect(parent.postMessage).toHaveBeenLastCalledWith({ type: "localapp:native-catalog", sessions: [{ id: "fork", title: "分叉会话", updatedAt: 456, pinned: true }] }, "http://localhost");
  snapshot.archivedSessionIds = ["fork"];
  workspaceChanged();
  expect(parent.postMessage).toHaveBeenLastCalledWith({ type: "localapp:native-catalog", sessions: [] }, "http://localhost");
  snapshot.archivedSessionIds = [];
  workspaceChanged();
  expect(parent.postMessage).toHaveBeenLastCalledWith({ type: "localapp:native-catalog", sessions: [{ id: "fork", title: "分叉会话", updatedAt: 456, pinned: true }] }, "http://localhost");
  dispose();
  const calls = parent.postMessage.mock.calls.length;
  workspaceChanged();
  expect(parent.postMessage).toHaveBeenCalledTimes(calls);
  expect(unsubscribe).toHaveBeenCalledOnce();
});


it("restores a session after its scoped catalog arrives and cancels stale restore requests", () => {
  const parent = { postMessage: vi.fn() };
  let receive!: (event: any) => void;
  let changed!: () => void;
  vi.stubGlobal("window", {
    parent, location: { origin: "http://localhost" },
    addEventListener: (_: string, callback: any) => { receive = callback; }, removeEventListener: vi.fn(),
  });
  const snapshot = { ids: [] as string[], byId: {} as Record<string, any> };
  const navigation = { openSession: vi.fn() };
  const dispose = installNativeNavigationBridge({ list: {
    getSnapshot: () => snapshot, subscribe: (callback: () => void) => { changed = callback; return () => {}; },
  } } as any, navigation);
  const send = (data: unknown) => receive({ source: parent, origin: "http://localhost", data });
  send({ type: "localapp:native-select", sessionId: "restored" });
  expect(navigation.openSession).not.toHaveBeenCalled();
  const row = { id: "restored", displayTitle: "恢复的对话", updatedAt: 1, retainedBy: {}, running: false };
  snapshot.ids.push(row.id); snapshot.byId[row.id] = row; changed();
  expect(navigation.openSession).toHaveBeenCalledExactlyOnceWith("restored");
  changed(); expect(navigation.openSession).toHaveBeenCalledTimes(1);
  send({ type: "localapp:native-select", sessionId: "later" });
  send({ type: "localapp:native-new-session" });
  snapshot.ids.push("later"); snapshot.byId.later = { ...row, id: "later" }; changed();
  expect(navigation.openSession).toHaveBeenCalledTimes(1);
  dispose();
});

function setupBridge() {
  const origin = "http://localhost";
  const parent = { postMessage: vi.fn() };
  let receive!: (event: unknown) => void;
  let changed!: () => void;
  vi.stubGlobal("window", {
    parent, location: { origin }, addEventListener: (_: string, handler: (event: unknown) => void) => { receive = handler; },
    removeEventListener: vi.fn(),
  });
  const sessions = {
    create: vi.fn<() => Promise<string>>(),
    list: {
      getSnapshot: vi.fn<() => { ids: string[]; byId: Record<string, unknown> }>(() => ({ ids: [], byId: {} })),
      subscribe: (callback: () => void) => { changed = callback; return () => {}; },
    },
  };
  const workspaces = {
    initializeDefault: vi.fn<() => Promise<{ workspaceId: string }>>().mockResolvedValue({ workspaceId: "application-workspace" }),
    list: { getSnapshot: () => ({ archivedSessionIds: [], pinnedSessionIds: [] }), subscribe: () => () => {} },
  };
  const navigation = { openSession: vi.fn() };
  const beginNavigation = vi.fn();
  const dispose = installNativeNavigationBridge(sessions as any, navigation, workspaces as any, beginNavigation);
  const send = (data: unknown) => receive({ source: parent, origin, data });
  const start = (requestId?: string) => send({ type: "localapp:native-new-session", requestId });
  return { origin, parent, sessions, workspaces, navigation, beginNavigation, dispose, send, start, changed };
}

it("awaits workspace and RPC creation before opening the returned session, including duplicate requests", async () => {
  const fixture = setupBridge();
  let initializeWorkspace!: (workspace: { workspaceId: string }) => void;
  let completeCreation!: (id: string) => void;
  fixture.workspaces.initializeDefault.mockImplementation(() => new Promise(resolve => { initializeWorkspace = resolve; }));
  fixture.sessions.create.mockImplementation(() => new Promise(resolve => { completeCreation = resolve; }));

  fixture.start("new-one");
  fixture.start("new-one");
  expect(fixture.workspaces.initializeDefault).toHaveBeenCalledOnce();
  expect(fixture.sessions.create).not.toHaveBeenCalled();
  initializeWorkspace({ workspaceId: "application-workspace" });
  await Promise.resolve();
  expect(fixture.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: "application-workspace" });
  fixture.start("new-one");
  expect(fixture.sessions.create).toHaveBeenCalledOnce();
  expect(fixture.navigation.openSession).not.toHaveBeenCalled();
  completeCreation("created-one");
  await Promise.resolve();
  expect(fixture.beginNavigation).toHaveBeenCalledBefore(fixture.navigation.openSession);
  expect(fixture.navigation.openSession).toHaveBeenCalledExactlyOnceWith("created-one");
  const reply = { type: "localapp:native-navigation-result", requestId: "new-one", sessionId: "created-one" };
  expect(fixture.parent.postMessage).toHaveBeenLastCalledWith(reply, fixture.origin);
  fixture.start("new-one");
  expect(fixture.parent.postMessage).toHaveBeenLastCalledWith(reply, fixture.origin);
  expect(fixture.sessions.create).toHaveBeenCalledOnce();
  fixture.dispose();
});

it("reports the real RPC refusal to the matching command and the legacy composer", async () => {
  const fixture = setupBridge();
  fixture.sessions.create.mockRejectedValue(new Error("Too many agent sessions"));
  fixture.start("new-one");
  const failure = { type: "localapp:native-navigation-result", requestId: "new-one", error: "Too many agent sessions" };
  await vi.waitFor(() => expect(fixture.parent.postMessage).toHaveBeenLastCalledWith(failure, fixture.origin));
  fixture.start();
  const legacyFailure = { type: "localapp:native-navigation-error", error: "Too many agent sessions" };
  await vi.waitFor(() => expect(fixture.parent.postMessage).toHaveBeenLastCalledWith(legacyFailure, fixture.origin));
  expect(fixture.navigation.openSession).not.toHaveBeenCalled();
  fixture.dispose();
});

it("keeps the new selection when opening history synchronously publishes a fresh snapshot", () => {
  const fixture = setupBridge();
  const row = { id: "saved-session", displayTitle: "已保存会话", updatedAt: 1, running: false };
  fixture.send({ type: "localapp:native-select", sessionId: row.id });
  fixture.navigation.openSession.mockImplementation(() => {
    fixture.sessions.list.getSnapshot.mockReturnValue({ ids: [row.id], byId: { [row.id]: { ...row, retainedBy: { mainView: 1 } } } });
    fixture.changed();
  });
  fixture.sessions.list.getSnapshot.mockReturnValue({ ids: [row.id], byId: { [row.id]: { ...row, retainedBy: {} } } });
  fixture.changed();
  const selections = fixture.parent.postMessage.mock.calls.map(([message]) => message)
    .filter(message => message.type === "localapp:native-selection");
  expect(selections.map(message => message.state?.sessionId ?? null)).toEqual([null, row.id]);
  fixture.dispose();
});
