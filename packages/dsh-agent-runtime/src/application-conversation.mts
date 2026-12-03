import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import Sessions, { SessionId, type SessionEvent, type SessionHeader, type SessionLogOffset } from "@deepseek-ai/dsh-session";
import Persistence from "@deepseek-ai/dsh-session-persistence-jsonl";
import { scheduleDomain } from "@deepseek-ai/dsh-schedule";
import { JsonStorageBackend } from "@deepseek-ai/dsh-storage-json";
import { resolveDeepSeekPlugin } from "./deepseek-plugin.mjs";
import { remapLegacyDirectories } from "./legacy-history.mjs";
import { LegacyHistoryMigrationRequired, userWorkspaceRoot } from "./user-workspace-root.cjs";

const hashName = /^[a-f0-9]{64}$/;
const generationName = /^[a-f0-9-]{36}$/;
const sessionName = /^[A-Za-z0-9_-]{1,128}$/;
const hash = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const pending = new Map<string, Promise<void>>();

export interface ApplicationConversation {
  root: string;
  workspaceRoot: string;
  sessionId: string;
  hasHistory: boolean;
}

interface ConversationState {
  version: 1;
  generation: string;
  sessionId: string;
  legacyRoots: string[];
  workspaceDirectory?: string;
  clearing?: true;
}

export class StaleApplicationConversationError extends Error {
  constructor() {
    super("对话已经清空或切换，请重新打开后重试");
    this.name = "StaleApplicationConversationError";
  }
}

function locations(dataDir: string, userId: string, appId: string) {
  const agentRoot = path.resolve(dataDir, "agent");
  const scope = path.join(agentRoot, "application-conversations", hash([userId, appId]));
  return { agentRoot, scope, generations: path.join(scope, "generations"), stateFile: path.join(scope, "state.json") };
}
type Locations = ReturnType<typeof locations>;

async function statOrMissing(filename: string) {
  try { return await fs.lstat(filename); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function ensureDirectory(filename: string) {
  const stat = await statOrMissing(filename);
  if (stat && !stat.isDirectory()) throw new Error("Invalid application conversation directory");
  return stat;
}

async function readJson(filename: string): Promise<unknown> {
  const stat = await statOrMissing(filename);
  if (!stat) return undefined;
  if (!stat.isFile()) throw new Error("Invalid application conversation file");
  const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
  const file = await fs.open(filename, constants.O_RDONLY | noFollow);
  try { return JSON.parse(await file.readFile("utf8")); }
  finally { await file.close(); }
}

async function syncDirectory(directory: string) {
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { await handle.sync(); }
  finally { await handle.close(); }
}

async function writeJson(filename: string, value: unknown) {
  const temporary = path.join(path.dirname(filename), `state-${randomUUID()}.pending`);
  const file = await fs.open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(value) + "\n");
      await file.sync();
    } finally { await file.close(); }
    await fs.rename(temporary, filename);
    await syncDirectory(path.dirname(filename));
  } finally { await fs.rm(temporary, { force: true }); }
}

async function lockScope<T>(files: Locations, operation: () => Promise<T>) {
  const previous = pending.get(files.scope) ?? Promise.resolve();
  let release!: () => void;
  const tail = previous.then(() => new Promise<void>(resolve => { release = resolve; }));
  pending.set(files.scope, tail);
  await previous;
  try {
    for (const directory of [files.agentRoot, path.dirname(files.scope), files.scope, files.generations]) {
      await ensureDirectory(directory);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await ensureDirectory(directory);
    }
    return await operation();
  } finally {
    release();
    if (pending.get(files.scope) === tail) pending.delete(files.scope);
  }
}

async function readState(files: Locations): Promise<ConversationState | undefined> {
  const value = await readJson(files.stateFile) as Partial<ConversationState> | undefined;
  if (value === undefined) return undefined;
  if (!value || value.version !== 1 || typeof value.generation !== "string" || !generationName.test(value.generation)
    || typeof value.sessionId !== "string" || !sessionName.test(value.sessionId)
    || !Array.isArray(value.legacyRoots) || !value.legacyRoots.every(root => typeof root === "string" && hashName.test(root))
    || (value.workspaceDirectory !== undefined && (typeof value.workspaceDirectory !== "string"
      || !hashName.test(value.workspaceDirectory) || !value.legacyRoots.includes(value.workspaceDirectory)))
    || (value.clearing !== undefined && value.clearing !== true)) {
    throw new Error("Invalid application conversation state");
  }
  return value as ConversationState;
}

