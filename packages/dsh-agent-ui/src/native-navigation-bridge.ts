import type { ISessions, SessionTarget } from "@deepseek-ai/dsh-api-session-controller/client";
import type { UiWorkspace } from "@deepseek-ai/dsh-client-ui-workspace/client";
import type { IWorkspaces } from "@deepseek-ai/dsh-api-workspace-controller/client";

const nativeId = /^[a-zA-Z0-9_-]{1,128}$/;
type CreateResult = { sessionId: string } | { error: string };

/** Synchronize the application shell with scoped native navigation services. */
export function installNativeNavigationBridge(
  sessions: Pick<ISessions, "list" | "create">,
  navigation: Pick<UiWorkspace, "openSession">,
  workspaces?: Pick<IWorkspaces, "list" | "initializeDefault">,
  beginNavigation?: () => void,
): () => void {
  if (window.parent === window) return () => {};
  const lifetime = new AbortController();
  let previous = "";
  let previousCatalog = "";
  let pendingSelection: string | undefined;
  let creating = false;
  let creatingRequest: string | undefined;
  let navigationGeneration = 0;
  const createdSessions = new Map<string, string>();
  const openSession = (sessionId: SessionTarget) => {
    beginNavigation?.();
    navigation.openSession(sessionId);
  };
  const reply = (requestId: string | undefined, result: CreateResult) => {
    if (lifetime.signal.aborted) return;
    if (requestId !== undefined) {
      window.parent.postMessage({ type: "localapp:native-navigation-result", requestId, ...result }, window.location.origin);
    } else if ("error" in result) {
      window.parent.postMessage({ type: "localapp:native-navigation-error", error: result.error }, window.location.origin);
    }
  };
  const startSession = async (requestId: string | undefined) => {
    if (lifetime.signal.aborted) return;
    const existing = requestId === undefined ? undefined : createdSessions.get(requestId);
    if (existing !== undefined) {
      reply(requestId, { sessionId: existing });
      return;
    }
    if (creating) {
      if (requestId !== creatingRequest) reply(requestId, { error: "正在创建应用对话" });
      return;
    }
    pendingSelection = undefined;
    creating = true;
    creatingRequest = requestId;
    const generation = ++navigationGeneration;
    try {
      // The application host owns the default workspace; never ask users to
      // browse the server filesystem from the floating conversation entry.
      const workspace = await workspaces?.initializeDefault(lifetime.signal);
      if (lifetime.signal.aborted || generation !== navigationGeneration) return;
      const workspaceId = workspace?.workspaceId;
      if (workspaces && !workspaceId) throw new Error("应用工作区尚未就绪");
      // The UI helper startSession returns void and handles RPC errors inside
      // the iframe. Use the underlying service so the enclosing composer gets
      // both the exact session ID and any refusal from the Server.
      const sessionId = await sessions.create(workspaceId === undefined ? undefined : { workspaceId });
      if (lifetime.signal.aborted || generation !== navigationGeneration) return;
      openSession(sessionId);
      publish();
      if (requestId !== undefined) {
        createdSessions.set(requestId, sessionId);
        if (createdSessions.size > 32) createdSessions.delete(createdSessions.keys().next().value!);
      }
      reply(requestId, { sessionId });
    } catch (error) {
      if (generation === navigationGeneration) {
        reply(requestId, { error: error instanceof Error ? error.message : "无法创建应用对话" });
      }
    } finally {
      creating = false;
      creatingRequest = undefined;
    }
  };
  const publish = () => {
    if (lifetime.signal.aborted) return;
    let snapshot = sessions.list.getSnapshot();
    if (pendingSelection && snapshot.byId[pendingSelection as keyof typeof snapshot.byId]) {
      const target = pendingSelection;
      pendingSelection = undefined;
      openSession(target as SessionTarget);
      // Opening can synchronously notify list subscribers. Do not subsequently
      // publish the snapshot from before the newly selected session was retained.
      snapshot = sessions.list.getSnapshot();
    }
    const rows = Object.values(snapshot.byId);
    const workspace=workspaces?.list.getSnapshot();
    const archived=new Set<string>(workspace?.archivedSessionIds??[]);
    const pinned=new Set<string>(workspace?.pinnedSessionIds??[]);
    const catalog = snapshot.ids.map(id=>snapshot.byId[id]).filter(row=>row && row.origin!=="subagent"&&!archived.has(row.id))
      .map(row=>({id:row.id,title:row.displayTitle,updatedAt:row.updatedAt,pinned:pinned.has(row.id)}));
    const catalogSerialized=JSON.stringify(catalog);
    if(catalogSerialized!==previousCatalog){
      previousCatalog=catalogSerialized;
      window.parent.postMessage({type:"localapp:native-catalog",sessions:catalog},window.location.origin);
    }
    const selected = rows.find(row => (row.retainedBy.mainView ?? 0) > 0);
    const state = selected ? { sessionId: selected.id, title: selected.displayTitle, running: selected.running } : null;
    const serialized = JSON.stringify(state);
    if (serialized === previous) return;
    previous = serialized;
    window.parent.postMessage({ type: "localapp:native-selection", state }, window.location.origin);
  };
  const receive = (event: MessageEvent) => {
    if (event.source !== window.parent || event.origin !== window.location.origin) return;
    const data = event.data;
    if (data?.type === "localapp:native-select" && typeof data.sessionId === "string" && nativeId.test(data.sessionId)) {
      // Restore requests may arrive before the initial catalog. Open only after
      // the scoped native service has confirmed that the session exists.
      navigationGeneration++;
      pendingSelection = data.sessionId;
      if (sessions.list.getSnapshot().byId[data.sessionId]) {
        pendingSelection = undefined;
        openSession(data.sessionId as SessionTarget);
      }
    } else if (data?.type === "localapp:native-new-session") {
      if (data.requestId !== undefined && (typeof data.requestId !== "string" || !nativeId.test(data.requestId))) return;
      void startSession(data.requestId);
    } else if (data?.type === "localapp:native-selection-request") {
      previous = "";
      previousCatalog = "";
      publish();
    }
  };
  const unsubscribe = sessions.list.subscribe(publish);
  const unsubscribeWorkspace=workspaces?.list.subscribe(publish);
  window.addEventListener("message", receive);
  publish();
  return () => {
    lifetime.abort();
    pendingSelection = undefined;
    unsubscribe();
    unsubscribeWorkspace?.();
    window.removeEventListener("message", receive);
  };
}
