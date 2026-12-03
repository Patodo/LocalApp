import {registerAgentSettingsRoutes,type AgentSettingsRoutesHost} from "@localapp/dsh-agent-settings/routes";
import type DocumentTools from "@localapp/dsh-document-tools";
import { resolveUserWorkspace } from "./legacy-history.mjs";
import { applicationConversationExists, clearApplicationConversation, loadApplicationConversation, resolveApplicationConversation, StaleApplicationConversationError } from "./application-conversation.mjs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DeepSeekHarness, HarnessInput } from "./harness.mjs";
import type {RuntimeRegistry} from "./index.mjs";
import type NativeClientAssets from "./native-client-assets.mjs";
import type { SystemEnvironment } from "@localapp/dsh-execution-environment/system-environment";
import { PUBLIC_AGENT_SKILLS } from "@localapp/dsh-execution-environment/public-skills";
import { readPythonEnvironment } from "@localapp/dsh-execution-environment/python-environment";
import { AGENT_CAPABILITIES, type AgentSettingsStore } from "@localapp/dsh-agent-settings/settings";
import { decodeNativeScope } from "./native-scope.cjs";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
type AgentApplication = { id: string; capabilities: typeof AGENT_CAPABILITIES[number][] };
const agentSessionId = /^[a-zA-Z0-9_-]{1,128}$/;

