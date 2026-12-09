import type { FastifyInstance, FastifyRequest } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { readPageMeta, getPageDir } from "./page-storage.cjs";
import { removeDirRecursive } from "./file-utils.cjs";
import { closeConnectionsForPage } from "./app-db.cjs";
import { withAppDataMaintenance } from "./app-data-maintenance.cjs";
import { checkPageAccessAsync } from "./access-control.cjs";
import { getAppLifecycleStatus } from "./app-lifecycle.cjs";
export interface OwnApplicationPagesHost {
  dataDir: string;
  visitorId(request: FastifyRequest): string | null | undefined;
  marketAuthors?(): Promise<ReadonlyMap<string, string>>;
  marketVisits?(paths: string[], days: number): Promise<ReadonlyMap<string, number>>;
  deleteAppObjects(owner: string, name: string): Promise<void>;
}

const marketFolders = [
  { id: "engineering", name: "研发协作", keywords: /研发|开发|测试|代码|缺陷|项目|bug|testing|pr-help/i },
  { id: "office", name: "团队办公", keywords: /团队|办公|报销|待办|通知|todo|office|usage/i },
  { id: "knowledge", name: "知识文档", keywords: /知识|文档|文件|wiki|docs|documents/i },
];

function readMarketConfig(): { folders?: { id: string; name: string; apps: string[] }[] } {
  const source = process.env.LOCALAPP_MARKET_LAYOUT;
  if (!source) return {};
  try {
    const value = JSON.parse(source);
    return {
      folders: Array.isArray(value?.folders) ? value.folders.filter((folder: any) =>
        typeof folder?.id === "string" && /^[a-z][a-z0-9-]*$/.test(folder.id) &&
        typeof folder.name === "string" && folder.name.trim() && Array.isArray(folder.apps)) : undefined,
    };
  } catch {
    return {};
  }
}

