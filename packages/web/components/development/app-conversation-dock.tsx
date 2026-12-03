"use client";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { HarnessAgent } from "@localapp/sdk-agent/harness-client";
import { AgentInteractionCard } from "./agent-interaction-card";
const DevelopmentPage = lazy(() => import("./development-page").then(module => ({ default: module.DevelopmentPage })));
import { AppDevelopmentDock } from "./app-development-dock";
import type { DevelopmentShellProps } from "@localapp/dsh-agent-ui/ui/conversation-types";

interface AppConversation {
  sessionId: string;
  hasHistory: boolean;
}

async function readAppConversation(response: Response, fallback: string): Promise<AppConversation> {
  const result = await response.json().catch(() => null);
  const data = result?.data;
  if (!response.ok || result?.success !== true || typeof data?.sessionId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(data.sessionId) || typeof data.hasHistory !== "boolean") {
    throw new Error(typeof result?.error === "string" && result.error ? result.error : fallback);
  }
  return { sessionId: data.sessionId, hasHistory: data.hasHistory };
}

/** Both identities retain their own transport, messages, draft and history. */
export function AppConversationDock({ application, isOwner, agent, onSend, reveal = 0, minimize = 0, onVisibilityChange, onPreview, userConversationEnabled = true, developerReveal = 0 }: {
  userConversationEnabled?: boolean;
  developerReveal?: number;
  onPreview?: (url: string | null) => void;
  application: { owner: string; name: string };
  isOwner: boolean;
  agent: HarnessAgent | null;
  onSend: (text: string) => Promise<void>;
  reveal?: number;
  minimize?: number;
  onVisibilityChange?: (visible: boolean) => void;
}) {
  const [ui, setUI] = useState<{enabled:boolean;developer:boolean} | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/agent/ui", {credentials:"include",signal:controller.signal})
      .then(response => response.ok ? response.json() : null)
      .then(result => {if(!controller.signal.aborted)setUI({enabled:result?.data?.enabled === true,developer:result?.data?.identities?.some((item:{id:string})=>item.id === "developer") === true});})
      .catch(() => {if(!controller.signal.aborted)setUI({enabled:false,developer:false});});
    return () => controller.abort();
  }, []);
  const canDevelop = isOwner && ui?.developer === true;
  const [identity, setIdentity] = useState<"developer" | "user">("user");
  const [prompt, setPrompt] = useState("");
  const [providers, setProviders] = useState<DevelopmentShellProps["providers"]>([]);
  const [sessions, setSessions] = useState<DevelopmentShellProps["sessions"]>([]);
  const [pending, setPending] = useState(false);
  const [answering, setAnswering] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [, update] = useState(0);
  const applicationId = `${application.owner}/${application.name}`;
  const keepsOneConversation = userConversationEnabled && (!agent || agent.appId === applicationId);
  const conversationUrl = `/api/agent/conversation?${new URLSearchParams({ appId: applicationId })}`;
  const [storedConversation, setStoredConversation] = useState<AppConversation>();
  const [conversationRefresh, setConversationRefresh] = useState(0);
  const [conversationRevision, setConversationRevision] = useState(0);
  const [clearingConversation, setClearingConversation] = useState(false);
  const channel = useRef<BroadcastChannel>();
  const loadedSession = useRef<string>();

  const adoptConversation = useCallback((currentAgent: HarnessAgent, next: AppConversation, cleared = false) => {
    const replaced = loadedSession.current !== undefined && loadedSession.current !== next.sessionId;
    loadedSession.current = next.sessionId;
    if (currentAgent.sessionId !== next.sessionId || cleared) currentAgent.setApplicationConversation(next.sessionId);
    setStoredConversation(next);
    if (cleared || replaced) {
      setConversationRevision(value => value + 1);
      setPrompt("");
      setAnswering(null);
      setError("");
    }
  }, []);

  useEffect(() => {
    if (!keepsOneConversation || typeof BroadcastChannel === "undefined") return;
    const events = new BroadcastChannel(`localapp:application-conversation:${applicationId}`);
    events.onmessage = event => { if (event.data === "cleared") setConversationRefresh(value => value + 1); };
    channel.current = events;
    return () => { channel.current = undefined; events.close(); };
  }, [applicationId, keepsOneConversation]);

  useEffect(() => {
    if (!agent || !keepsOneConversation) return;
    const controller = new AbortController();
    void fetch(conversationUrl, { credentials: "include", cache: "no-store", signal: controller.signal })
      .then(response => readAppConversation(response, "暂时无法加载应用对话，请刷新后重试。"))
      .then(conversation => { if (!controller.signal.aborted) adoptConversation(agent, conversation); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "暂时无法加载应用对话。"); });
    return () => controller.abort();
  }, [adoptConversation, agent, conversationRefresh, conversationUrl, keepsOneConversation]);

  const clearApplicationConversation = async () => {
    if (!agent || !storedConversation) throw new Error("暂时无法确认应用对话，请刷新后重试。");
    setClearingConversation(true);
    try {
      const response = await fetch(conversationUrl, {
        method: "DELETE", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: storedConversation.sessionId }),
      });
      const next = await readAppConversation(response, "清空对话失败，请重试。");
      adoptConversation(agent, next, true);
      channel.current?.postMessage("cleared");
    } finally { setClearingConversation(false); }
  };

  useEffect(() => {
    if (!agent || !userConversationEnabled) return;
    let active = true;
    const refresh = async () => {
      if (keepsOneConversation) return;
      try {
        const rows = await agent.listSessions();
        if (active) setSessions(rows.map(row => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })));
      } catch (error) { if (active) setError((error as Error).message); }
    };
    void agent.settings().then(settings => {
      if (!active) return;
      setProviders(settings.providers);
      agent.providerId ??= settings.defaultProviderId;
      if (settings.providers.length) { agent.startBackgroundEvents(); void refresh(); }
      update(n => n + 1);
    }).catch(error => { if (active) setError(error.message); });
    const unsubscribe = agent.subscribe(event => {
      if (!active) return;
      update(n => n + 1);
      if (event.type === "agent_end" || event.type === "session_title") void refresh();
    });
    return () => { active = false; unsubscribe(); };
  }, [agent, userConversationEnabled, keepsOneConversation]);
  useEffect(() => {if (identity === "user") onPreview?.(null);}, [identity]);
  useEffect(() => { if (reveal && userConversationEnabled) setIdentity("user"); }, [reveal, userConversationEnabled]);
  useEffect(() => { if (developerReveal) setIdentity("developer"); }, [developerReveal]);
  const act = async (operation: () => Promise<void>) => {
    setPending(true); setError("");
    try { await operation(); } catch (error) { setError((error as Error).message); }
    finally { setPending(false); update(n => n + 1); }
  };
  const noop = () => {};
  const conversation: DevelopmentShellProps = {
    project: { id: agent?.appId ?? "application", name: application.name }, projects: [],
    files: [], file: null, text: "", prompt, sessions,
    selectedSession: agent && sessions.some(row => row.id === agent.sessionId) ? agent.sessionId : "",
    messages: agent?.state.messages ?? [], live: "", running: agent?.state.isStreaming ?? false,
    pending, error: error || agent?.state.errorMessage || "", versions: [], version: "", changes: [],
    providers, provider: agent?.providerId ?? "", build: null, log: "",
    interaction: null, answer: "",
    actions: {
      select: noop, create: noop, open: noop, setText: noop, save: noop,
      setPrompt, run: () => { const text = prompt.trim(); if (!text || !agent) return; setPrompt(""); void act(() => onSend(text)); },
      stop: () => agent?.abort(),
      setProvider: value => {
        if (!agent || agent.state.isStreaming || clearingConversation) return;
        agent.providerId = value;
        setError("");
        if (keepsOneConversation) { update(n => n + 1); return; }
        agent.newSession();
        setSessions([]);
        void act(async () => { setSessions((await agent.listSessions()).map(row => ({ ...row, createdAt: new Date(row.createdAt).toISOString() }))); });
      },
      newSession: () => { agent?.newSession(); setPrompt(""); setError(""); update(n => n + 1); },
      selectSession: id => { if (agent) void act(() => agent.selectSession(id)); },
      setVersion: noop, diff: noop, restore: noop, build: noop, preview: noop, publish: noop, cancelBuild: noop, newFile: noop,
      setAnswer: noop, respond: noop,
    },
  };
  const dock = { identity: canDevelop ? identity : "user" as const, userConversation: conversation,
    nativeUserAgent:userConversationEnabled && (!keepsOneConversation || storedConversation) ? agent??undefined : undefined, userConversationEnabled,
    applicationConversation: keepsOneConversation ? {
      sessionId: storedConversation?.sessionId,
      hasHistory: storedConversation?.hasHistory ?? false,
      revision: conversationRevision,
      clearing: clearingConversation,
      onSelect: (sessionId: string) => setStoredConversation(previous => previous?.sessionId === sessionId && !previous.hasHistory
        ? {...previous, hasHistory: true} : previous),
      onClear: clearApplicationConversation,
    } : undefined,
    onIdentityChange: canDevelop ? setIdentity : undefined, reveal: reveal + developerReveal, minimize, onVisibilityChange, onPreview,
    userInteractions: agent?.state.interactions.map(interaction => <AgentInteractionCard key={interaction.token} interaction={interaction} pending={answering === interaction.token}
      answer={result => {
        setAnswering(interaction.token);
        void act(() => agent.answerInteraction(interaction.token, result)).finally(() => setAnswering(null));
      }} />) };
  if(!ui?.enabled || (!canDevelop && !userConversationEnabled)) return null;
  return canDevelop
    ? <Suspense fallback={null}><DevelopmentPage application={application} dock={dock} /></Suspense>
    : <AppDevelopmentDock {...conversation} {...dock} application={application} />;
}
