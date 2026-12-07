import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkPageAccessAsync } from "@localapp/app-foundation/access-control";
import { applicationPageIcon } from "@localapp/dsh-app-platform/shell-routes";
import { resolveApplicationSettingsAccess } from "@localapp/dsh-app-platform/settings-routes";
import { rasterImageType } from "../lib/raster-image.js";
import { getPageDir, readPageMeta } from "@localapp/app-foundation/page-storage";

const MAX_ICON_BYTES = 1024 * 1024;
type Source = "platform" | "application";
type IconSettings = { preferred: Source; upload?: { mime: string; bytes: string } };
type App = { owner: string; name: string };

function validPart(value: string) {
  return value !== "." && value !== ".." && /^[^/\\%?#\u0000-\u001f]+$/.test(value);
}

export async function appIconRoutes(app: FastifyInstance) {
  const dataDir = app.config.dataDir;
  const fileFor = ({ owner, name }: App) => join(getPageDir(dataDir, owner, name), ".platform-icon.json");
  const read = async (source: App): Promise<IconSettings> => {
    try {
      return JSON.parse(await readFile(fileFor(source), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { preferred: "platform" };
    }
  };
  const packaged = async ({ owner, name }: App, version: number) =>
    (await stat(join(getPageDir(dataDir, owner, name), "versions", `v${version}`, "app-icon.svg")).catch(() => undefined))?.isFile() ?? false;
  const metaFor = ({ owner, name }: App) =>
    validPart(owner) && validPart(name) ? readPageMeta(dataDir, owner, name) : null;
  const writes = new Map<string, Promise<unknown>>();
  async function revise(source: App, change: (settings: IconSettings) => IconSettings) {
    const file = fileFor(source);
    const previous = writes.get(file);
    const next = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      const temporary = file + "." + randomUUID();
      try {
        if (!metaFor(source)) throw new Error("应用不存在");
        await writeFile(temporary, JSON.stringify(change(await read(source))), { mode: 0o600, flag: "wx" });
        await rename(temporary, file);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    });
    writes.set(file, next);
    try { await next; } finally { if (writes.get(file) === next) writes.delete(file); }
  }

  app.get<{ Params: App; Querystring: { source?: string; fallback?: string } }>("/api/app-icons/:owner/:name", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store").header("X-Content-Type-Options", "nosniff");
    const target = request.params;
    const meta = metaFor(target);
    if (!meta || !await checkPageAccessAsync(meta.pageAccess, request.visitorId, meta.userId)) return reply.code(404).send();
    const settings = await read(target);
    const source = request.query.source;
    if (source !== "application" && settings.upload && (source === "platform" || settings.preferred === "platform" || !await packaged(target, meta.currentVersion))) {
      return reply.type(settings.upload.mime).send(Buffer.from(settings.upload.bytes, "base64"));
    }
    if (source !== "platform" && await packaged(target, meta.currentVersion)) {
      return reply.redirect(`/serve/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}/app-icon.svg`);
    }
    if (request.query.fallback === "1" && !source) {
      return reply.type("image/svg+xml").send(applicationPageIcon(target.name, target.owner));
    }
    return reply.code(404).send();
  });

  const settingsHost = { dataDir, visitorId: (request: import("fastify").FastifyRequest) => request.visitorId };
  const settingsRoute = "/api/me/pages/:name/icon";
  app.get<{ Params: { name: string } }>(settingsRoute, async (request, reply) => {
    const access = resolveApplicationSettingsAccess(settingsHost, request, reply, true);
    if (!access) return;
    const target = { owner: access.meta.userId, name: access.meta.name };
    const meta = access.meta;
    const settings = await read(target);
    const hasApplication = await packaged(target, meta.currentVersion);
    return reply.header("Cache-Control", "no-store").send({ data: {
      preferred: settings.preferred, hasPlatform: !!settings.upload, hasApplication,
    } });
  });

  app.post<{ Params: { name: string } }>(settingsRoute, async (request, reply) => {
    const access = resolveApplicationSettingsAccess(settingsHost, request, reply, true);
    if (!access) return;
    const target = { owner: access.meta.userId, name: access.meta.name };
    let bytes: Buffer;
    try {
      const file = request.isMultipart() ? await request.file({ limits: { fileSize: MAX_ICON_BYTES, files: 1 } }) : undefined;
      if (!file) return reply.code(400).send({ error: "请选择图标文件" });
      bytes = await file.toBuffer();
      if (file.file.truncated) return reply.code(413).send({ error: "图标不能超过 1 MB" });
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 413) return reply.code(413).send({ error: "图标不能超过 1 MB" });
      throw error;
    }
    const mime = rasterImageType(bytes);
    if (!mime) return reply.code(415).send({ error: "请上传 PNG、JPEG 或 WebP 图标" });
    await revise(target, settings => ({ ...settings, upload: { mime, bytes: bytes.toString("base64") } }));
    return { success: true };
  });

  app.put<{ Params: { name: string }; Body: { preferred?: unknown } }>(settingsRoute, async (request, reply) => {
    const access = resolveApplicationSettingsAccess(settingsHost, request, reply, true);
    if (!access) return;
    const target = { owner: access.meta.userId, name: access.meta.name };
    const preferred = request.body?.preferred;
    if (preferred !== "platform" && preferred !== "application") return reply.code(400).send({ error: "请选择图标来源" });
    await revise(target, settings => ({ ...settings, preferred }));
    return { success: true };
  });
}