async function knownLegacyRoots(files: Locations, userId: string, appId: string, providerIds: readonly string[], previous: string[]) {
  const roots = new Set([...previous, ...providerIds.map(providerId => hash([userId, appId, providerId]))]);
  for (const name of roots) {
    const root = path.join(files.agentRoot, name);
    if (!await ensureDirectory(root)) continue;
    const imported = await readJson(path.join(root, "legacy-import.json")) as { sessions?: unknown[] } | undefined;
    if (!Array.isArray(imported?.sessions)) continue;
    // Imported indexes may refer to providers removed from settings. Rebuild
    // their paths from this exact scope, never trust a stored absolute path.
    for (const item of imported.sessions) {
      const providerId = (item as { providerId?: unknown } | null)?.providerId;
      if (typeof providerId === "string") roots.add(hash([userId, appId, providerId]));
    }
  }
  return [...roots];
}

async function safeTree(directory: string, required = true): Promise<boolean> {
  if (!await ensureDirectory(directory)) {
    if (required) throw new Error("Missing application conversation artifacts");
    return false;
  }
  for (const item of await fs.readdir(directory, { withFileTypes: true })) {
    if (item.isDirectory()) await safeTree(path.join(directory, item.name));
    else if (!item.isFile()) throw new Error("Invalid application conversation artifact");
  }
  return true;
}

async function withPersistence<T>(root: string, run: (context: Context) => Promise<T>) {
  const context = new Context();
  try {
    await context.plugin(resolveDeepSeekPlugin(Sessions));
    await context.plugin(resolveDeepSeekPlugin(Persistence), { root: path.join(root, "sessions"), compression: "none" });
    return await run(context);
  } finally { await context.fiber.dispose(); }
}

interface SavedConversation { root: string; header: SessionHeader; activity: number }

async function latestConversation(files: Locations, roots: string[]): Promise<SavedConversation | undefined> {
  let newest: SavedConversation | undefined;
  for (const name of roots) {
    const root = path.join(files.agentRoot, name);
    if (!await ensureDirectory(root) || !await safeTree(path.join(root, "sessions"), false)) continue;
    await withPersistence(root, async context => {
      for (const { header } of await context.sessionPersistence.list()) {
        if (header.origin === "subagent" || !sessionName.test(header.id)) continue;
        if (header.cwd !== undefined && !inside(path.join(root, "workspace"), header.cwd)) continue;
        try {
          const handle = await context.sessionPersistence.open(header.id, "read");
          try {
            const { events } = await handle.read();
            let activity = -1;
            for (const event of events) {
              if (event.type === "assistant/message" || (event.type === "user/message" && event.data.source.kind === "user")) {
                activity = Math.max(activity, event.time);
              }
            }
            if (activity < 0 || (newest && newest.activity >= activity)) continue;
            newest = { root, header: handle.header, activity };
          } finally { await handle.close(); }
        } catch {
          // A legacy record that cannot be read cannot be resumed. Leave its
          // files intact and look for another ordinary conversation.
        }
      }
    });
  }
  return newest;
}

