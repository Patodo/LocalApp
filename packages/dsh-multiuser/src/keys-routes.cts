import type { FastifyInstance, FastifyRequest } from "fastify";
type MaybePromise<T> = T | Promise<T>;

export interface KeyRoutesHost {
  createApiKey(userId: string): MaybePromise<{ key: string; userId: string; createdAt: string } | null>;
  getUserRole(userId: string): MaybePromise<string | null>;
  listApiKeysByUser(userId: string): MaybePromise<Array<{ key: string; createdAt: string }>>;
  userId(request: FastifyRequest): string;
}

export async function registerKeyRoutes(app: FastifyInstance, host: KeyRoutesHost) {
  const { createApiKey, getUserRole, listApiKeysByUser } = host;
  app.post("/api/keys", async (req, reply) => {
    const body = req.body as { userId?: unknown } | undefined;
    if (body && Object.prototype.hasOwnProperty.call(body, "userId")
      && (typeof body.userId !== "string" || body.userId.length === 0)) {
      return reply.status(400).send({
        success: false,
        code: "API_KEY_INVALID_USER_ID",
        error: "userId must be a non-empty string",
      });
    }
    const targetUserId = typeof body?.userId === "string" ? body.userId : host.userId(req);
    if (!targetUserId) {
      return { success: false, error: "userId is required" };
    }
    if (targetUserId !== host.userId(req) && (await getUserRole(host.userId(req))) !== "admin") {
      return reply.status(403).send({
        success: false,
        code: "API_KEY_USER_MISMATCH",
        error: "A user may only create an API key for their own account",
      });
    }

    const record = await createApiKey(targetUserId);
    if (!record) return reply.status(404).send({ success: false, error: "User not found" });
    return { success: true, data: record };
  });

  app.get("/api/keys", async (req) => {
    const keys = await listApiKeysByUser(host.userId(req));
    return { success: true, data: keys };
  });
}
