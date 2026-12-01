import type { FastifyInstance } from "fastify";
import { registerTasks } from "@localapp/dsh-app-development/tasks-routes";
import { getUserRole } from "../lib/meta-sqlite.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export type TaskRouteServices = Omit<Parameters<typeof registerTasks>[1], "user" | "isAdministrator">;
export function createTaskRoutesHost(services: TaskRouteServices, postgres?: PostgresAuthStore) {
 return { ...services, user: (request: import("fastify").FastifyRequest) => request.userId, isAdministrator: postgres ? async (user: string) => (await postgres.findUserById(user))?.role === "admin"
    : (user: string) => getUserRole(user) === "admin" };
}
export function tasksRoutes(app: FastifyInstance, services: TaskRouteServices) { return registerTasks(app, createTaskRoutesHost(services)); }
