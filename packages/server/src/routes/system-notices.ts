import type { FastifyInstance } from "fastify";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

type Fields = { title: string; message: string; href: string; pinned: boolean };
type Notice = Fields & { id: number; publishedAt: string };
type Store = { nextId: number; notices: Notice[] };
const body = {
  type: "object", required: ["title", "message", "href", "pinned"], additionalProperties: false,
  properties: {
    title: { type: "string", minLength: 1, maxLength: 120 },
    message: { type: "string", maxLength: 4000 },
    href: { type: "string", maxLength: 2048 },
    pinned: { type: "boolean" },
  },
};
const params = { type: "object", required: ["id"], properties: { id: { type: "integer", minimum: 1 } } };

function clean(fields: Fields): Fields | undefined {
  const { pinned } = fields;
  const title = fields.title.trim(), message = fields.message.trim(), href = fields.href.trim();
  if (!title || /[\u0000-\u0020\\]/.test(href)) return;
  if (href && !/^\/(?!\/)/.test(href)) {
    try {
      const url = new URL(href);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    } catch { return; }
  }
  return { title, message, href, pinned };
}

export async function registerSystemNotices(app: FastifyInstance, authenticate: (scope: FastifyInstance) => Promise<void>) {
  const directory = join(app.config.dataDir, "system-notices");
  const file = join(directory, "notices.json");
  async function read(): Promise<Store> {
    try { return JSON.parse(await readFile(file, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { nextId: 1, notices: [] };
    }
  }
  let queued = Promise.resolve();
  function update(change: (store: Store) => boolean) {
    const result = queued.then(async () => {
      const store = await read();
      if (!change(store)) return false;
      const temporary = file + "." + randomUUID();
      await mkdir(directory, { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, JSON.stringify(store), { mode: 0o600, flag: "wx" });
        await rename(temporary, file);
      } finally { await unlink(temporary).catch(() => {}); }
      return true;
    });
    queued = result.then(() => {}, () => {});
    return result;
  }
  const list = async () => (await read()).notices.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.id - a.id);

  app.get("/api/me/system-notices", async (request, reply) => {
    if (!request.visitorId) return reply.code(401).send({ error: "请先登录" });
    return reply.header("Cache-Control", "private, no-store").send({ success: true, data: await list() });
  });

  await app.register(async scope => {
    await authenticate(scope);
    const url = "/api/admin/system-notices";
    scope.get(url, async (_request, reply) => reply.header("Cache-Control", "private, no-store").send({ data: await list() }));
    scope.post<{ Body: Fields }>(url, { schema: { body } }, async (request, reply) => {
      const fields = clean(request.body);
      if (!fields) return reply.code(400).send({ error: "请输入标题及有效的链接地址" });
      if (!await update(store => {
        if (store.notices.length >= 500) return false;
        store.notices.push({ ...fields, id: store.nextId++, publishedAt: new Date().toISOString() });
        return true;
      })) return reply.code(409).send({ error: "已达 500 条通知上限，请先移除旧通知" });
      return reply.code(201).send({ success: true });
    });
    scope.put<{ Body: Fields; Params: { id: number } }>(url + "/:id", { schema: { body, params } }, async (request, reply) => {
      const fields = clean(request.body);
      if (!fields) return reply.code(400).send({ error: "请输入标题及有效的链接地址" });
      const found = await update(store => {
        const notice = store.notices.find(item => item.id === request.params.id);
        if (!notice) return false;
        Object.assign(notice, fields);
        return true;
      });
      return found ? { success: true } : reply.code(404).send({ error: "通知不存在" });
    });
    scope.delete<{ Params: { id: number } }>(url + "/:id", { schema: { params } }, async (request, reply) => {
      const found = await update(store => {
        const index = store.notices.findIndex(item => item.id === request.params.id);
        if (index < 0) return false;
        store.notices.splice(index, 1);
        return true;
      });
      return found ? { success: true } : reply.code(404).send({ error: "通知不存在" });
    });
  });
}
