import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import type { AccountServices } from "./account-services.cjs";
import type { GroupRoutesHost } from "./groups-routes.cjs";
import type { GroupRecord, GroupWithMeta } from "./groups.cjs";
export interface AdministratorAccountsHost extends Pick<AccountServices, "accounts" | "groups"> {
  postgresAccounts?: {
    provisionUserWithApiKey(id: string, name: string, passwordHash: string, apiKey: string, displayName?: string | null): Promise<{ id: string; name: string; displayName: string | null; role: string }>;
    findUserById(id: string): Promise<{ id: string; name: string; role: string; createdAt: string } | null>;
    updateUserPasswordAndRevokeSessions(id: string, passwordHash: string, mustChange: boolean): Promise<number | null>;
    changeUserRole(actorId: string, targetId: string, role: "admin" | "user", protectedUser: boolean):
      Promise<"updated" | "forbidden" | "not-found" | "protected" | "self" | "last-admin">;
    deleteUserAccount(actorId: string, targetId: string): Promise<"deleted" | "forbidden" | "not-found">;
  };
  postgresGroups?: Pick<GroupRoutesHost, "findGroupById" | "updateGroup" | "addGroupMembers" | "removeGroupMembers" | "getGroupMembers"> & {
    createGroup(name: string, description: string | undefined, creatorId: string, system: boolean): Promise<GroupRecord>;
    listSystemGroups(): Promise<GroupWithMeta[]>;
  };
  ownsPostgresApplications?(ownerId: string): boolean;
  listUsers?(page: number, limit: number, search: string): Promise<{
    data: Array<{ id: string; name: string; displayName: string | null; role: "admin" | "user"; createdAt: string; mustChangePassword: boolean }>;
    total: number;
  }>;
  onCredentialsChanged?(userId: string): Promise<void>;
  bootstrapUserId: string;
  userId(request: FastifyRequest): string | undefined;
  isProtectedUserId(id: string): boolean;
  countAdministrators(): number;
  generateTemporaryPassword(): string;
  hashPassword(password: string, rounds: number): Promise<string>;
  applicationSummary(userId: string): { pages: number; storageUsed: number };
  listApplications(userId: string): Array<{ name: string; currentVersion: number; updatedAt: string }>;
  deleteUserApplications(userId: string, deleteAccount: () => void): Promise<void>;
}

