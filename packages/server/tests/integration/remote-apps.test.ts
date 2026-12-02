import { createHmac, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import fs from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { buildServer } from "../../src/server.js";
import { createAuthSession } from "../../src/lib/auth-sessions.js";
import { closeMetaDb, findUserByName } from "../../src/lib/meta-sqlite.js";
import { SetupTokenStore } from "../../src/lib/setup-token-store.js";

it.each([false, true])("brokers authenticated remote access with allUsers=%s", async (allUsers) => {
  const dataDir = fs.mkdtempSync(path.resolve("../../tmp/remote-app-"));
  const key = randomBytes(32);
  const token = new SetupTokenStore();
  const readIdentity = (request: import("node:http").IncomingMessage) => {
    const [payload, signature] = String(request.headers["x-localapp-identity"]).split(".");
    expect(signature).toBe(createHmac("sha256", key).update(payload).digest("base64url"));
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers.authorization).toBeUndefined();
    const identity = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(identity).toMatchObject({ iss: "localapp", aud: "fixture", path: request.url, method: request.method });
    expect(identity.exp - identity.iat).toBe(60);
    expect(identity).not.toHaveProperty("role");
    return identity;
  };
  const upstream = createServer(async (request, response) => {
    try {
      const identity = readIdentity(request);
      if (request.url === "/embedded/events") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write("data: first\n\n");
        setTimeout(() => response.end("data: last\n\n"), 100);
      } else if (request.url?.startsWith("/embedded/plugins/??")) {
        response.setHeader("etag", '"fixture-js"');
        response.setHeader("last-modified", "Mon, 01 Jun 2026 00:00:00 GMT");
        response.setHeader("cache-control", "public, max-age=3600");
        response.setHeader("vary", "Accept-Language");
        if (request.headers["if-none-match"] === '"fixture-js"') {
          response.writeHead(304).end();
        } else {
          response.setHeader("content-type", "text/javascript");
          expect(request.headers["accept-encoding"]).toContain("gzip");
          response.setHeader("content-encoding", "gzip");
          response.end(gzipSync("export const plugin = true;"));
        }
      } else if (request.url === "/embedded/entry.mjs") {
        response.setHeader("cache-control", "no-store");
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end("export function mount(element) { element.textContent = 'fixture ready'; return () => element.replaceChildren(); }");
      } else if (request.url === "/embedded/files") {
        response.setHeader("content-type", "application/octet-stream");
        response.setHeader("content-disposition", 'attachment; filename="fixture.bin"');
        request.pipe(response);
      } else {
        response.setHeader("content-type", "application/json");
        response.setHeader("set-cookie", "foreign=blocked");
        response.setHeader("cache-control", "no-store");
        response.end(JSON.stringify(identity));
      }
    } catch { response.writeHead(500).end(); }
  });
  const wsServer = new WebSocketServer({ server: upstream });
  wsServer.on("connection", (socket, request) => {
    try { socket.send(readIdentity(request).sub); } catch { socket.close(1011); }
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("No upstream address");
  const registry = path.join(dataDir, "remote.json");
  const keyPath = path.join(dataDir, "key");
  const directoryKey = randomBytes(32).toString("base64url");
  const directoryKeyFile = path.join(dataDir, "directory-key");
  fs.writeFileSync(directoryKeyFile, directoryKey, { mode: 0o600 });
  fs.writeFileSync(keyPath, key.toString("base64url"), { mode: 0o600 });
  fs.writeFileSync(registry, JSON.stringify([{
    id: "fixture", title: "Remote fixture", allUsers, userIds: ["fixture-owner", "fixture-member"], entry: "entry.mjs",
    upstream: `http://127.0.0.1:${address.port}/embedded/`, signingKeyFile: keyPath, directoryKeyFile,
  }]));
  let app: Awaited<ReturnType<typeof buildServer>> | undefined;
  try {
    app = await buildServer({ env: { DATA_DIR: dataDir, LOCALAPP_REMOTE_APPS_FILE: registry }, setupTokens: token });
    const setup = await app.inject({ method: "POST", url: "/api/setup/initialize",
      payload: { token: token.issue().token, username: "fixture-owner", password: "fixture-test-password" } });
    expect(setup.statusCode).toBe(201);
    const owner = findUserByName("fixture-owner")!;
    const ownerSession = createAuthSession(owner.id);
    const ownerHeaders = { cookie: `token=${ownerSession.token}` };
    const create = async (username: string) => {
      const result = await app!.inject({ method: "POST", url: "/api/admin/users", headers: ownerHeaders, payload: { username } });
      expect(result.statusCode).toBe(200);
      const { id } = result.json().data;
      return { id, cookie: `token=${createAuthSession(id).token}` };
    };
    const member = await create("fixture-member");
    const outsider = await create("fixture-outsider");
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const endpoint = "/remote/fixture";
    const get = (route: string, headers?: Record<string, string>) => fetch(base + endpoint + route, { headers });
    expect((await get("")).status).toBe(403);
    expect((await get("/proxy/api/me", { cookie: outsider.cookie })).status).toBe(allUsers ? 200 : 403);
    const html = await (await get("", ownerHeaders)).text();
    expect(html).toContain('id="remote-app"');
    expect(html).toContain('await entry.mount(root, options)');
    expect(html).not.toContain("<iframe");
    expect((await get("/proxy/entry.mjs", ownerHeaders)).headers.get("content-type")).toContain("javascript");
    if (process.env.LOCALAPP_REMOTE_BROWSER_TEST === "1") {
      const { chromium } = await import("@playwright/test");
      const browser = await chromium.launch({ executablePath: process.env.LOCALAPP_REMOTE_BROWSER_PATH });
      try {
        const context = await browser.newContext();
        await context.addCookies([{ name: "token", value: ownerSession.token, url: base }]);
        const page = await context.newPage();
        await page.goto(base + endpoint);
        await page.getByText("fixture ready").waitFor();
        expect(await page.locator("iframe").count()).toBe(0);
        await page.locator("[data-localapp-switcher-trigger]").click();
        const switcherUrl = new URL((await page.locator("#localapp-app-switcher iframe").getAttribute("src"))!, base);
        expect(switcherUrl.pathname).toBe("/app-switcher");
        expect(switcherUrl.searchParams.get("remote")).toBe(endpoint.split("/").at(-1));
        expect(await page.locator("#remote-app iframe").count()).toBe(0);
        await page.getByRole("button", { name: "关闭应用切换" }).click();
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide")));
        expect(await page.locator("#remote-app").textContent()).toBe("");
      } finally { await browser.close(); }
    }
    expect((await get("/proxy/entry.mjs", ownerHeaders)).headers.get("cache-control")).toBe("no-store");
    const bundle = "/proxy/plugins/??%40fixture/client.js,other/client.js&rev=1";
    const compressed = await get(bundle, ownerHeaders);
    expect(compressed.headers.get("content-encoding")).toBe("gzip");
    expect(compressed.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(compressed.headers.get("vary")).toContain("cookie");
    expect(compressed.headers.get("vary")).toContain("accept-encoding");
    expect(await compressed.text()).toBe("export const plugin = true;");
    const etag = compressed.headers.get("etag")!;
    const rechecked = await get(bundle, { ...ownerHeaders, "if-none-match": etag });
    expect(rechecked.status).toBe(304);
    expect(await rechecked.text()).toBe("");
    expect(rechecked.headers.get("etag")).toBe(etag);
    expect((await get(bundle, { cookie: outsider.cookie, "if-none-match": etag })).status).toBe(allUsers ? 304 : 403);
    const identity = await get("/proxy/api/me?check=1", { ...ownerHeaders, "x-localapp-identity": "forged", authorization: "Bearer foreign" });
    expect(identity.headers.get("set-cookie")).toBeNull();
    expect(identity.headers.get("cache-control")).toBe("no-store");
    expect(await identity.json()).toMatchObject({ sub: owner.id });
    expect(await (await get("/proxy/api/me", { cookie: member.cookie })).json()).toMatchObject({ sub: member.id });
    expect((await (await get("/users", ownerHeaders)).json()).users.map((user: { id: string }) => user.id).sort()).toEqual((allUsers ? [owner.id, member.id, outsider.id] : [owner.id, member.id]).sort());
    const directoryHeaders = { authorization: `Bearer ${directoryKey}` };
    expect((await get("/users", directoryHeaders)).status).toBe(200);
    expect((await get("/proxy/api/me", directoryHeaders)).status).toBe(403);
    const upload = new FormData();
    upload.append("file", new Blob(["fixture upload"]), "fixture.txt");
    const file = await fetch(base + endpoint + "/proxy/files", { method: "POST", headers: { ...ownerHeaders, origin: base }, body: upload });
    expect(file.status).toBe(200);
    expect(await file.text()).toContain("fixture upload");
    const events = await get("/proxy/events", ownerHeaders);
    expect(events.headers.get("x-accel-buffering")).toBe("no");
    const reader = events.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: first\n\n");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: last\n\n");
    const socket = new WebSocket(base.replace(/^http/, "ws") + endpoint + "/proxy/ws", { origin: base, headers: { cookie: member.cookie } });
    const [message] = await once(socket, "message");
    expect(message.toString()).toBe(member.id);
    await new Promise<void>(resolve => { socket.once("close", () => resolve()); socket.close(); });
    expect((await fetch(base + "/api/auth/logout", { method: "POST", headers: ownerHeaders })).status).toBe(200);
    expect((await get("/proxy/api/me", ownerHeaders)).status).toBe(403);
    expect((await get(bundle, { ...ownerHeaders, "if-none-match": etag })).status).toBe(403);
  } finally {
    await app?.close();
    for (const socket of wsServer.clients) socket.terminate();
    wsServer.close();
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    closeMetaDb();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}, 20_000);
