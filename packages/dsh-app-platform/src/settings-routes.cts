import { assertAppDataWritable } from "@localapp/app-foundation/app-data-maintenance";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { readPageMeta, writePageMeta, getPageDir } from "./page-storage.cjs";
import type { PageMeta } from "./page-storage.cjs";
import { materializeManifest, PlatformManifestValidationError, readManifestState, writePlatformManifest } from "./app-manifest.cjs";
import { getAppLifecycleStatus } from "./app-lifecycle.cjs";
export interface ApplicationSettingsHost {
  dataDir: string;
  visitorId(request: FastifyRequest): string | null | undefined;
}

const CO_DEVELOPER_EDITABLE_KEYS = ["description", "shell", "notify"] as const;
const PLATFORM_EDITABLE_KEYS = ["description", "pageAccess", "shell", "db", "notify", "lifecycle"] as const;

export function applicationSettingsError(reply: FastifyReply, status: number, code: string, message: string, extra?: Record<string, unknown>) {
  return reply.status(status).send({ success: false, code, error: message, ...extra });
}

export function resolveApplicationSettingsAccess(
  host: ApplicationSettingsHost,
  req: FastifyRequest<{ Params: { name: string } }>,
  reply: FastifyReply,
  allowCoDeveloper = false,
): { isOwner: boolean; meta: PageMeta; pageDir: string; visitorId: string } | null {
  const visitorId = host.visitorId(req);
  if (!visitorId) {
    applicationSettingsError(reply, 401, "AUTHENTICATION_REQUIRED", "Authentication required");
    return null;
  }
  const requestedOwner = (req.query as { owner?: unknown } | undefined)?.owner;
  const owner = requestedOwner === undefined ? visitorId : requestedOwner;
  const name = req.params.name;
  if (typeof owner !== "string" || (owner !== visitorId && !/^[A-Za-z0-9_-]{1,80}$/.test(owner))
    || !name || name === "." || name === ".." || /[/\\%?#\u0000-\u001f]/.test(name)) {
    applicationSettingsError(reply, 400, "INVALID_APP_ADDRESS", "Invalid application address");
    return null;
  }
  const isOwner = owner === visitorId;
  if (!isOwner && !allowCoDeveloper) {
    applicationSettingsError(reply, 403, "APP_SETTINGS_FORBIDDEN", "Only the application owner can perform this action");
    return null;
  }
  const meta = readPageMeta(host.dataDir, owner, name);
  if (!meta) {
    applicationSettingsError(reply, 404, "APP_NOT_FOUND", "Application not found");
    return null;
  }
  if (meta.userId !== owner || meta.name !== name || (!isOwner && !meta.coDevelopers?.includes(visitorId))) {
    applicationSettingsError(reply, 403, "APP_SETTINGS_FORBIDDEN", "Only the application owner can manage settings");
    return null;
  }
  return {
    isOwner,
    meta,
    pageDir: getPageDir(host.dataDir, owner, name),
    visitorId,
  };
}

export function applicationSettingsPayload(meta: PageMeta, pageDir: string, isOwner = true) {
  const state = readManifestState(pageDir, meta);
  return {
    app: {
      name: meta.name,
      userId: meta.userId,
      description: meta.description,
      currentVersion: meta.currentVersion,
      versionCount: meta.versions.length,
      versions: meta.versions,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      lifecycleStatus: getAppLifecycleStatus(meta),
    },
    ...state,
    isOwner,
    platformEditableKeys: isOwner ? PLATFORM_EDITABLE_KEYS : CO_DEVELOPER_EDITABLE_KEYS,
  };
}

export async function registerApplicationSettings(app: FastifyInstance, host: ApplicationSettingsHost) {
  app.get<{ Params: { name: string } }>("/api/me/pages/:name/settings", async (req, reply) => {
    const owned = resolveApplicationSettingsAccess(host, req, reply, true);
    if (!owned) return;
    return { success: true, data: applicationSettingsPayload(owned.meta, owned.pageDir, owned.isOwner) };
  });

  app.put<{ Params: { name: string }; Body: unknown }>(
    "/api/me/pages/:name/settings/manifest-platform",
    async (req, reply) => {
      const owned = resolveApplicationSettingsAccess(host, req, reply, true);
      if (!owned) return;
      try {
        let manifest = req.body as Record<string, unknown>;
        if (!owned.isOwner) {
          if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
            return applicationSettingsError(reply, 400, "PLATFORM_MANIFEST_INVALID", "Invalid platform configuration");
          }
          if (Object.keys(manifest).some(key => !CO_DEVELOPER_EDITABLE_KEYS.some(allowed => allowed === key))) {
            return applicationSettingsError(reply, 403, "APP_SETTINGS_FORBIDDEN", "Only the owner can change application permissions or lifecycle");
          }
          const current = readManifestState(owned.pageDir, owned.meta).platformManifest;
          const notify = manifest.notify;
          if (notify !== undefined) {
            if (!notify || typeof notify !== "object" || Array.isArray(notify)
              || Object.keys(notify).some(key => key !== "enabled")) {
              return applicationSettingsError(reply, 403, "APP_SETTINGS_FORBIDDEN", "Only the owner can change notification permissions");
            }
            manifest = { ...manifest, notify: { ...current.notify as Record<string, unknown> | undefined, ...notify } };
          }
          manifest = { ...current, ...manifest };
        }
        writePlatformManifest(owned.pageDir, manifest);
        const state = readManifestState(owned.pageDir, owned.meta);
        const updatedMeta = materializeManifest(owned.meta, state.effectiveManifest);
        updatedMeta.updatedAt = new Date().toISOString();
        writePageMeta(host.dataDir, owned.meta.userId, owned.meta.name, updatedMeta);
        return { success: true, data: applicationSettingsPayload(updatedMeta, owned.pageDir, owned.isOwner) };
      } catch (caught) {
        if (caught instanceof PlatformManifestValidationError) {
          const forbidden = !PLATFORM_EDITABLE_KEYS.includes(caught.field as typeof PLATFORM_EDITABLE_KEYS[number]);
          return applicationSettingsError(
            reply,
            400,
            forbidden ? "PLATFORM_MANIFEST_FIELD_FORBIDDEN" : "PLATFORM_MANIFEST_INVALID",
            caught.message,
            { field: caught.field },
          );
        }
        throw caught;
      }
    },
  );

  app.put<{ Params: { name: string }; Body: unknown }>(
    "/api/me/pages/:name/lifecycle",
    async (req, reply) => {
      const owned = resolveApplicationSettingsAccess(host, req, reply);
      if (!owned) return;
      const status = typeof req.body === "object" && req.body !== null
        ? (req.body as { status?: unknown }).status
        : undefined;
      if (status !== "online" && status !== "offline") {
        return applicationSettingsError(
          reply,
          400,
          "APP_LIFECYCLE_STATUS_INVALID",
          "Application lifecycle status must be online or offline",
        );
      }

      try { assertAppDataWritable(owned.pageDir); }
      catch { return applicationSettingsError(reply,409,"APP_DATA_MAINTENANCE","Application data is temporarily under maintenance"); }
      const current = readManifestState(owned.pageDir, owned.meta);
      writePlatformManifest(owned.pageDir, {
        ...current.platformManifest,
        lifecycle: { status },
      });
      const state = readManifestState(owned.pageDir, owned.meta);
      const updatedMeta = materializeManifest(owned.meta, state.effectiveManifest);
      updatedMeta.updatedAt = new Date().toISOString();
      writePageMeta(host.dataDir, owned.visitorId, owned.meta.name, updatedMeta);
      return { success: true, data: applicationSettingsPayload(updatedMeta, owned.pageDir) };
    },
  );

}
