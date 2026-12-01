import type { FastifyInstance } from "fastify";
import type { GroupRecord, GroupWithMeta } from "./groups.cjs";
type MaybePromise<T> = T | Promise<T>;

export interface GroupRoutesHost {
  createGroup(name: string, description: string | undefined, creatorId: string): MaybePromise<GroupRecord>;
  findGroupById(id: string): MaybePromise<GroupRecord | null>;
  listGroupsByUser(userId: string): MaybePromise<GroupWithMeta[]>;
  updateGroup(id: string, name?: string, description?: string): MaybePromise<void>;
  deleteGroup(id: string): MaybePromise<void>;
  addGroupMembers(id: string, userIds: string[]): MaybePromise<void>;
  removeGroupMembers(id: string, userIds: string[]): MaybePromise<void>;
  getGroupMembers(id: string): MaybePromise<Array<{ id: string; name: string; displayName: string | null }>>;
  resolveUserId(request: unknown): MaybePromise<string | null>;
  getUserRole(userId: string): MaybePromise<string | null>;
}

export async function registerGroupRoutes(app: FastifyInstance, host: GroupRoutesHost) {
  const { createGroup, findGroupById, listGroupsByUser, updateGroup, deleteGroup,
    addGroupMembers, removeGroupMembers, getGroupMembers, getUserRole, resolveUserId } = host;

  // POST /api/groups — create private group
  app.post("/api/groups", async (req, reply) => {
    const userId = await resolveUserId(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });

    const { name, description } = req.body as { name?: string; description?: string };
    if (!name || typeof name !== "string" || name.trim().length === 0) {
      return reply.status(400).send({ success: false, error: "Group name is required" });
    }

    try {
      const group = await createGroup(name.trim(), description, userId);
      return reply.status(201).send({ success: true, data: group });
    } catch (e: any) {
      if (e.message === "GROUP_NAME_EXISTS") {
        return reply.status(409).send({ success: false, error: "Group name already exists" });
      }
      throw e;
    }
  });

  // GET /api/groups — list my groups
  app.get("/api/groups", async (req, reply) => {
    const userId = await resolveUserId(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });

    const groups = await listGroupsByUser(userId);
    return { success: true, data: groups };
  });

  // GET /api/groups/:id — group detail with members
  app.get<{ Params: { id: string } }>("/api/groups/:id", async (req, reply) => {
    const userId = await resolveUserId(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });

    const group = await findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });

    // Only creator or members can view
    const groups = await listGroupsByUser(userId);
    const isMember = groups.some((g) => g.id === group.id);
    const isAdmin = (await getUserRole(userId)) === "admin" && group.system;
    if (!isMember && !isAdmin) {
      return reply.status(403).send({ success: false, error: "Access denied" });
    }

    const members = await getGroupMembers(group.id);
    return {
      success: true,
      data: {
        ...group,
        members,
        memberCount: members.length,
        isCreator: group.creatorId === userId,
      },
    };
  });

  // PUT /api/groups/:id — update group
  app.put<{ Params: { id: string } }>("/api/groups/:id", async (req, reply) => {
    const userId = await resolveUserId(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });

    const group = await findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });

    // System groups: only admin
    if (group.system) {
      if ((await getUserRole(userId)) !== "admin") {
        return reply.status(403).send({ success: false, error: "Only admin can modify system groups" });
      }
    } else {
      // Private groups: only creator
      if (group.creatorId !== userId) {
        return reply.status(403).send({ success: false, error: "Only group creator can modify" });
      }
    }

    const { name, description } = req.body as { name?: string; description?: string };
    try {
      await updateGroup(group.id, name, description);
    } catch (e: any) {
      if (e.message === "GROUP_NAME_EXISTS") {
        return reply.status(409).send({ success: false, error: "Group name already exists" });
      }
      throw e;
    }

    const updated = await findGroupById(group.id);
    return { success: true, data: updated };
  });

  // DELETE /api/groups/:id — delete group
  app.delete<{ Params: { id: string } }>("/api/groups/:id", async (req, reply) => {
    const userId = await resolveUserId(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });

    const group = await findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });

    if (group.system) {
      return reply.status(403).send({ success: false, error: "System groups cannot be deleted" });
    }

    if (group.creatorId !== userId) {
      return reply.status(403).send({ success: false, error: "Only group creator can delete" });
    }

    await deleteGroup(group.id);
    return { success: true };
  });

  // POST /api/groups/:id/members — add members
  app.post<{ Params: { id: string } }>("/api/groups/:id/members", async (req, reply) => {
    const userId = await resolveUserId(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });

    const group = await findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });

    if (group.system) {
      if ((await getUserRole(userId)) !== "admin") {
        return reply.status(403).send({ success: false, error: "Only admin can manage system group members" });
      }
    } else {
      if (group.creatorId !== userId) {
        return reply.status(403).send({ success: false, error: "Only group creator can add members" });
      }
    }

    const { userIds } = req.body as { userIds?: string[] };
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return reply.status(400).send({ success: false, error: "userIds array is required" });
    }

    await addGroupMembers(group.id, userIds);
    const members = await getGroupMembers(group.id);
    return { success: true, data: members };
  });

  // POST /api/groups/:id/members/remove — remove members
  app.post<{ Params: { id: string } }>("/api/groups/:id/members/remove", async (req, reply) => {
    const userId = await resolveUserId(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });

    const group = await findGroupById(req.params.id);
    if (!group) return reply.status(404).send({ success: false, error: "Group not found" });

    if (group.system) {
      if ((await getUserRole(userId)) !== "admin") {
        return reply.status(403).send({ success: false, error: "Only admin can manage system group members" });
      }
    } else {
      if (group.creatorId !== userId) {
        return reply.status(403).send({ success: false, error: "Only group creator can remove members" });
      }
    }

    const { userIds } = req.body as { userIds?: string[] };
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return reply.status(400).send({ success: false, error: "userIds array is required" });
    }

    // Creator cannot remove themselves
    if (!group.system && userIds.includes(group.creatorId)) {
      return reply.status(400).send({ success: false, error: "Creator cannot be removed from the group" });
    }

    await removeGroupMembers(group.id, userIds);
    const members = await getGroupMembers(group.id);
    return { success: true, data: members };
  });
}
