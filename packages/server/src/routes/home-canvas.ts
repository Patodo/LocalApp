import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { rasterImageType } from "../lib/raster-image.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const fingerprint = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const kinds = ["app", "title", "image", "text", "recent", "favorites", "create", "market", "develop", "manage", "welcome", "launch", "my-apps", "home-recent", "home-favorites", "home-footer", "system-notices", "inbox"];

const tileList = {
  type: "array", maxItems: 200, items: {
    type: "object", additionalProperties: false, required: ["id", "kind", "x", "y"],
    properties: {
      id: { type: "string", minLength: 1, maxLength: 160 },
      kind: { type: "string", enum: kinds },
      x: { type: "number", minimum: -100000, maximum: 100000 },
      y: { type: "number", minimum: -100000, maximum: 100000 },
      width: { type: "number", minimum: 48, maximum: 1600 },
      height: { type: "number", minimum: 48, maximum: 1600 },
      rotation: { type: "number", minimum: -180, maximum: 180 },
      imageUrl: { type: "string", maxLength: 2048 },
      title: { type: "string", maxLength: 120 },
      remote: { type: "boolean" },
      owner: { type: "string", pattern: "^[^/\\\\?#]+$", maxLength: 160 },
      name: { type: "string", pattern: "^[^/\\\\?#]+$", maxLength: 160 },
    },
  },
};

export async function homeCanvasRoutes(app: FastifyInstance) {
  const directory = join(app.config.dataDir, "home-layouts");
  const filename = (userId: string) => join(directory, fingerprint(userId) + ".json");

  const files = (userId: string) => join(directory, "images", fingerprint(userId));
  const imagePath = (userId: string, tileId: string) => join(files(userId), fingerprint(tileId));
  const route = "/api/me/home-canvas/images/:tileId";
  const params = { type: "object", required: ["tileId"], properties: { tileId: { type: "string", minLength: 1, maxLength: 160 } } };

  app.get<{ Params: { tileId: string } }>(route, { schema: { params } }, async (request, reply) => {
    if (!request.visitorId) return reply.code(401).send();
    return serveCanvasImage(imagePath(request.visitorId, request.params.tileId), reply);
  });

  app.post<{ Params: { tileId: string } }>(route, { schema: { params } }, async (request, reply) => {
    const userId = request.visitorId;
    if (!userId) return reply.code(401).send({ error: "请先登录" });
    if (request.headers["x-localapp-home-user"] !== userId) return reply.code(409).send({ error: "登录账户已变更，请刷新首页" });
    const { tileId } = request.params;
    const layout = await readFile(filename(userId), "utf8").then(text => JSON.parse(text)).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const tiles = Array.isArray(layout) ? layout : layout?.tiles;
    if (!tiles?.some((tile: { id: string; kind: string }) => tile.id === tileId && tile.kind === "image")) {
      return reply.code(404).send({ error: "图片组件不存在" });
    }
    const bytes = await readImageUpload(request, reply);
    if (!bytes) return;

    const target = imagePath(userId, tileId);
    await mkdir(files(userId), { recursive: true, mode: 0o700 });
    await atomicWrite(target, bytes);
    const url = `/api/me/home-canvas/images/${encodeURIComponent(tileId)}?v=${fingerprint(bytes)}`;
    return { success: true, data: { url } };
  });

  const backgroundRoute = "/api/me/home-canvas/background";
  const backgroundPath = (userId: string) => join(files(userId), "background");
  app.get(backgroundRoute, async (request, reply) => {
    if (!request.visitorId) return reply.code(401).send();
    return serveCanvasImage(backgroundPath(request.visitorId), reply);
  });
  app.post(backgroundRoute, async (request, reply) => {
    const userId = request.visitorId;
    if (!userId) return reply.code(401).send({ error: "请先登录" });
    if (request.headers["x-localapp-home-user"] !== userId) return reply.code(409).send({ error: "登录账户已变更，请刷新首页" });
    const bytes = await readImageUpload(request, reply);
    if (!bytes) return;
    await mkdir(files(userId), { recursive: true, mode: 0o700 });
    await atomicWrite(backgroundPath(userId), bytes);
    return { success: true, data: { revision: fingerprint(bytes) } };
  });

  app.get("/api/me/home-canvas", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!request.visitorId) return reply.code(401).send({ success: false, error: "请先登录" });
    try {
      return { success: true, data: JSON.parse(await readFile(filename(request.visitorId), "utf8")) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { success: true, data: null };
    }
  });
  app.put("/api/me/home-canvas", {
    bodyLimit: 1024 * 1024,
    schema: { body: { anyOf: [tileList, {
      type: "object", required: ["tiles", "background"], additionalProperties: false,
      properties: { tiles: tileList, system: { type: "boolean" },
        customBackground: {
          type: "object", required: ["width", "revision"], additionalProperties: false,
          properties: { width: { type: "integer", minimum: 1, maximum: 65535 }, revision: { type: "string", pattern: "^[a-f0-9]{64}$" } },
        },
        background: { enum: ["canvas", "white", "paper", "sand", "mist", "slate", "grid", "weave", "diagonal", "magical", "ribbon-cat", "robot-cat", "manga", "custom"] } },
    }] } },
  }, async (request, reply) => {
    if (!request.visitorId) return reply.code(401).send({ success: false, error: "请先登录" });
    if (request.headers["x-localapp-home-user"] !== request.visitorId) {
      return reply.code(409).send({ success: false, error: "登录账户已变更，请刷新首页" });
    }
    type Tile = { id: string; kind: string; owner?: string; name?: string };
    const layout = request.body as Tile[] | { tiles: Tile[]; background: string };
    const tiles = Array.isArray(layout) ? layout : layout.tiles;
    if (new Set(tiles.map(tile => tile.id)).size !== tiles.length ||
        tiles.some(tile => tile.kind === "app" && [tile.owner, tile.name].some(part => !part || part === "." || part === ".."))) {
      return reply.code(400).send({ success: false, error: "首页卡片无效" });
    }
    const target = filename(request.visitorId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await atomicWrite(target, JSON.stringify(layout));
    return { success: true };
  });
}


async function serveCanvasImage(target: string, reply: FastifyReply) {
  try {
    const bytes = await readFile(target);
    const mime = rasterImageType(bytes);
    if (!mime) return reply.code(404).send();
    return reply.header("Cache-Control", "private, no-cache")
      .header("X-Content-Type-Options", "nosniff").type(mime).send(bytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return reply.code(404).send();
    throw error;
  }
}

async function readImageUpload(request: FastifyRequest, reply: FastifyReply): Promise<Buffer | undefined> {
  let bytes: Buffer;
  try {
    const file = request.isMultipart() ? await request.file({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }) : undefined;
    if (!file) { reply.code(400).send({ error: "请选择图片文件" }); return; }
    bytes = await file.toBuffer();
    if (file.file.truncated) { reply.code(413).send({ error: "图片不能超过 5 MB" }); return; }
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 413) { reply.code(413).send({ error: "图片不能超过 5 MB" }); return; }
    throw error;
  }
  if (!rasterImageType(bytes)) { reply.code(415).send({ error: "请选择 PNG、JPEG 或 WebP 图片" }); return; }
  return bytes;
}

async function atomicWrite(target: string, content: string | Buffer) {
  const temporary = target + "." + randomUUID();
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