const USERNAME_REGEX = /^[a-zA-Z0-9_-]{2,32}$/;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}GB`;
}

export async function registerAdministratorAccounts(app: FastifyInstance, host: AdministratorAccountsHost): Promise<void> {
  // GET /api/admin/users — paginated user list
  app.get("/api/admin/users", async (req) => {
    const page = Math.min(Math.floor(Number.MAX_SAFE_INTEGER / 100), Math.max(1, parseInt((req.query as any).page || "1", 10) || 1));
    const limit = Math.min(100, Math.max(1, parseInt((req.query as any).limit || "20", 10) || 20));

    const query = req.query as { search?: unknown };
    const search = typeof query.search === "string" ? query.search.trim() : "";
    const { data, total } = host.listUsers
      ? await host.listUsers(page, limit, search)
      : host.accounts.listUsers(page, limit, search);
    const users = data.map((u) => {
      const { pages, storageUsed } = host.applicationSummary(u.id);
      return {
        id: u.id,
        name: u.name,
        displayName: u.displayName ?? null,
        role: u.role,
        createdAt: u.createdAt,
        pages,
        storageUsed: formatSize(storageUsed),
        storageBytes: storageUsed,
        mustChangePassword: u.mustChangePassword,
      };
    });

    return { success: true, data: users, pagination: { page, limit, total } };
  });

  // POST /api/admin/users — admin provisions a user and one-time credentials.
  app.post<{ Body: { username?: string; displayName?: string } }>("/api/admin/users", async (req, reply) => {
    const { username, displayName } = req.body || {};

    if (!username || !USERNAME_REGEX.test(username)) {
      return reply.status(400).send({ success: false, error: "Invalid username format" });
    }

    if (displayName !== undefined && (typeof displayName !== "string" || displayName.trim().length > 32)) {
      return reply.status(400).send({ success: false, error: "显示名称最多 32 个字符" });
    }
    const normalizedDisplayName = displayName?.trim() || null;
    const temporaryPassword = host.generateTemporaryPassword();
    const apiKey = randomBytes(24).toString("hex");
    const passwordHash = await host.hashPassword(temporaryPassword, 10);
    try {
      const user = host.postgresAccounts
        ? await host.postgresAccounts.provisionUserWithApiKey(username, username, passwordHash, apiKey, normalizedDisplayName)
        : host.accounts.provisionUserWithApiKey(username, username, passwordHash, apiKey, "local", normalizedDisplayName);
      return {
        success: true,
        data: {
          id: user.id,
          name: user.name,
          displayName: user.displayName,
          role: user.role,
          mustChangePassword: true,
          credentials: { temporaryPassword, apiKey },
        },
      };
    } catch (err: any) {
      if (err.message === "USER_EXISTS") {
        return reply.status(409).send({ success: false, error: "Username already exists" });
      }
      throw err;
    }
  });

  // POST /api/admin/reset-password — issue a one-time random password.
  app.post<{ Body: { userId: string } }>("/api/admin/reset-password", async (req, reply) => {
    const { userId } = req.body;

    if (!userId) {
      return reply.status(400).send({ success: false, error: "userId is required" });
    }

    const accounts = host.postgresAccounts ?? host.accounts;
    const user = await accounts.findUserById(userId);
    if (!user) {
      return reply.status(404).send({ success: false, error: "User not found" });
    }

    const temporaryPassword = host.generateTemporaryPassword();
    const passwordHash = await host.hashPassword(temporaryPassword, 10);
    const version = await accounts.updateUserPasswordAndRevokeSessions(userId, passwordHash, true);
    if (version === null) return reply.status(404).send({ success: false, error: "User not found" });
    await host.onCredentialsChanged?.(userId);

    return {
      success: true,
      data: { temporaryPassword, mustChangePassword: true },
    };
  });

  // PATCH /api/admin/users/:id/role — change a user's role
  app.patch<{ Params: { id: string }; Body: { role?: string } }>("/api/admin/users/:id/role", async (req, reply) => {
    const { id } = req.params;
    const { role } = req.body || {};

    if (role !== "admin" && role !== "user") {
      return reply.status(400).send({ success: false, error: "Invalid role" });
    }

    if (host.postgresAccounts) {
      const actor = host.userId(req);
      if (!actor) return reply.status(403).send({ success: false, error: "Admin access required" });
      const outcome = await host.postgresAccounts.changeUserRole(actor, id, role, host.isProtectedUserId(id));
      switch (outcome) {
        case "updated": return { success: true, data: { id, role } };
        case "forbidden": return reply.status(403).send({ success: false, error: "Admin access required" });
        case "not-found": return reply.status(404).send({ success: false, error: "User not found" });
        case "protected": return reply.status(400).send({ success: false, error: "Cannot demote protected user" });
        case "self": return reply.status(400).send({ success: false, error: "Cannot demote yourself" });
        case "last-admin": return reply.status(400).send({ success: false, error: "Cannot demote the last admin" });
      }
    }

    const user = host.accounts.findUserById(id);
    if (!user) {
      return reply.status(404).send({ success: false, error: "User not found" });
    }

    if (role === "user" && user.role === "admin") {
      if (host.isProtectedUserId(id)) {
        return reply.status(400).send({ success: false, error: "Cannot demote protected user" });
      }
      if (id === host.userId(req)) {
        return reply.status(400).send({ success: false, error: "Cannot demote yourself" });
      }
      const adminCount = host.countAdministrators();
      if (adminCount <= 1) {
        return reply.status(400).send({ success: false, error: "Cannot demote the last admin" });
      }
    }

    host.accounts.updateUserRole(id, role);
    return { success: true, data: { id, role } };
  });

  // GET /api/admin/users/:id — user detail
  app.get<{ Params: { id: string } }>("/api/admin/users/:id", async (req, reply) => {
    const { id } = req.params;
    const user = await (host.postgresAccounts ?? host.accounts).findUserById(id);
    if (!user) {
      return reply.status(404).send({ success: false, error: "User not found" });
    }

    const pageList = host.listApplications(id);
    return {
      success: true,
      data: {
        id: user.id,
        name: user.name,
        role: user.role,
        createdAt: user.createdAt,
        storageUsed: formatSize(host.applicationSummary(id).storageUsed),
        pages: pageList,
      },
    };
  });

  // DELETE /api/admin/users/:id — delete user
  app.delete<{ Params: { id: string } }>("/api/admin/users/:id", async (req, reply) => {
    const { id } = req.params;

    if (host.isProtectedUserId(id)) {
      return reply.status(400).send({ success: false, error: "Cannot delete protected user" });
    }

    if (id === host.userId(req)) {
      return reply.status(400).send({ success: false, error: "Cannot delete yourself" });
    }

    if (host.postgresAccounts) {
      const actor = host.userId(req);
      if (!actor) return reply.status(403).send({ success: false, error: "Admin access required" });
      if (host.ownsPostgresApplications?.(id) || host.applicationSummary(id).pages > 0) {
        return reply.status(409).send({
          success: false, code: "USER_OWNS_APPLICATIONS",
          error: "Remove or transfer the user's applications before deleting this account",
        });
      }
      const outcome = await host.postgresAccounts.deleteUserAccount(actor, id);
      if (outcome === "forbidden") return reply.status(403).send({ success: false, error: "Admin access required" });
      if (outcome === "not-found") return reply.status(404).send({ success: false, error: "User not found" });
      return { success: true, data: { deleted: true, id } };
    }

    const user = host.accounts.findUserById(id);
    if (!user) {
      return reply.status(404).send({ success: false, error: "User not found" });
    }

    await host.deleteUserApplications(id, () => { host.accounts.deleteUserById(id); });

    return { success: true, data: { deleted: true, id } };
  });

  // --- System Group Management ---
  const groups = host.postgresGroups ?? host.groups;

  // GET /api/admin/groups — list system groups
  app.get("/api/admin/groups", async () => {
    return { success: true, data: await groups.listSystemGroups() };
  });

  // POST /api/admin/groups — create system group
  app.post("/api/admin/groups", async (req, reply) => {
    const { name, description } = req.body as { name?: string; description?: string };
    if (!name || typeof name !== "string" || name.trim().length === 0) {
      return reply.status(400).send({ success: false, error: "Group name is required" });
    }
    try {
      const group = await groups.createGroup(name.trim(), description, host.bootstrapUserId, true);
      return reply.status(201).send({ success: true, data: group });
    } catch (e: any) {
      if (e.message === "GROUP_NAME_EXISTS") {
        return reply.status(409).send({ success: false, error: "Group name already exists" });
      }
      throw e;
    }
  });

  // PUT /api/admin/groups/:id — update system group
  app.put<{ Params: { id: string } }>("/api/admin/groups/:id", async (req, reply) => {
    const group = await groups.findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });
    if (!group.system) return reply.status(400).send({ success: false, error: "Not a system group" });

    const { name, description } = req.body as { name?: string; description?: string };
    try {
      await groups.updateGroup(group.id, name, description);
    } catch (e: any) {
      if (e.message === "GROUP_NAME_EXISTS") {
        return reply.status(409).send({ success: false, error: "Group name already exists" });
      }
      throw e;
    }
    const updated = await groups.findGroupById(group.id);
    return { success: true, data: updated };
  });

  // POST /api/admin/groups/:id/members — add members to system group
  app.post<{ Params: { id: string } }>("/api/admin/groups/:id/members", async (req, reply) => {
    const group = await groups.findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });
    if (!group.system) return reply.status(400).send({ success: false, error: "Not a system group" });

    const { userIds } = req.body as { userIds?: string[] };
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return reply.status(400).send({ success: false, error: "userIds array is required" });
    }

    await groups.addGroupMembers(group.id, userIds);
    const members = await groups.getGroupMembers(group.id);
    return { success: true, data: members };
  });

  // POST /api/admin/groups/:id/members/remove — remove members from system group
  app.post<{ Params: { id: string } }>("/api/admin/groups/:id/members/remove", async (req, reply) => {
    const group = await groups.findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });
    if (!group.system) return reply.status(400).send({ success: false, error: "Not a system group" });

    const { userIds } = req.body as { userIds?: string[] };
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return reply.status(400).send({ success: false, error: "userIds array is required" });
    }

    await groups.removeGroupMembers(group.id, userIds);
    const members = await groups.getGroupMembers(group.id);
    return { success: true, data: members };
  });
}
