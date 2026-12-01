import type { FastifyInstance, FastifyRequest } from "fastify";
import { registerGroupRoutes, type GroupRoutesHost } from "@localapp/dsh-multiuser/groups-routes";
import { createGroup, findGroupById, listGroupsByUser, updateGroup, deleteGroup,
  addGroupMembers, removeGroupMembers, getGroupMembers, getUserRole, validateApiKey } from "../lib/meta-sqlite.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
import type { PostgresGroupsStore } from "../lib/postgres-groups.js";

export function createGroupRoutesHost(postgres?: { groups: PostgresGroupsStore; auth: PostgresAuthStore }): GroupRoutesHost {
  if (postgres) {
    const { groups, auth } = postgres;
    return {
      createGroup: groups.createGroup.bind(groups),
      findGroupById: groups.findGroupById.bind(groups),
      listGroupsByUser: groups.listGroupsByUser.bind(groups),
      updateGroup: groups.updateGroup.bind(groups),
      deleteGroup: groups.deleteGroup.bind(groups),
      addGroupMembers: groups.addGroupMembers.bind(groups),
      removeGroupMembers: groups.removeGroupMembers.bind(groups),
      getGroupMembers: groups.getGroupMembers.bind(groups),
      async getUserRole(userId) { return (await auth.findUserById(userId))?.role ?? null; },
      async resolveUserId(request) {
        const req = request as FastifyRequest;
        const key = req.headers["x-api-key"];
        return typeof key === "string" && key ? await auth.validateApiKey(key) : req.visitorId || null;
      },
    };
  }
  return {
    createGroup, findGroupById, listGroupsByUser, updateGroup, deleteGroup,
    addGroupMembers, removeGroupMembers, getGroupMembers, getUserRole,
    resolveUserId(request) {
      const req = request as FastifyRequest;
      const key = req.headers["x-api-key"];
      return typeof key === "string" && key ? validateApiKey(key) : req.visitorId || null;
    },
  };
}

export async function groupsRoutes(app: FastifyInstance) {
  return registerGroupRoutes(app, createGroupRoutesHost());
}