function inside(directory: string, filename: string) {
  if (!path.isAbsolute(filename)) return false;
  const relative = path.relative(directory, filename);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

async function seedConversation(source: SavedConversation, root: string, workspaceRoot: string) {
  const oldWorkspace = path.join(source.root, "workspace");
  const attachments = path.join(source.root, "attachments");
  if (await safeTree(attachments, false)) {
    await fs.cp(attachments, path.join(root, "attachments"), { recursive: true, force: false, errorOnExist: true });
  }
  await withPersistence(source.root, async input => {
    await withPersistence(root, async target => {
      const copied = new Set<string>();
      const copy = async (header: SessionHeader, events: readonly SessionEvent[], inheritedEventCount: SessionLogOffset) => {
        if (copied.has(header.id)) return;
        copied.add(header.id);
        if (header.parentSession !== undefined) await load(header.parentSession);
        for (const event of events) {
          if (event.type !== "subagent/catalog") continue;
          const child = event.data as { childId: string; mode: string };
          if (child.mode !== "external" && sessionName.test(child.childId)) await load(SessionId(child.childId));
        }
        const relative = header.cwd && inside(oldWorkspace, header.cwd) ? path.relative(oldWorkspace, header.cwd) : "";
        const output = await target.sessionPersistence.create({ ...header, cwd: path.join(workspaceRoot, relative) }, { inheritedEventCount });
        try {
          await output.append(remapLegacyDirectories(events, oldWorkspace, workspaceRoot));
          await output.flush();
        } finally { await output.close(); }
      };
      async function load(id: SessionId) {
        if (copied.has(id)) return;
        const reference = await input.sessionPersistence.stat(id);
        if (!reference) return;
        const handle = await input.sessionPersistence.open(id, "read");
        try { await copy(handle.header, (await handle.read()).events, handle.inheritedEventCount); }
        finally { await handle.close(); }
      }
      await load(source.header.id);
    });
  });
  await seedConversationSchedules(source, root);
}

async function seedConversationSchedules(source: SavedConversation, root: string) {
  const sourceStorage = path.join(source.root, "storage");
  if (!await ensureDirectory(sourceStorage) || !await readJson(path.join(sourceStorage, "schedule.json"))) return;
  const descriptor = { name: scheduleDomain.name, version: scheduleDomain.version, tables: ["tasks"], hasGlobal: false };
  const previous = new JsonStorageBackend(sourceStorage);
  try {
    const { tables } = await (await previous.kv.open(descriptor)).loadAll();
    const tasks = Object.entries(tables.tasks ?? {}).flatMap(([id, raw]) => {
      const value = scheduleDomain.tables.tasks.valueSchema.parse(raw);
      if (value.sessionId !== source.header.id) return [];
      if (id !== value.record.id) throw new Error("Legacy schedule identity mismatch");
      return [[id, value] as const];
    });
    if (!tasks.length) return;
    const destination = new JsonStorageBackend(path.join(root, "storage"));
    try {
      const unit = await destination.kv.open(descriptor);
      for (const [id, value] of tasks) await unit.putRecord("tasks", id, value);
    } finally { await destination.close(); }
  } finally { await previous.close(); }
}

function rootsFor(files: Locations, state: ConversationState) {
  return {
    root: path.join(files.generations, state.generation),
    workspaceRoot: state.workspaceDirectory
      ? path.join(files.agentRoot, state.workspaceDirectory, "workspace")
      : path.join(files.scope, "workspace"),
  };
}

async function eraseWorkspaceReferences(root: string) {
  const storage = path.join(root, "storage");
  if (!await ensureDirectory(storage)) return;
  await fs.rm(path.join(storage, "session_projcache"), { recursive: true, force: true });
  await fs.rm(path.join(storage, "schedule.json"), { force: true });
  const filename = path.join(storage, "workspace.json");
  const stored = await readJson(filename) as { global?: Record<string, unknown> | null; tables?: { workspaces?: Record<string, Record<string, unknown>> } } | undefined;
  if (!stored) return;
  if (stored.global) {
    stored.global.archivedSessionIds = [];
    stored.global.pinnedSessionIds = [];
    delete stored.global.pendingMutation;
  }
  for (const workspace of Object.values(stored.tables?.workspaces ?? {})) workspace.sessionIds = [];
  await writeJson(filename, stored);
}

async function finishClear(files: Locations, state: ConversationState) {
  for (const entry of await fs.readdir(files.generations)) {
    if (generationName.test(entry) && entry !== state.generation) {
      await fs.rm(path.join(files.generations, entry), { recursive: true, force: true });
    }
  }
  for (const name of state.legacyRoots) {
    const root = path.join(files.agentRoot, name);
    if (!await ensureDirectory(root)) continue;
    for (const name of ["sessions", "attachments", "session-search.sqlite", "session-search.sqlite-shm", "session-search.sqlite-wal",
      "session-search.sqlite-journal", "legacy-import.json"]) {
      await fs.rm(path.join(root, name), { recursive: true, force: true });
    }
    const cache = path.join(root, "cache");
    if (await ensureDirectory(cache)) await fs.rm(path.join(cache, "attachments"), { recursive: true, force: true });
    const workspace = path.join(root, "workspace");
    if (await ensureDirectory(workspace)) await fs.rm(path.join(workspace, ".localapp-attachments"), { recursive: true, force: true });
    await eraseWorkspaceReferences(root);
  }
  const { workspaceRoot } = rootsFor(files, state);
  if (await ensureDirectory(workspaceRoot)) await fs.rm(path.join(workspaceRoot, ".localapp-attachments"), { recursive: true, force: true });
  delete state.clearing;
  await writeJson(files.stateFile, state);
}

async function readOrInitialize(files: Locations, dataDir: string, userId: string, appId: string, providerIds: readonly string[]) {
  const previous = await readState(files);
  if (previous) {
    const legacyRoots = await knownLegacyRoots(files, userId, appId, providerIds, previous.legacyRoots);
    if (legacyRoots.length !== previous.legacyRoots.length) {
      previous.legacyRoots = legacyRoots;
      await writeJson(files.stateFile, previous);
    }
    if (previous.clearing) await finishClear(files, previous);
    return previous;
  }
  const preferred = providerIds[0];
  let workspaceDirectory: string | undefined;
  const associations = path.join(files.agentRoot, "associations");
  const existing = await ensureDirectory(associations) && await statOrMissing(path.join(associations, hash([userId, appId]) + ".json"));
  if (existing || preferred !== undefined) {
    try {
      const workspace = userWorkspaceRoot(dataDir, userId, appId, preferred ?? "", [...providerIds]);
      workspaceDirectory = path.basename(workspace);
    } catch (error) {
      // The former full merge is unnecessary here. Keep all legacy provider
      // roots and copy only the conversation selected below.
      if (!(error instanceof LegacyHistoryMigrationRequired)) throw error;
    }
  }
  const legacyRoots = await knownLegacyRoots(files, userId, appId, providerIds, workspaceDirectory ? [workspaceDirectory] : []);
  const selected = await latestConversation(files, legacyRoots);
  if (!workspaceDirectory && selected) workspaceDirectory = path.basename(selected.root);
  const state: ConversationState = {
    version: 1, generation: randomUUID(), sessionId: selected?.header.id ?? `session-${randomUUID()}`, legacyRoots,
    ...(workspaceDirectory ? { workspaceDirectory } : {}),
  };
  if (selected) {
    const { root, workspaceRoot } = rootsFor(files, state);
    await fs.mkdir(root, { mode: 0o700 });
    try {
      await seedConversation(selected, root, workspaceRoot);
      await syncDirectory(files.generations);
    }
    catch (error) { await fs.rm(root, { recursive: true, force: true }); throw error; }
  }
  await writeJson(files.stateFile, state);
  return state;
}

async function resolvePaths(files: Locations, state: ConversationState) {
  const paths = rootsFor(files, state);
  await ensureDirectory(paths.root);
  await ensureDirectory(paths.workspaceRoot);
  return { ...paths, sessionId: state.sessionId };
}

async function describe(files: Locations, state: ConversationState): Promise<ApplicationConversation> {
  const conversation = await resolvePaths(files, state);
  const sessions = await ensureDirectory(path.join(conversation.root, "sessions"));
  const hasHistory = sessions ? await withPersistence(conversation.root, async context =>
    Boolean(await context.sessionPersistence.stat(SessionId(state.sessionId)))) : false;
  return { ...conversation, hasHistory };
}

export function resolveApplicationConversation(dataDir: string, userId: string, appId: string, providerIds: readonly string[]) {
  const files = locations(dataDir, userId, appId);
  return lockScope(files, async () => resolvePaths(files, await readOrInitialize(files, dataDir, userId, appId, providerIds)));
}

export async function applicationConversationExists(dataDir: string, userId: string, appId: string) {
  const files = locations(dataDir, userId, appId);
  for (const directory of [files.agentRoot, path.dirname(files.scope), files.scope]) {
    if (!await ensureDirectory(directory)) return false;
  }
  return Boolean(await readState(files));
}

export function loadApplicationConversation(dataDir: string, userId: string, appId: string, providerIds: readonly string[]) {
  const files = locations(dataDir, userId, appId);
  return lockScope(files, async () => describe(files, await readOrInitialize(files, dataDir, userId, appId, providerIds)));
}

/** The caller must stop the scoped runtime and fence its in-flight writes before clearing storage. */
export function clearApplicationConversation(dataDir: string, userId: string, appId: string, providerIds: readonly string[], expectedSessionId: string) {
  const files = locations(dataDir, userId, appId);
  return lockScope(files, async () => {
    const previous = await readOrInitialize(files, dataDir, userId, appId, providerIds);
    if (previous.sessionId !== expectedSessionId) throw new StaleApplicationConversationError();
    const next: ConversationState = {
      ...previous, generation: randomUUID(), sessionId: `session-${randomUUID()}`, clearing: true,
    };
    // Publish the new identity before erasing. A stopped Server resumes an
    // incomplete erase on next open without ever exposing the old session.
    await writeJson(files.stateFile, next);
    await finishClear(files, next);
    return describe(files, next);
  });
}
