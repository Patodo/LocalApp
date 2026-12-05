import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import WebSocket from "ws";
import { applicationPageIcon } from "@localapp/dsh-app-platform/shell-routes";
import { resolveAuthSession } from "../lib/auth-sessions.js";
import { findUserById, listAllUsersBasic } from "../lib/meta-sqlite.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";

type RemoteApp = {
  id: string;
  title: string;
  upstream: URL;
  entry: string;
  users: Set<string>;
  allUsers: boolean;
  key: Buffer;
  directoryKeyHash?: Buffer;
};

const lifetimeSeconds = 60;
const requestHeaders = ["accept", "accept-language", "content-type", "content-length", "range", "if-range", "last-event-id", "accept-encoding", "if-none-match", "if-modified-since", "if-match", "if-unmodified-since", "cache-control"];
const responseHeaders = ["content-type", "content-length", "content-encoding", "content-disposition", "content-range", "accept-ranges", "etag", "last-modified", "expires", "age", "date", "content-language", "retry-after"];
function privateCacheControl(upstream: string | undefined): string {
  if (!upstream) return "private";
  if (/(^|,)\s*no-store\s*(,|$)/i.test(upstream)) return upstream;
  const directives = upstream.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(value => value.trim());
  const browserDirectives = directives.filter(value => value && !/^(?:public|private|s-maxage)\b/i.test(value));
  return ["private", ...browserDirectives].join(", ");
}

function connectionTokens(value: string | undefined): Set<string> {
  return new Set((value ?? "").toLowerCase().split(",").map(token => token.trim()));
}

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
const assetPath = /^(?:[\w.-]+\/)*[\w.-]+\.(?:m?js)$/;

function readRegistry(file: string): Map<string, RemoteApp> {
  const entries = JSON.parse(readFileSync(file, "utf8")) as Array<{
    id: string; title: string; upstream: string; entry: string; userIds: string[]; allUsers?: boolean; signingKeyFile: string; directoryKeyFile?: string;
  }>;
  if (!Array.isArray(entries)) throw new Error("Remote application registry must be an array");
  const registry = new Map<string, RemoteApp>();
  for (const entry of entries) {
    const upstream = new URL(entry.upstream);
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(entry.id) || registry.has(entry.id)
      || typeof entry.title !== "string" || !entry.title.trim()
      || !assetPath.test(entry.entry) || entry.entry.split("/").some(part => part === ".." || part === ".")
      || !["http:", "https:"].includes(upstream.protocol) || upstream.username || upstream.password || upstream.search || upstream.hash
      || (entry.allUsers !== undefined && typeof entry.allUsers !== "boolean")
      || !Array.isArray(entry.userIds) || !entry.userIds.every(id => typeof id === "string" && id.length > 0)) {
      throw new Error("Invalid LocalApp remote application registration");
    }
    upstream.pathname = upstream.pathname.replace(/\/?$/, "/");
    const key = Buffer.from(readFileSync(entry.signingKeyFile, "utf8").trim(), "base64url");
    if (key.length < 32) throw new Error("Remote application signing key must contain at least 32 random bytes");
    let directoryKeyHash: Buffer | undefined;
    if (entry.directoryKeyFile) {
      const directoryKey = readFileSync(entry.directoryKeyFile, "utf8").trim();
      const bytes = Buffer.from(directoryKey, "base64url");
      if (!/^[\w-]+$/.test(directoryKey) || bytes.length < 32 || bytes.equals(key)) {
        throw new Error("Remote application directory key must be separate from the signing key");
      }
      directoryKeyHash = createHash("sha256").update(directoryKey).digest();
    }
    registry.set(entry.id, { id: entry.id, title: entry.title, upstream, entry: entry.entry, users: new Set(entry.userIds), allUsers: entry.allUsers === true, key, directoryKeyHash });
  }
  return registry;
}

async function browserUser(request: FastifyRequest, app: RemoteApp, postgres?: PostgresAuthStore) {
  const token = request.cookies.token;
  const session = token && (postgres ? await postgres.resolveAuthSession(token) : resolveAuthSession(token));
  if (!session || (!app.allUsers && !app.users.has(session.userId))) return null;
  return (postgres ? await postgres.findUserById(session.userId) : findUserById(session.userId)) ?? null;
}

function assertion(app: RemoteApp, user: NonNullable<Awaited<ReturnType<typeof browserUser>>>, method: string, target: URL) {
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    iss: "localapp", aud: app.id, sub: user.id, username: user.name,
    displayName: user.displayName ?? user.name, method, path: target.pathname + target.search, iat: now, exp: now + lifetimeSeconds, jti: randomUUID(),
  })).toString("base64url");
  return payload + "." + createHmac("sha256", app.key).update(payload).digest("base64url");
}

