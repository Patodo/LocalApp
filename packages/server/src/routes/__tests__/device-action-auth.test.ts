import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeviceActionStore, type AsyncDeviceActionStore, type DesktopActionSnapshot } from "@localapp/dsh-device-services/desktop-actions-db";
import { registerDeviceControl } from "@localapp/dsh-device-services/device-control-routes";
import { loadConfig } from "../../lib/config.js";
import { PostgresAuthStore } from "../../lib/postgres-auth.js";
import { createDeviceControlHost } from "../device-control.js";
import { deviceActionContribution } from "../device-actions.js";
import { desktopActionContribution } from "../desktop-actions.js";

const adminId = "fixture-admin";
const memberId = "fixture-member";
const actionId = randomUUID();
const fixtureKey = "postgres-owner-fixture-key";
const memberKey = "postgres-member-fixture-key";
const controlToken = "fixture-local-control-token";
const local = "/api/device-actions/local";
const now = new Date().toISOString();
const snapshot: DesktopActionSnapshot = {
  id: actionId, userId: adminId, serverOrigin: "http://127.0.0.1",
  appOwner: adminId, appName: "fixture-app", appVersion: "1",
  publisherUserId: adminId, publisherDisplayName: null, title: "Fixture action",
  description: null, timeoutSeconds: 30, permissions: {}, permissionsDigest: "fixture",
  status: "pending", result: null, error: null, createdAt: now, updatedAt: now,
  expiresAt: now, claimedAt: null, completedAt: null,
};

describe("PostgreSQL device action authentication", () => {
  let app: FastifyInstance;
  let directory: string;
  const execute = vi.fn();
  const platformQuery = vi.fn(async (sql: string, [value]: string[]) => {
    const rows = [];
    if (sql.includes("FROM api_keys")) {
      if (value === fixtureKey) rows.push({ user_id: adminId });
      if (value === memberKey) rows.push({ user_id: memberId });
    } else if (sql.includes("FROM users WHERE id")) {
      if (value === adminId || value === memberId) rows.push({
        id: value, name: value, role: value === adminId ? "admin" : "user",
        display_name: null, avatar_url: null, bio: null, created_at: now,
      });
    } else {
      throw new Error("Unexpected platform query");
    }
    return { rows };
  });

  beforeEach(async () => {
    execute.mockClear();
    platformQuery.mockClear();
    const root = path.resolve(__dirname, "../../../../../tmp");
    await mkdir(root, { recursive: true });
    directory = await mkdtemp(path.join(root, "device-action-auth-"));
    app = Fastify();
    app.decorate("config", await loadConfig({ DATA_DIR: directory, JWT_SECRET: "fixture", LOCALAPP_DEVICE_CONTROL_TOKEN: controlToken }));
    app.decorateRequest("visitorId", null);
    app.addHook("onRequest", async request => {
      const { cookie } = request.headers;
      request.visitorId = cookie === "token=fixture-admin" ? adminId : cookie === "token=fixture-member" ? memberId : null;
    });
    const auth = new PostgresAuthStore({ query: platformQuery } as unknown as Pool);
    const store: AsyncDeviceActionStore = {
      ...createDeviceActionStore({
        database: () => { throw new Error("SQLite action store must not be used"); },
        flush: () => { throw new Error("SQLite action store must not be used"); },
      }),
      cleanupDesktopActions: async () => 0,
      getDesktopActionSnapshot: async (userId, id) => userId === adminId && id === actionId ? snapshot : null,
    };
    await app.register(scope => registerDeviceControl(scope, { ...createDeviceControlHost(app, auth), execute }));
    await app.register(scope => deviceActionContribution(app, undefined, { auth, store }).register(scope));
    await app.register(scope => desktopActionContribution(app, undefined, { auth, store }).register(scope));
  });

  afterEach(async () => {
    await app?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("lets only PostgreSQL administrators access local controls", async () => {
    for (const [headers, status] of [
      [{}, 401],
      [{ cookie: "token=fixture-member" }, 403],
      [{ "x-api-key": memberKey }, 403],
      [{ cookie: "token=fixture-admin", "x-api-key": "invalid-key" }, 401],
      [{ cookie: "token=fixture-admin" }, 200],
      [{ "x-api-key": fixtureKey }, 200],
    ] as const) {
      const result = await app.inject({ url: local, headers });
      expect(result.statusCode).toBe(status);
      if (status === 200) expect(result.json().data).toMatchObject({ actions: [], trusts: [] });
    }

    const headers = { "x-api-key": fixtureKey };
    const logResult = await app.inject({ url: `${local}/${actionId}/logs`, headers });
    expect(logResult.statusCode).toBe(200);
    expect(logResult.json().data).toEqual([]);
    for (const action of ["trust", "cancel"]) {
      const url = `${local}/${actionId}/${action}`;
      expect((await app.inject({ method: "POST", url, headers: { "x-api-key": memberKey } })).statusCode).toBe(403);
      expect((await app.inject({ method: "POST", url, headers })).statusCode).toBe(404);
    }
    const revoke = await app.inject({ method: "POST", url: `${local}/trust/revoke`, headers, payload: [] });
    expect(revoke.statusCode).toBe(400);
    const activation = await app.inject({ method: "POST", url: "/api/device-control/activations", headers, payload: {} });
    expect(activation.statusCode).toBe(401);
    expect(activation.json().code).toBe("DEVICE_ACTION_CONTROL_TOKEN_INVALID");
    expect(execute).not.toHaveBeenCalled();
  });

  it("resolves PostgreSQL API keys for action status and event streams without changing ownership", async () => {
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const headers = { "x-api-key": fixtureKey };
    for (const kind of ["device", "desktop"]) {
      const url = `/api/${kind}-actions/${actionId}`;
      const result = await app.inject({ url, headers });
      expect(result.statusCode).toBe(200);
      expect(result.json().data).toMatchObject({ id: actionId, userId: adminId, status: "pending" });
      for (const endpoint of [url, url + "/events"]) {
        expect((await app.inject({ url: endpoint, headers: { "x-api-key": "invalid-key" } })).statusCode).toBe(401);
        expect((await app.inject({ url: endpoint, headers: { "x-api-key": memberKey } })).statusCode).toBe(404);
      }
      const signal = AbortSignal.timeout(5_000);
      const response = await fetch(origin + url + "/events", { headers, signal });
      const reader = response.body!.getReader();
      try {
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
        let firstEvent = "";
        while (!firstEvent.includes("\n\n")) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("Action event stream closed before its first event");
          firstEvent += Buffer.from(chunk.value).toString();
        }
        expect(firstEvent).toContain(actionId);
      } finally {
        await reader.cancel();
      }
    }
  });
});