export async function registerOwnApplicationPages(app: FastifyInstance, host: OwnApplicationPagesHost) {
  const dataDir = () => host.dataDir;
  function requireSession(visitorId: string | null | undefined, reply: any): visitorId is string {
    if (visitorId) return true;
    reply.status(401).send({ success: false, error: "Authentication required" });
    return false;
  }
  app.get<{Querystring:{q?:string;page?:string;limit?:string;folder?:string;discover?:string}}>("/api/market/apps", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const query = (req.query.q ?? "").trim().toLocaleLowerCase();
    const page = Math.max(1, Math.min(Number.parseInt(req.query.page ?? "1", 10) || 1, 100000));
    const limit = Math.max(1, Math.min(Number.parseInt(req.query.limit ?? "24", 10) || 24, 60));
    const visitor = host.visitorId(req);
    const accessibleApps: { userId: string; name: string; description: string; currentVersion: number; updatedAt: string }[] = [];
    if (fs.existsSync(host.dataDir)) for (const owner of fs.readdirSync(host.dataDir, {withFileTypes:true})) {
      if (!owner.isDirectory() || owner.name.startsWith(".")) continue;
      for (const entry of fs.readdirSync(path.join(host.dataDir, owner.name), {withFileTypes:true})) {
        if (!entry.isDirectory()) continue;
        let meta;
        try { meta = readPageMeta(host.dataDir, owner.name, entry.name); } catch { continue; }
        if (!meta || meta.userId !== owner.name || meta.name !== entry.name || meta.currentVersion < 1 || meta.status === "needs-migration-repair" || getAppLifecycleStatus(meta) !== "online" || !await checkPageAccessAsync(meta.pageAccess, visitor, meta.userId)) continue;
        const item = {userId:meta.userId, name:meta.name, description:typeof meta.description === "string" ? meta.description : "", currentVersion:meta.currentVersion, updatedAt:meta.updatedAt ?? ""};
        accessibleApps.push(item);
      }
    }
    const authors = accessibleApps.length ? await host.marketAuthors?.() : undefined;
    const apps = accessibleApps.map(item => ({ ...item, authorName: authors?.get(item.userId) || item.userId }))
      .filter(item => !query || [item.name, item.description, item.userId, item.authorName]
        .some(value => value.toLocaleLowerCase().includes(query)));
    apps.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.userId.localeCompare(b.userId)||a.name.localeCompare(b.name));
    if (!req.query.folder && req.query.discover !== "1") {
      return { success: true, data: { apps: apps.slice((page - 1) * limit, page * limit), total: apps.length, page, limit } };
    }
    const config = readMarketConfig();
    const appKey = (item: (typeof apps)[number]) => `${item.userId}/${item.name}`;
    const folders = config.folders
      ? config.folders.map(folder => ({ id: folder.id, name: folder.name, matches: apps.filter(item => folder.apps.includes(appKey(item))) }))
      : marketFolders.map(folder => ({
        id: folder.id, name: folder.name, matches: apps.filter(item => folder.keywords.test(item.name + " " + item.description)),
      }));
    const selection = req.query.folder ? folders.find(folder => folder.id === req.query.folder)?.matches ?? [] : apps;
    const discover = req.query.discover === "1";
    const visits = discover && apps.length
      ? await host.marketVisits?.(apps.map(item => "/" + appKey(item)), 30)
      : undefined;
    const featured = visits ? apps.flatMap(item => {
      const count = visits.get("/" + appKey(item)) ?? 0;
      return count > 0 ? [{ ...item, visits: count }] : [];
    }).sort((a, b) => b.visits - a.visits).slice(0, 6) : [];
    return { success: true, data: {
      apps: selection.slice((page - 1) * limit, page * limit), total: selection.length, page, limit,
      ...(req.query.discover === "1" && { featured, folders: folders.filter(folder => folder.matches.length).map(folder => ({
        id: folder.id, name: folder.name, total: folder.matches.length, preview: folder.matches.slice(0, 4),
      })) }),
    } };
  });
  // ── Session-auth page routes (/api/me/pages) ──

  // GET /api/me/pages — list current user's apps (session auth)
  app.get("/api/me/pages", async (req, reply) => {
    if (!requireSession(host.visitorId(req), reply)) return;
    const { limit } = req.query as { limit?: string };
    const userDir = path.join(dataDir(), host.visitorId(req)!);
    if (!fs.existsSync(userDir)) return { success: true, data: [] };

    const entries = fs.readdirSync(userDir, { withFileTypes: true });
    const pages = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const meta = readPageMeta(dataDir(), host.visitorId(req)!, entry.name);
      if (meta) {
        pages.push({
          userId: meta.userId,
          name: meta.name,
          description: meta.description,
          currentVersion: meta.currentVersion,
          currentAppVersion: meta.currentAppVersion,
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
          lifecycleStatus: getAppLifecycleStatus(meta),
        });
      }
    }
    if (limit) {
      const n = Math.min(parseInt(limit, 10) || 50, 100);
      return { success: true, data: pages.slice(0, n) };
    }
    return { success: true, data: pages };
  });

  // GET /api/me/pages/:name — get app detail (session auth)
  app.get<{ Params: { name: string } }>("/api/me/pages/:name", async (req, reply) => {
    if (!requireSession(host.visitorId(req), reply)) return;
    const { name } = req.params;
    const meta = readPageMeta(dataDir(), host.visitorId(req)!, name);
    if (!meta) return reply.status(404).send({ success: false, error: "Page not found" });
    return {
      success: true,
      data: {
        name: meta.name,
        userId: meta.userId,
        currentVersion: meta.currentVersion,
        versionCount: meta.versions.length,
        versions: meta.versions,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        lifecycleStatus: getAppLifecycleStatus(meta),
      },
    };
  });

  // DELETE /api/me/pages/:name — delete app (session auth)
  app.delete<{ Params: { name: string } }>("/api/me/pages/:name", async (req, reply) => {
    if (!requireSession(host.visitorId(req), reply)) return;
    const requestedOwner = (req.query as { owner?: unknown }).owner;
    if (requestedOwner !== undefined && requestedOwner !== host.visitorId(req)) {
      return reply.status(403).send({ success: false, error: "Forbidden" });
    }
    const { name } = req.params;
    const meta = readPageMeta(dataDir(), host.visitorId(req)!, name);
    if (!meta) return reply.status(404).send({ success: false, error: "Page not found" });
    if (meta.userId !== host.visitorId(req)!) return reply.status(403).send({ success: false, error: "Forbidden" });
    const pageDir = getPageDir(dataDir(), host.visitorId(req)!, name);
    await withAppDataMaintenance(pageDir, async () => {
      closeConnectionsForPage(pageDir);
      await host.deleteAppObjects(host.visitorId(req)!, name);
      removeDirRecursive(pageDir);
    });
    return { success: true, data: { deleted: true, name } };
  });

  // GET /api/pages/:userId/:name/meta — public page metadata
  app.get<{ Params: { userId: string; name: string } }>("/api/pages/:userId/:name/meta", async (req, reply) => {
    const { userId, name } = req.params;
    const meta = readPageMeta(dataDir(), userId, name);
    if (!meta) return reply.status(404).send({ success: false, error: "Page not found" });
    return {
      success: true,
      data: {
        name: meta.name,
        userId: meta.userId,
        description: meta.description,
        shell: meta.shell,
        notify: meta.notify,
        collaboration: meta.collaboration,
        lifecycleStatus: getAppLifecycleStatus(meta),
      },
    };
  });
}