export interface AgentRoutesHost {
  dataDir: string;
  publicUrl?: string;
  settings: AgentSettingsStore;
  registerSettings?(app:FastifyInstance,host:AgentSettingsRoutesHost):void | Promise<void>;
  documents?(): DocumentTools | undefined;
  runtimes: RuntimeRegistry;
  userId(request: FastifyRequest): string;
  isAuthenticated(request: FastifyRequest, userId: string): boolean | Promise<boolean>;
  resolveApp(userId: string, appId?: string): AgentApplication | Promise<AgentApplication>;
  environment(): ReturnType<SystemEnvironment["check"]>;
  clientAssets(): Promise<NativeClientAssets>;
  createHarness(config: ConstructorParameters<typeof DeepSeekHarness>[0]): DeepSeekHarness;
}
export async function registerAgentRoutes(app: FastifyInstance, host: AgentRoutesHost, options: { nativeClientRoot?: string } = {}) {
  const settings = host.settings;
  const runtimes = host.runtimes;
  const resolveAgentApp = host.resolveApp;
  const settingsFingerprint = (saved: ReturnType<AgentSettingsStore["read"]>, appId: string, providerId: string) => createHash("sha256").update(JSON.stringify([saved.providers.find(provider => provider.id === providerId) ?? null, saved.mcpServers, saved.applications[appId]?.skills ?? [], saved.applications[appId]?.disabledTools ?? []])).digest("hex");
  const active = new Map<string, { fingerprint: string; settingsFingerprint: string; providerId: string; pythonConfiguration: string; harness: DeepSeekHarness; userId: string; appId: string; capabilities: string[]; documents?: DocumentTools }>();
  const opening = new Map<string, Promise<void>>();
  const requests = new Map<string, number>();
  const documentWatches = new Map<DocumentTools, () => void>();
  let permissionCheck: Promise<void> | undefined;
  const checkApplicationAccess = async () => {
    for (const [scope, entry] of [...active]) {
      try {
        const application = await resolveAgentApp(entry.userId, entry.appId);
        const saved = await settings.readAsync(entry.userId);
        const capabilities = application.capabilities.filter(capability => saved.grants[application.id]?.includes(capability));
        if (JSON.stringify([...capabilities].sort()) !== JSON.stringify([...entry.capabilities].sort())) throw new Error("Application Agent capabilities changed");
        if (JSON.stringify(readPythonEnvironment(host.dataDir) ?? null) !== entry.pythonConfiguration) throw new Error("Agent Python environment changed");
        if (settingsFingerprint(saved, entry.appId, entry.providerId) !== entry.settingsFingerprint) throw new Error("Agent model or tool settings changed");
      }
      catch {
        try { await runtimes.invalidate(entry.userId, entry.appId); }
        finally { if (active.get(scope) === entry) active.delete(scope); }
      }
    }
  };
  const permissionTimer = setInterval(() => {
    if (permissionCheck) return;
    permissionCheck = checkApplicationAccess().catch(error => { app.log.error(error, "Agent application access check failed"); }).finally(() => { permissionCheck = undefined; });
  }, 1000);
  permissionTimer.unref();
  app.addHook("onClose", async () => { clearInterval(permissionTimer); await permissionCheck; });

  app.addHook("onClose", async () => { for (const remove of documentWatches.values()) remove(); documentWatches.clear(); });
  const watchDocuments = (documents: DocumentTools) => {
    if (documentWatches.has(documents)) return;
    const remove = documents.onStop(async () => {
      const stopped = [...active].filter(([, entry]) => entry.documents === documents);
      const results = await Promise.allSettled(stopped.map(async ([scope, entry]) => {
        try { await runtimes.invalidate(entry.userId, entry.appId); }
        finally { if (active.get(scope) === entry) active.delete(scope); }
      }));
      documentWatches.delete(documents);
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Document Agent runtimes failed to close");
    });
    documentWatches.set(documents, remove);
  };
  const documentAvailability = async () => {
    const documents = host.documents?.();
    if (documents?.enabled) return documents.catalog(await host.environment());
    return PUBLIC_AGENT_SKILLS.map(skill => ({ ...skill, available: false, unavailableReason: "公共文档扩展尚未启用。" }));
  };
  const providerIds = (saved: ReturnType<AgentSettingsStore["read"]>, selected?: string) =>
    [...new Set([selected, ...saved.providers.map(provider => provider.id)].filter((id): id is string => Boolean(id)))];
  const openRuntime = async (userId: string, applicationId: string, providerId?: string) => {
    const application = await resolveAgentApp(userId, applicationId);
    if (application.id !== applicationId) throw new Error("Application Agent scope changed during initialization");
    const saved = await settings.readAsync(userId);
    const provider = saved.providers.find((p) => p.id === (providerId || saved.defaultProviderId));
    if (!provider) throw new Error("请先在模型与 Agent 设置中配置供应商和默认模型");
    const configuration = settingsFingerprint(saved, application.id, provider.id);
    const capabilities = application.capabilities.filter((c) => saved.grants[application.id]?.includes(c));
    const preferences = saved.applications[application.id];
    const availableSkills = await documentAvailability();
    const documents = host.documents?.();
    if (documents?.enabled) watchDocuments(documents);
    const skills = capabilities.includes("skills") ? (preferences?.skills ?? []).filter(id => availableSkills.some(s => s.id === id && s.available)) : [];
    const disabledTools = preferences?.disabledTools ?? [];
    const pythonEnvironment = readPythonEnvironment(host.dataDir);
    const pythonConfiguration = JSON.stringify(pythonEnvironment ?? null);
    const providers = providerIds(saved, provider.id);
    const conversation = application.id === "platform" ? undefined : await resolveApplicationConversation(host.dataDir, userId, application.id, providers);
    const fingerprint = createHash("sha256").update(JSON.stringify([provider, capabilities, saved.mcpServers, skills, disabledTools, pythonEnvironment, skills.length ? documents?.root : undefined, conversation?.sessionId])).digest("hex");
    const scope = JSON.stringify([userId, application.id]);
    const previous = active.get(scope);
    if (previous && previous.fingerprint !== fingerprint) {
      if ((requests.get(scope) ?? 0) > 0 || previous.harness.isRunning()) throw new Error("Wait for the current Agent turn to finish before switching model providers");
      await runtimes.invalidate(userId, application.id);
      active.delete(scope);
    }
    const root = conversation?.root ?? await resolveUserWorkspace(host.dataDir, userId, application.id, provider.id, providers);
    const value = await runtimes.acquire({ userId, applicationId: application.id, role: "user", providerId: provider.id }, fingerprint, async () => {
      const harness = host.createHarness({ llmApiKey: provider.apiKey, llmBaseUrl: provider.baseUrl, llmModel: provider.model, protocol: provider.protocol, dshRoute:provider.dshRoute,dshProfile:provider.dshProfile, autoSessionTitles: true, ownerId: userId, root, capabilities, mcpServers: saved.mcpServers, skills, disabledTools, pythonEnvironment, publicSkillsRoot: documents?.root,
        ...(conversation ? { applicationSessionId: conversation.sessionId, applicationWorkspaceRoot: conversation.workspaceRoot, dataRoot: host.dataDir } : {}),
      });
      try { await harness.initialize(); }
      catch (error) { await harness.close().catch(() => {}); throw error; }
      return harness;
    });
    try {
      const current = await resolveAgentApp(userId, application.id);
      const currentSettings = await settings.readAsync(userId);
      const currentCapabilities = current.capabilities.filter(capability => currentSettings.grants[current.id]?.includes(capability));
      if (current.id !== application.id || JSON.stringify([...currentCapabilities].sort()) !== JSON.stringify([...capabilities].sort())) throw new Error("Application Agent capabilities changed during initialization");
      if (JSON.stringify(readPythonEnvironment(host.dataDir) ?? null) !== pythonConfiguration) throw new Error("Agent Python environment changed during initialization");
      if (settingsFingerprint(currentSettings, application.id, provider.id) !== configuration) throw new Error("Agent model or tool settings changed during initialization");
    } catch (error) {
      await runtimes.invalidate(userId, application.id);
      throw error;
    }
    if (skills.length && !documents?.enabled) {
      await runtimes.invalidate(userId, application.id);
      throw new Error("Document tools plugin stopped during Agent initialization");
    }
    active.set(scope, { fingerprint, settingsFingerprint: configuration, providerId: provider.id, pythonConfiguration, harness: value, userId, appId: application.id, capabilities, documents: skills.length ? documents : undefined });
    return value;
  };
  const withRuntimeScope = async <T,>(scope: string, run: () => Promise<T>): Promise<T> => {
    const previous = opening.get(scope) ?? Promise.resolve();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => pending);
    opening.set(scope, tail);
    await previous;
    try { return await run(); }
    finally { release(); if (opening.get(scope) === tail) opening.delete(scope); }
  };
  const runtime = async (userId: string, appId?: string, providerId?: string) => {
    const application = await resolveAgentApp(userId, appId);
    return withRuntimeScope(JSON.stringify([userId, application.id]), () => openRuntime(userId, application.id, providerId));
  };
  const leaseRuntime = async (userId: string, appId?: string, providerId?: string, request?: FastifyRequest) => {
    if (request && !await host.isAuthenticated(request, userId)) throw new Error("Agent authentication is no longer valid");
    const admittedApp = (await resolveAgentApp(userId, appId)).id;
    const scope = JSON.stringify([userId, admittedApp]);
    const harness = await withRuntimeScope(scope, async () => {
      const value = await openRuntime(userId, admittedApp, providerId);
      requests.set(scope, (requests.get(scope) ?? 0) + 1);
      return value;
    });
    let released = false;
    const leased = { harness, applicationId: admittedApp, scope, release: () => {
      if (released) return;
      released = true;
      const count = (requests.get(scope) ?? 1) - 1;
      if (count) requests.set(scope, count); else requests.delete(scope);
    } };
    try {
      if (request && !await host.isAuthenticated(request, userId)) {
        throw new Error("Agent authentication changed during initialization");
      }
    } catch (error) {
      leased.release();
      await runtimes.invalidate(userId, admittedApp);
      throw error;
    }
    return leased;
  };
  const clientAssets = () => host.clientAssets();
  app.register(async pages => {
    pages.addHook("onRequest", async (req, reply) => {
      try {
        const scope = decodeNativeScope((req.params as { scope: string }).scope);
        await runtime(host.userId(req), scope.appId, scope.providerId);
      } catch (error) { return reply.status(400).send({ success: false, error: String(error) }); }
    });
    pages.get("/api/agent/native/:scope/", async (req, reply) => {
      const scope = (req.params as { scope: string }).scope;
      const base = "/api/agent/native/" + scope + "/";
      if (!new URL(req.raw.url ?? "/", "http://localapp.invalid").pathname.endsWith("/")) return reply.redirect(base);
      const html = '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E"><base href="' + base + '"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="client/entry.css"></head><body><div id="root"></div><script type="module" src="client/entry.js"></script></body></html>';
      reply.header("Cache-Control", "no-store");
      const selected = decodeNativeScope(scope);
      const native = await (await runtime(host.userId(req), selected.appId, selected.providerId)).nativeApi();
      return reply.type("text/html; charset=utf-8").send(await (await clientAssets()).renderIndex(html, native.schedule));
    });
    const resourceHandler: import("fastify").RouteHandlerMethod = async (req, reply) => {
      const prefix = "/api/agent/native/" + (req.params as { scope: string }).scope;
      const selected = decodeNativeScope((req.params as { scope: string }).scope);
      const native = await (await runtime(host.userId(req), selected.appId, selected.providerId)).nativeApi();
      const original = req.raw.url; req.raw.url = original?.slice(prefix.length);
      reply.hijack();
      try { if (!await (await clientAssets()).resource(req.raw, reply.raw, native.schedule)) { reply.raw.writeHead(404); reply.raw.end(); } }
      catch (error) { if (!reply.raw.headersSent) reply.raw.writeHead(500); reply.raw.end(); app.log.error({ err: error }, "Native client resource failed"); }
      finally { req.raw.url = original; }
    };
    pages.get("/api/agent/native/:scope/plugins/", resourceHandler);
    pages.get("/api/agent/native/:scope/plugins/*", resourceHandler);
    pages.get("/api/agent/native/:scope/client/*", async (req, reply) => {
      const filename = (req.params as { "*": string })["*"];
      if (!options.nativeClientRoot || !/^(?:entry\.(?:js|css)|assets\/[a-zA-Z0-9_.-]+\.(?:woff2?|ttf))$/.test(filename)) return reply.status(404).send();
      try {
        const bytes = await fs.promises.readFile(path.join(options.nativeClientRoot, filename));
        const mime = filename.endsWith(".js") ? "application/javascript" : filename.endsWith(".css") ? "text/css" : filename.endsWith(".woff2") ? "font/woff2" : filename.endsWith(".woff") ? "font/woff" : "font/ttf";
        return reply.type(mime).send(bytes);
      } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return reply.status(404).send(); throw error; }
    });
  });
  // dsh owns RPC parsing; dispatch before Fastify consumes the raw body.
  // Enable reviewed session operations explicitly; application tools and
  // developer permissions are wired in the following migration.
  // Preserve upgrade bytes before @fastify/websocket routes the same request
  // through authentication hooks. This observer never consumes the socket.
  const nativeUpgrades = new WeakMap<IncomingMessage, { socket: Duplex; head: Buffer }>();
  const captureUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (/^\/api\/agent\/native\/(?:[^/]+\/)?api\/remote\.mux$/.test(new URL(request.url ?? "/", "http://localapp.invalid").pathname)) nativeUpgrades.set(request, { socket, head });
  };
  app.server.prependListener("upgrade", captureUpgrade);
  const connectionChecks = new Map<() => void, string>();
  app.addHook("onClose", async () => {
    app.server.removeListener("upgrade", captureUpgrade);
    for (const close of [...connectionChecks.keys()]) close();
  });

  app.route<{ Querystring: { appId?: string }; Body: { sessionId?: string } }>({
    method: ["GET", "DELETE"],
    url: "/api/agent/conversation",
    async handler(req, reply) {
      reply.header("Cache-Control", "no-store");
      const userId = host.userId(req);
      const appId = req.query.appId;
      const deleting = req.method === "DELETE";
      const expectedSessionId = req.body?.sessionId;
      if (!appId || appId === "platform" || (deleting && (typeof expectedSessionId !== "string" || !agentSessionId.test(expectedSessionId)))) {
        return reply.code(400).send({ success: false, error: "应用或会话 ID 无效。" });
      }
      try {
        if (!await host.isAuthenticated(req, userId)) return reply.code(401).send({ success: false, error: "请先登录。" });
        const application = await resolveAgentApp(userId, appId);
        if (application.id === "platform") return reply.code(400).send({ success: false, error: "应用 ID 无效。" });
        const scope = JSON.stringify([userId, application.id]);
        return await withRuntimeScope(scope, async () => {
          if (!await host.isAuthenticated(req, userId)) return reply.code(401).send({ success: false, error: "请先登录。" });
          if ((await resolveAgentApp(userId, appId)).id !== application.id) return reply.code(403).send({ success: false, error: "应用访问权限已变更。" });
          const saved = await settings.readAsync(userId);
          const providers = providerIds(saved, saved.defaultProviderId);
          const current = await loadApplicationConversation(host.dataDir, userId, application.id, providers);
          if (!deleting) return { success: true, data: { sessionId: current.sessionId, hasHistory: current.hasHistory } };
          if (current.sessionId !== expectedSessionId) throw new StaleApplicationConversationError();

          const running = active.get(scope);
          if ((requests.get(scope) ?? 0) > 0 || running?.harness.isRunning()) {
            return reply.code(409).send({ success: false, error: "当前会话正在运行，请等它结束后再清空。" });
          }
          for (const [close, owner] of connectionChecks) if (owner === scope) close();
          try { await runtimes.invalidate(userId, application.id); }
          finally { active.delete(scope); }
          const cleared = await clearApplicationConversation(host.dataDir, userId, application.id, providers, current.sessionId);
          return { success: true, data: { sessionId: cleared.sessionId, hasHistory: cleared.hasHistory } };
        });
      } catch (error) {
        if (error instanceof StaleApplicationConversationError) {
          return reply.code(409).send({ success: false, error: "会话已在其他页面变更，请刷新后重试。" });
        }
        app.log.warn({ err: error, deleting }, "Application conversation request failed");
        return reply.code(400).send({ success: false, error: deleting ? "无法清空会话，请重试。" : "无法打开应用会话，请重试。" });
      }
    },
  });
  app.register(async nativeScope => {
    nativeScope.addHook("onRequest", async (req, reply) => {
      const query = req.query as { appId?: string; providerId?: string };
      let native;
      let leased: Awaited<ReturnType<typeof leaseRuntime>> | undefined;
      const encoded = (req.params as { scope?: string }).scope;
      const userId = host.userId(req);
      try {
        const scope = encoded === undefined ? query : decodeNativeScope(encoded);
        leased = await leaseRuntime(userId, scope.appId, scope.providerId, req);
        native = await leased.harness.nativeApi();
      }
      catch (error) { leased?.release(); return reply.status(400).send({ success: false, error: String(error) }); }
      const originalUrl = req.raw.url;
      const prefix = encoded === undefined ? "/api/agent/native" : "/api/agent/native/" + encoded;
      req.raw.url = originalUrl?.slice(prefix.length);
      reply.hijack();
      try {
        const upgrade = nativeUpgrades.get(req.raw);
        nativeUpgrades.delete(req.raw);
        if (upgrade) {
          const scope = encoded === undefined ? query : decodeNativeScope(encoded);
          const admittedApp = leased.applicationId;
          const authorized = async () => {
            try { return await host.isAuthenticated(req, userId) && (await resolveAgentApp(userId, scope.appId)).id === admittedApp; }
            catch { return false; }
          };
          if (!await authorized()) { upgrade.socket.destroy(); return; }
          // Follow streams outlive their initial HTTP authentication. Recheck
          // the original credentials and application access until the socket closes.
          let checking = false;
          const timer = setInterval(() => {
            if (checking) return;
            checking = true;
            void authorized().then(allowed => { if (!allowed) upgrade.socket.destroy(); })
              .finally(() => { checking = false; });
          }, 1000);
          timer.unref();
          const close = () => { clearInterval(timer); connectionChecks.delete(close); upgrade.socket.destroy(); };
          connectionChecks.set(close, leased.scope);
          upgrade.socket.once("close", close);
        }
        const handled = upgrade
          ? await native.transport.upgrade(userId, req.raw, upgrade.socket, upgrade.head)
          : await native.transport.http(userId, req.raw, reply.raw);
        if (!handled) {
          reply.raw.writeHead(404); reply.raw.end();
        }
      } catch (error) {
        if (!reply.raw.headersSent) reply.raw.writeHead(500);
        reply.raw.end(); app.log.error({ err: error }, "Native session request failed");
      } finally { req.raw.url = originalUrl; leased.release(); }
    });
    for (const prefix of ["/api/agent/native", "/api/agent/native/:scope"]) {
      nativeScope.get(prefix + "/api/remote.mux", async () => {});
      nativeScope.post(prefix + "/api/$events/result", async () => {});
      nativeScope.post(prefix + "/api/workspace/initializeDefault", async () => {});
      for(const method of ["archiveSession","unarchiveSession","pinSession","unpinSession"])nativeScope.post(prefix+"/api/workspace/"+method,async()=>{});
      nativeScope.post(prefix + "/api/settings/describe", async () => {});
      for (const method of ["clear", "complete", "create", "edit", "get", "pause", "resume"]) nativeScope.post(prefix + "/api/goals/" + method, async () => {});
      for (const method of ["catalog", "delete", "history", "list", "update"]) nativeScope.post(prefix + "/api/schedule/" + method, async () => {});
      nativeScope.post(prefix + "/api/commands/list", async () => {});
      nativeScope.post(prefix + "/api/skills/list", async () => {});
      nativeScope.post(prefix + "/api/fileReferences/list", async () => {});
      nativeScope.post(prefix + "/api/job/kill", async () => {});
      nativeScope.post(prefix + "/api/userQuestions/answer", async () => {});
      for (const method of ["list", "page", "create", "prompt", "cancel", "rename", "search", "modelCatalog", "selectModel", "uploadFileBinary", "fork", "attachment", "projections", "updateQueue"]) nativeScope.post(prefix + "/api/session/" + method, async () => {});
    }
  });
  const restoreSchedules = async (onlyUser?: string) => {
    for (const userId of onlyUser ? [onlyUser] : await settings.usersAsync()) {
      const saved = await settings.readAsync(userId);
      for (const [appId, grants] of Object.entries(saved.grants)) {
        if (!grants.includes("schedule")) continue;
        const provider = saved.providers.find(value => value.id === saved.defaultProviderId);
        if (!provider) continue;
        const hash = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
        const associated = fs.existsSync(path.join(host.dataDir, "agent", "associations", hash([userId, appId]) + ".json"));
        const legacy = saved.providers.some(value => fs.existsSync(path.join(host.dataDir, "agent", hash([userId, appId, value.id]))));
        try {
          if (!associated && !legacy && (appId === "platform" || !await applicationConversationExists(host.dataDir, userId, appId))) continue;
          await runtime(userId, appId, provider.id);
        }
        catch { app.log.warn({ userId, appId }, "Agent scheduled work could not be restored"); }
      }
    }
  };
  await restoreSchedules();
  await (host.registerSettings ?? registerAgentSettingsRoutes)(app, {...host, documentAvailability, runtime, changed:async(userId,appId)=>{await runtimes.invalidate(userId,appId);await restoreSchedules(userId);}});
  app.get<{ Querystring: { appId?: string; providerId?: string } }>("/api/agent/sessions", async (req, reply) => {
    try { return { success: true, data: await (await runtime(host.userId(req), req.query.appId, req.query.providerId)).listSessions() }; }
    catch (error) { return reply.status(400).send({ success: false, error: (error as Error).message }); }
  });
  app.get<{ Params: { id: string }; Querystring: { appId?: string; providerId?: string } }>("/api/agent/sessions/:id", async (req, reply) => {
    if (!agentSessionId.test(req.params.id)) return reply.status(400).send({ success: false, error: "Invalid session id" });
    try { return { success: true, data: await (await runtime(host.userId(req), req.query.appId, req.query.providerId)).history(req.params.id) }; }
    catch { return reply.status(404).send({ success: false, error: "Conversation not found" }); }
  });
  app.post<{ Body: { sessionId: string; appId?: string; providerId?: string } }>("/api/agent/cancel", async (req, reply) => {
    if (!req.body || typeof req.body.sessionId !== "string" || !agentSessionId.test(req.body.sessionId)) return reply.status(400).send({ success: false, error: "Invalid session" });
    try { return { success: (await runtime(host.userId(req), req.body.appId, req.body.providerId)).cancel(host.userId(req), req.body.sessionId) }; }
    catch (error) { return reply.status(400).send({ success: false, error: (error as Error).message }); }
  });
  app.get<{ Querystring: { sessionId: string; appId?: string; providerId?: string } }>("/api/agent/events", async (req, reply) => {
    if (typeof req.query.sessionId !== "string" || !agentSessionId.test(req.query.sessionId)) return reply.status(400).send({ success: false, error: "Invalid session" });
    let leased: Awaited<ReturnType<typeof leaseRuntime>>;
    try { leased = await leaseRuntime(host.userId(req), req.query.appId, req.query.providerId, req); }
    catch (error) { return reply.status(400).send({ success: false, error: (error as Error).message }); }
    try {
      if (leased.applicationId !== "platform") {
        try { leased.harness.assertApplicationSession(req.query.sessionId); }
        catch (error) { return reply.code(409).send({ success: false, error: (error as Error).message }); }
      }
      let dispose: () => void;
      try {
        dispose = leased.harness.subscribe(req.query.sessionId, event => {
          if (reply.raw.destroyed) return;
          reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
          if ((event as { type?: string }).type === "connection_closed") reply.raw.end();
        });
      } catch (error) { return reply.status(429).send({ success: false, error: (error as Error).message }); }
      reply.hijack();
      reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      reply.raw.write(": connected\n\n");
      const heartbeat = setInterval(() => { if (!reply.raw.destroyed) reply.raw.write(": heartbeat\n\n"); }, 15_000);
      reply.raw.on("close", () => { clearInterval(heartbeat); dispose(); });
    } finally { leased.release(); }
  });
  app.post<{ Body: { token: string; result: unknown } }>("/api/agent/tool-result", async (req, reply) => {
    if (!req.body || typeof req.body.token !== "string" || !runtimes.forUser<InstanceType<typeof DeepSeekHarness>>(host.userId(req)).some((harness) => harness.result(host.userId(req), req.body.token, req.body.result))) return reply.status(404).send({ success: false, error: "Unknown tool call" });
    return { success: true };
  });
  app.post<{ Body: HarnessInput }>("/api/agent/native-context", async (req, reply) => {
    const input = req.body;
    if (!input || typeof input.sessionId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.sessionId) || typeof input.systemPrompt !== "string" || input.systemPrompt.length > 100000 || !Array.isArray(input.tools) || input.tools.length > 100 || input.tools.some(tool => !tool || typeof tool.name !== "string" || !tool.name || typeof tool.description !== "string" || !tool.parameters || typeof tool.parameters !== "object" || Array.isArray(tool.parameters)) || new Set(input.tools.map(tool => tool.name)).size !== input.tools.length) return reply.code(400).send({ success: false, error: "Invalid application context" });
    let leased: Awaited<ReturnType<typeof leaseRuntime>> | undefined;
    try {
      leased = await leaseRuntime(host.userId(req), input.appId, input.providerId, req);
      const harness = leased.harness;
      const disabled = (await settings.readAsync(host.userId(req))).applications[leased.applicationId]?.disabledTools ?? [];
      await harness.bindNativeApplication(host.userId(req), { ...input, prompt: "", tools: input.tools.filter(tool => !disabled.includes(tool.name)) });
      return { success: true };
    } catch (error) { return reply.code(400).send({ success: false, error: (error as Error).message }); }
    finally { leased?.release(); }
  });
  app.post<{ Body: HarnessInput }>("/api/agent/run", async (req, reply) => {
    const input = req.body;
    if (!input || typeof input.sessionId !== "string" || !agentSessionId.test(input.sessionId) || typeof input.prompt !== "string" || !input.prompt.trim() || typeof input.systemPrompt !== "string" || !Array.isArray(input.tools) || input.tools.length > 100 || input.tools.some((t) => !t || typeof t.name !== "string" || !t.name || typeof t.description !== "string" || !t.parameters || typeof t.parameters !== "object" || Array.isArray(t.parameters)) || new Set(input.tools.map((t) => t.name)).size !== input.tools.length) return reply.status(400).send({ success: false, error: "Invalid agent request" });
    let leased: Awaited<ReturnType<typeof leaseRuntime>>;
    try { leased = await leaseRuntime(host.userId(req), input.appId, input.providerId, req); }
    catch (error) { return reply.status(400).send({ success: false, error: (error as Error).message }); }
    const harness = leased.harness;
    try {
      if (leased.applicationId !== "platform") {
        try { harness.assertApplicationSession(input.sessionId); }
        catch (error) { return reply.code(409).send({ success: false, error: (error as Error).message }); }
        const saved = await settings.readAsync(host.userId(req));
        const preferences = saved.applications[leased.applicationId] ?? { skills: [], disabledTools: [], tools: [] };
        await settings.writeAsync(host.userId(req), { ...saved, applications: { ...saved.applications, [leased.applicationId]: { ...preferences, tools: input.tools.map(({ name, description }) => ({ name, description })) } } });
        input.tools = input.tools.filter((tool) => !preferences.disabledTools.includes(tool.name));
      }
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      reply.hijack();
      reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      reply.raw.on("close", disconnect);
      const emit = (event: unknown) => { if (!reply.raw.destroyed) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`); };
      try { await harness.run(host.userId(req), input, emit, controller.signal); }
      catch (err) { emit({ type: "error", message: err instanceof Error ? err.message : String(err) }); }
      finally { reply.raw.off("close", disconnect); reply.raw.end(); }
    } finally { leased.release(); }
  });
}
