import type { FastifyInstance } from "fastify";
import { registerDeviceControl, type DeviceControlHost } from "@localapp/dsh-device-services/device-control-routes";
import { executeDeviceAction } from "../lib/device-action-executor.js";
import { getUserRole } from "../lib/meta-sqlite.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import { createRequestUserRequirement } from "../plugins/auth.js";

export function createDeviceControlHost(
  app: FastifyInstance,
  postgres?: PostgresAuthStore,
): DeviceControlHost {
  return {
    config: app.config,
    execute: executeDeviceAction,
    requireUser: createRequestUserRequirement(postgres),
    userRole: postgres ? async id => (await postgres.findUserById(id))?.role ?? null : getUserRole,
  };
}
export async function deviceControlRoutes(app: FastifyInstance) { return registerDeviceControl(app, createDeviceControlHost(app)); }