function targetUrl(request: FastifyRequest, app: RemoteApp) {
  const prefix = `/remote/${app.id}/proxy/`;
  if (!request.url.startsWith(prefix)) return null;
  const relative = request.url.slice(prefix.length);
  const [pathname] = relative.split("?", 1);
  try {
    const decoded = decodeURIComponent(pathname);
    if (decoded.startsWith("/") || /[\\%\u0000-\u0020]/.test(decoded)
      || /%2f/i.test(pathname) || decoded.split("/").some(part => part === "." || part === "..")) return null;
    const target = new URL(relative, app.upstream);
    return target.origin === app.upstream.origin && target.pathname.startsWith(app.upstream.pathname) ? target : null;
  } catch {
    return null;
  }
}

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function shell(app: RemoteApp) {
  const base = `/remote/${app.id}/proxy/`;
  const options = JSON.stringify({ baseUrl: base, directoryUrl: `/remote/${app.id}/users` });
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(app.title)}</title><link rel="stylesheet" href="/home/remote-app-guide.css"><link rel="stylesheet" href="/home/app-switcher.css"><link rel="icon" href="data:image/svg+xml,${escapeHtml(encodeURIComponent(applicationPageIcon(app.title)))}" type="image/svg+xml">
<style>body{margin:0;font:14px system-ui,sans-serif}#localapp-titlebar{user-select:none;-webkit-user-select:none;display:flex;align-items:center;gap:16px;height:48px;padding:0 16px;border-bottom:3px solid;border-image:linear-gradient(90deg,#6366f1,#d946ef,#fb923c) 1}#localapp-title-notice{min-width:0;flex:1;text-align:center}#localapp-title-notice .notice-trigger{display:inline-block;box-sizing:border-box;max-width:100%;padding:5px 10px;border:1px solid currentColor;border-radius:6px;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle;cursor:pointer;user-select:none;-webkit-user-select:none}#localapp-title-notice .notice-full{box-sizing:border-box;margin:56px auto 0;width:min(24rem,calc(100vw - 24px));padding:16px;border:1px solid #d4d4d4;border-radius:16px;background:Canvas;color:CanvasText;text-align:left;box-shadow:0 4px 16px #0002}#localapp-title-notice:has(.notice-full:popover-open) .notice-trigger{opacity:0;pointer-events:none}#localapp-title-notice .notice-full p{user-select:text;-webkit-user-select:text;max-height:40vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}#localapp-title-notice .notice-actions{display:flex;gap:8px}#localapp-title-notice [data-level=info]{color:#075985;background:#f0f9ff}#localapp-title-notice [data-level=success]{color:#065f46;background:#ecfdf5}#localapp-title-notice [data-level=warning]{color:#92400e;background:#fffbeb}#localapp-title-notice [data-level=error]{color:#b91c1c;background:#fef2f2}#remote-app{height:calc(100dvh - 51px);overflow:auto}</style>
<div class="localapp-titlebar-shell"><div class="localapp-titlebar-track"><div class="localapp-titlebar-row"><header id="localapp-titlebar" data-localapp-notice-ribbon><a href="/">LocalApp</a><button type="button" data-localapp-switcher-trigger aria-expanded="false" aria-controls="localapp-app-switcher"><span class="localapp-remote-app-icon" aria-hidden="true"><img src="/home/localapp-icon.svg" alt=""><img data-upstream-icon hidden alt=""></span>${escapeHtml(app.title)}</button><div id="localapp-title-notice"></div><div id="remote-app-guide-slot" hidden></div></header></div></div>
<button type="button" class="localapp-titlebar-toggle" data-localapp-titlebar-toggle aria-label="收起应用顶栏" aria-expanded="true" aria-controls="localapp-titlebar"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg></button></div>
<div id="localapp-remote-app-area"><main id="remote-app"><p role="status">正在加载应用…</p></main>
<aside id="localapp-app-switcher" class="localapp-app-switcher" data-open="false" aria-label="应用切换画布" aria-hidden="true" inert>
<button class="localapp-switcher-close" type="button" data-close-switcher aria-label="关闭应用切换"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg></button>
</aside></div>
<script type="module">
import { animateTitleNoticeLiquid, stopTitleNoticeLiquid } from "/home/title-notice-liquid.mjs";
import { mountRemoteAppGuides } from "/home/remote-app-guide.mjs";
const switcher = document.getElementById("localapp-app-switcher");
const switcherTrigger = document.querySelector("[data-localapp-switcher-trigger]");
let switcherFrame;
function setSwitcher(open) {
  if (open && !switcherFrame) {
    switcherFrame = document.createElement("iframe");
    switcherFrame.title = "个人首页画布";
    switcherFrame.addEventListener("load", () => switcherFrame.contentDocument?.addEventListener("keydown", switcherEscape));
    switcherFrame.src = ${JSON.stringify("/app-switcher?" + new URLSearchParams({ remote: app.id, title: app.title }))};
    switcher.append(switcherFrame);
  }
  switcher.dataset.open = String(open);
  switcher.inert = !open;
  switcher.setAttribute("aria-hidden", String(!open));
  switcherTrigger.setAttribute("aria-expanded", String(open));
  if (!open) switcherTrigger.focus();
}
function switcherEscape(event) {
  if (event.key === "Escape" && !event.defaultPrevented && switcher.dataset.open === "true") {
    event.preventDefault();
    setSwitcher(false);
  }
}
switcherTrigger.addEventListener("click", () => setSwitcher(switcher.dataset.open !== "true"));
switcher.querySelector("[data-close-switcher]").addEventListener("click", () => setSwitcher(false));
document.addEventListener("keydown", switcherEscape, true);
const root = document.getElementById("remote-app");
const guides = mountRemoteAppGuides(root, document.getElementById("remote-app-guide-slot"));
const titlebar = document.getElementById("localapp-titlebar");
const titlebarToggle = document.querySelector("[data-localapp-titlebar-toggle]");
titlebarToggle.addEventListener("click", () => {
  const collapsed = !titlebar.inert;
  if (collapsed) {
    if (switcher.dataset.open === "true") setSwitcher(false);
    guides.stop();
    titlebar.querySelectorAll(":popover-open").forEach(popover => popover.hidePopover());
  }
  titlebar.inert = collapsed;
  titlebar.closest(".localapp-titlebar-shell").dataset.collapsed = String(collapsed);
  document.body.toggleAttribute("data-localapp-titlebar-collapsed", collapsed);
  titlebarToggle.setAttribute("aria-expanded", String(!collapsed));
  titlebarToggle.setAttribute("aria-label", collapsed ? "展开应用顶栏" : "收起应用顶栏");
  titlebarToggle.focus();
});
const options = ${options};
const upstreamIcon = switcherTrigger.querySelector("[data-upstream-icon]");
upstreamIcon.addEventListener("load", () => {
  upstreamIcon.hidden = false;
  document.querySelector('link[rel="icon"]').href = upstreamIcon.src;
});
upstreamIcon.src = options.baseUrl + "app-icon.svg";
options.baseUrl = new URL(options.baseUrl, location.origin).href;
options.apiBaseUrl = options.baseUrl;
const ws = new URL(options.baseUrl);
ws.protocol = location.protocol === "https:" ? "wss:" : "ws:";
options.wsBaseUrl = ws.href;
const noticeSlot = document.getElementById("localapp-title-notice");
let noticeTimeout;
function notify({ message, level = "info" } = {}) {
  if (typeof message !== "string" || !message.trim() || message.trim().length > 500 ||
      !["info", "success", "warning", "error"].includes(level)) {
    throw new Error("通知需要 1–500 字的消息和有效的级别");
  }
  message = message.trim();
  const current = noticeSlot.firstElementChild;
  if (current?.dataset.message === message && current.dataset.level === level) return { success: true };
  clearTimeout(noticeTimeout);
  const notice = document.createElement("button");
  notice.type = "button";
  notice.className = "notice-trigger";
  notice.dataset.level = level;
  notice.dataset.message = message;
  notice.textContent = message + " ▾";
  const panel = document.createElement("div");
  panel.id = "localapp-notice-full";
  panel.className = "notice-full";
  panel.popover = "auto";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "通知全文");
  notice.setAttribute("popovertarget", panel.id);
  const body = document.createElement("p");
  body.textContent = message;
  const actions = document.createElement("div");
  actions.className = "notice-actions";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "复制";
  copy.onclick = async () => {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(message);
      else {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(body);
        selection.removeAllRanges();
        selection.addRange(range);
        if (!document.execCommand("copy")) throw new Error("Copy failed");
        selection.removeAllRanges();
      }
      copy.textContent = "已复制";
    } catch {
      copy.textContent = "复制失败";
    }
  };
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "关闭通知";
  close.onclick = () => noticeSlot.replaceChildren();
  actions.append(copy, close);
  panel.append(body, actions);
  const schedule = () => {
    clearTimeout(noticeTimeout);
    if (notice.isConnected && !panel.matches(":popover-open")) {
      noticeTimeout = setTimeout(() => noticeSlot.replaceChildren(), level === "error" ? 8000 : 5000);
    }
  };
  panel.addEventListener("beforetoggle", (event) => {
    if (event.newState === "open") clearTimeout(noticeTimeout);
  });
  panel.addEventListener("toggle", () => {
    schedule();
    if (panel.matches(":popover-open")) animateTitleNoticeLiquid(notice, panel, [body, actions], level);
    else stopTitleNoticeLiquid(panel);
  });
  noticeSlot.replaceChildren(notice, panel);
  schedule();
  return { success: true };
}
options.notify = async (payload) => notify(payload);
options.guides = {
  register: async (guide) => guides.register(guide),
  unregister: async (id) => guides.unregister(id),
  onStep: guides.onStep,
};
window.addEventListener("localapp:platform_request", (event) => {
  const request = event.detail;
  if (request?.type !== "localapp:platform_request" || !["notify", "guides.register", "guides.unregister"].includes(request.capability) || typeof request.id !== "string") return;
  event.preventDefault();
  let response;
  try {
    const result = request.capability === "guides.register" ? guides.register(request.payload)
      : request.capability === "guides.unregister" ? guides.unregister(request.payload?.id)
      : notify(request.payload ?? {});
    response = { ok: true, result };
  } catch (error) {
    response = { ok: false, error: error.message };
  }
  window.dispatchEvent(new MessageEvent("message", {
    origin: location.origin,
    data: { type: "localapp:platform_response", id: request.id, ...response },
  }));
});
let dispose, disposed = false;
async function mount() {
  try {
    const entry = await import(${JSON.stringify(base + app.entry)});
    root.replaceChildren();
    dispose = await entry.mount(root, options);
    if (disposed && typeof dispose === "function") dispose();
  } catch {
    root.textContent = "远程应用加载失败，请刷新后重试。";
  }
}
window.addEventListener("pagehide", event => { if (!event.persisted) { disposed = true; try { if (typeof dispose === "function") dispose(); } finally { guides.dispose(); } } });
void mount();
</script></html>`;
}

export async function registerRemoteApps(server: FastifyInstance, file: string, postgres?: PostgresAuthStore) {
  const registry = readRegistry(file);
  await server.register(async app => {
    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", (_req, stream, done) => done(null, stream));
    const sockets = new Set<WebSocket>();
    const identify = (request: FastifyRequest, remote: RemoteApp) => browserUser(request, remote, postgres);
    function recheck(req: FastifyRequest, remote: RemoteApp, deny: () => void) {
      let pending = false;
      return setInterval(() => {
        if (pending) return;
        pending = true;
        void identify(req, remote).then(user => { if (!user) deny(); }, deny)
          .finally(() => { pending = false; });
      }, 5000);
    }
    app.addHook("preClose", async () => { for (const socket of sockets) socket.terminate(); });

    function find(request: FastifyRequest) {
      return registry.get((request.params as { appId: string }).appId);
    }
    function sameOrigin(request: FastifyRequest) {
      if (request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin") return false;
      const origin = request.headers.origin;
      if (typeof origin !== "string") return false;
      try { const parsed = new URL(origin); return /^(https?):$/.test(parsed.protocol) && parsed.host === request.headers.host; } catch { return false; }
    }
    app.get("/remote/:appId", async (req, reply) => {
      const remote = find(req);
      if (!remote) return reply.code(404).send();
      if (!await identify(req, remote)) return reply.code(403).type("text/html").send('<p>请登录 LocalApp 并确认你有此应用的访问权限。</p><a href="/">返回 LocalApp</a>');
      return reply.header("cache-control", "no-store").type("text/html").send(shell(remote));
    });
    app.get("/remote/:appId/users", async (req, reply) => {
      const remote = find(req);
      const bearer = req.headers.authorization?.match(/^Bearer ([\w-]+)$/i)?.[1];
      const directoryAccess = remote?.directoryKeyHash && bearer
        && timingSafeEqual(createHash("sha256").update(bearer).digest(), remote.directoryKeyHash);
      if (!remote || (!directoryAccess && !await identify(req, remote))) return reply.code(403).send();
      const users = postgres ? await postgres.listAllUsersBasic() : listAllUsersBasic();
      return reply.header("cache-control", "no-store").send({
        users: users.filter(user => remote.allUsers || remote.users.has(user.id)).map(user => ({
          id: user.id, username: user.name, displayName: user.displayName ?? user.name,
        })),
      });
    });

    async function proxy(req: FastifyRequest, reply: FastifyReply) {
      const remote = find(req);
      const user = remote && await identify(req, remote);
      const target = remote && targetUrl(req, remote);
      if (!remote || !user) return reply.code(403).send();
      if (!target) return reply.code(400).send();
      if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) return reply.code(403).send();
      const headers: Record<string, string> = { "x-localapp-identity": assertion(remote, user, req.method, target) };
      const requestConnection = connectionTokens(req.headers.connection);
      for (const name of requestHeaders) {
        if (requestConnection.has(name)) continue;
        const value = req.headers[name];
        if (typeof value === "string") headers[name] = value;
      }
      const transport = target.protocol === "https:" ? httpsRequest : httpRequest;
      try {
        const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
          const outgoing = transport(target, { method: req.method, headers }, resolve);
          outgoing.once("error", reject);
          const check = recheck(req, remote, () => outgoing.destroy());
          reply.raw.once("close", () => {
            clearInterval(check);
            outgoing.destroy();
          });
          if (req.body instanceof Readable) {
            req.body.once("error", error => outgoing.destroy(error));
            req.body.pipe(outgoing);
          } else outgoing.end();
        });
        reply.header("content-security-policy", "sandbox");
        const status = response.statusCode ?? 502;
        const location = response.headers.location;
        if (location) {
          const destination = new URL(location, target);
          if (destination.origin === remote.upstream.origin && destination.pathname.startsWith(remote.upstream.pathname)) {
            reply.header("location", `/remote/${remote.id}/proxy/${destination.pathname.slice(remote.upstream.pathname.length)}${destination.search}${destination.hash}`);
          } else if (destination.protocol === "https:" || destination.protocol === "http:") {
            reply.header("location", destination.href);
          }
        }
        const responseConnection = connectionTokens(response.headers.connection);
        for (const name of responseHeaders) {
          if (responseConnection.has(name)) continue;
          const value = response.headers[name];
          if (typeof value === "string") reply.header(name, value);
        }
        const vary = new Set([
          ...(response.headers.vary ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean),
          "accept-encoding", "cookie",
        ]);
        reply.header("vary", vary.has("*") ? "*" : [...vary].join(", "));
        if (response.headers["cache-control"] || status !== 304) {
          reply.header("cache-control", privateCacheControl(response.headers["cache-control"]));
        }
        return reply.code(status).header("x-accel-buffering", "no")
          .header("x-content-type-options", "nosniff").send(response);
      } catch {
        return reply.code(502).send({ error: "Remote application unavailable" });
      }
    }

    app.route({
      method: "GET",
      exposeHeadRoute: false,
      url: "/remote/:appId/proxy/*",
      handler: proxy,
      async wsHandler(connection, req) {
        const remote = find(req);
        const target = remote && targetUrl(req, remote);
        const client = connection.socket;
        if (!remote || !target || !sameOrigin(req)) { client.close(1008); return; }
        sockets.add(client);
        client.once("close", () => sockets.delete(client));
        client.on("error", () => client.terminate());
        client.pause();
        const user = await identify(req, remote).catch(() => null);
        if (!user || client.readyState !== WebSocket.OPEN) {
          client.resume();
          client.close(1008);
          return;
        }
        target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
        const upstream = new WebSocket(target, {
          headers: { "x-localapp-identity": assertion(remote, user, "GET", target) },
          handshakeTimeout: 10000,
          maxPayload: 8 * 1024 * 1024,
        });
        upstream.once("open", () => client.resume());
        sockets.add(upstream);
        const timer = recheck(req, remote, () => client.close(1008));
        client.on("close", () => {
          clearInterval(timer);
          upstream.terminate();
        });
        upstream.on("close", () => { sockets.delete(upstream); client.close(); });
        upstream.on("error", () => client.close(1011));
        client.on("error", () => upstream.terminate());
        client.on("message", (data, binary) => {
          if (upstream.readyState === WebSocket.OPEN && upstream.bufferedAmount < 8 * 1024 * 1024) upstream.send(data, { binary });
          else client.close(1013);
        });
        upstream.on("message", (data, binary) => {
          if (client.readyState === WebSocket.OPEN && client.bufferedAmount < 8 * 1024 * 1024) client.send(data, { binary });
          else upstream.terminate();
        });
      },
    });
    app.route({ method: methods.filter(method => method !== "GET"), url: "/remote/:appId/proxy/*", handler: proxy });
  });
}
