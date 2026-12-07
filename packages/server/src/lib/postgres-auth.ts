import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { apiKeyStorageValue, maskStoredApiKey } from "@localapp/dsh-multiuser/api-keys";
import type { PasswordUser } from "@localapp/dsh-multiuser/auth-routes";
import {
  AUTH_SESSION_MAX_AGE_MS, AUTH_SESSION_REFRESH_INTERVAL_MS,
  type CreatedAuthSession, type ResolvedAuthSession,
} from "@localapp/dsh-multiuser/auth-sessions";

interface UserRow {
  id: string;
  name: string;
  role: string;
  display_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  created_at: string;
}

interface PasswordRow extends UserRow {
  password: string;
  auth_version: string;
  auth_generation: string;
  must_change_password: string;
}

const userColumns = "id, name, role, display_name, avatar_url, bio, created_at";

function userRecord(row: UserRow) {
  return {
    id: row.id,
    name: row.name,
    role: row.role === "admin" ? "admin" as const : "user" as const,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    bio: row.bio,
    createdAt: row.created_at,
  };
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class PostgresAuthStore {
  constructor(private readonly pool: Pool) {}

  async listUsers(page: number, limit: number, search: string) {
    const { rows: [result] } = await this.pool.query<{
      total: string;
      users: Array<Pick<UserRow, "id" | "name" | "display_name" | "role"> & { created_at: string; must_change_password: number }>;
    }>(`
      WITH matching AS (
        SELECT id, name, display_name, role, created_at, must_change_password FROM users
        WHERE $1 = '' OR strpos(lower(id), lower($1)) > 0 OR strpos(lower(name), lower($1)) > 0
          OR strpos(lower(display_name), lower($1)) > 0
      ), page AS (
        SELECT * FROM matching ORDER BY created_at DESC, id ASC LIMIT $2 OFFSET $3
      )
      SELECT (SELECT count(*) FROM matching) AS total,
        COALESCE(jsonb_agg(page ORDER BY created_at DESC, id ASC), '[]'::jsonb) AS users
      FROM page
    `, [search, limit, (page - 1) * limit]);
    return {
      data: result.users.map(row => ({
        id: row.id, name: row.name, displayName: row.display_name, role: row.role === "admin" ? "admin" as const : "user" as const,
        createdAt: row.created_at, mustChangePassword: row.must_change_password === 1,
      })),
      total: Number(result.total),
    };
  }

  async countUsers(): Promise<number> {
    const { rows: [row] } = await this.pool.query<{ total: string }>("SELECT count(*) AS total FROM users");
    return Number(row.total);
  }

  async createInitialAdmin(id: string, name: string, passwordHash: string, bootstrapApiKey?: string) {
    return this.transaction(async client => {
      await client.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
      if ((await client.query("SELECT 1 FROM users LIMIT 1")).rowCount) throw new Error("SETUP_ALREADY_COMPLETED");
      const createdAt = new Date().toISOString();
      const { rows: [user] } = await client.query<UserRow>(
        `INSERT INTO users (id,name,password,provider,role,auth_generation,created_at)
         VALUES ($1,$2,$3,'local','admin',$4,$5) RETURNING *`,
        [id, name, passwordHash, randomBytes(16).toString("hex"), createdAt],
      );
      const groupId = randomBytes(10).toString("hex");
      await client.query(
        "INSERT INTO groups (id,name,description,creator_id,system,created_at) VALUES ($1,'everyone','All users',$2,1,$3)",
        [groupId, id, createdAt],
      );
      await client.query("INSERT INTO group_members (group_id,user_id,joined_at) VALUES ($1,$2,$3)", [groupId, id, createdAt]);
      if (bootstrapApiKey) {
        await client.query("INSERT INTO api_keys (key,user_id,created_at) VALUES ($1,$2,$3)",
          [apiKeyStorageValue(bootstrapApiKey), id, createdAt]);
      }
      return { ...userRecord(user), provider: "local", mustChangePassword: false };
    });
  }

  async changeUserRole(
    actorId: string, targetId: string, role: "admin" | "user", protectedUser: boolean,
  ): Promise<"updated" | "forbidden" | "not-found" | "protected" | "self" | "last-admin"> {
    return this.transaction(async client => {
      // The actor's role and the administrator count must stay valid until the
      // change commits, including when two administrators act concurrently.
      await client.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
      const { rows } = await client.query<{ id: string; role: string }>(
        "SELECT id, role FROM users WHERE id = ANY($1::text[])", [[actorId, targetId]],
      );
      if (rows.find(row => row.id === actorId)?.role !== "admin") return "forbidden";
      const target = rows.find(row => row.id === targetId);
      if (!target) return "not-found";
      if (target.role === "admin" && role === "user") {
        if (protectedUser) return "protected";
        if (actorId === targetId) return "self";
        const { rows: [count] } = await client.query<{ count: string }>("SELECT count(*) FROM users WHERE role = 'admin'");
        if (Number(count.count) <= 1) return "last-admin";
      }
      await client.query("UPDATE users SET role = $2 WHERE id = $1", [targetId, role]);
      return "updated";
    });
  }

  async deleteUserAccount(actorId: string, targetId: string): Promise<"deleted" | "forbidden" | "not-found"> {
    return this.transaction(async client => {
      await client.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
      const { rows } = await client.query<{ id: string; role: string }>(
        "SELECT id, role FROM users WHERE id = ANY($1::text[])", [[actorId, targetId]],
      );
      if (actorId === targetId || rows.find(row => row.id === actorId)?.role !== "admin") return "forbidden";
      if (!rows.some(row => row.id === targetId)) return "not-found";
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [targetId]);
      await client.query("DELETE FROM saved_replies WHERE user_id = $1", [targetId]);
      await client.query("DELETE FROM api_keys WHERE user_id = $1", [targetId]);
      await client.query("DELETE FROM auth_sessions WHERE user_id = $1", [targetId]);
      await client.query("DELETE FROM group_members WHERE user_id = $1", [targetId]);
      await client.query("DELETE FROM users WHERE id = $1", [targetId]);
      return "deleted";
    });
  }

  async provisionUserWithApiKey(id: string, name: string, passwordHash: string, apiKey: string, displayName: string | null = null) {
    const createdAt = new Date().toISOString();
    const { rows: [row] } = await this.pool.query<UserRow>(`
      WITH inserted AS (
        INSERT INTO users (id, name, password, provider, role, must_change_password, auth_generation, created_at, display_name)
        VALUES ($1, $2, $3, 'local', 'user', 1, $4, $5, $7)
        ON CONFLICT (id) DO NOTHING RETURNING *
      ), issued AS (
        INSERT INTO api_keys (key, user_id, created_at) SELECT $6, id, created_at FROM inserted
      ), joined AS (
        INSERT INTO group_members (group_id, user_id, joined_at)
        SELECT g.id, u.id, u.created_at FROM inserted u CROSS JOIN groups g WHERE g.name = 'everyone'
        ON CONFLICT (group_id, user_id) DO NOTHING
      )
      SELECT ${userColumns} FROM inserted
    `, [id, name, passwordHash, randomBytes(16).toString("hex"), createdAt, apiKeyStorageValue(apiKey), displayName]);
    if (!row) throw new Error("USER_EXISTS");
    return userRecord(row);
  }

  async listAllUsersBasic() {
    const { rows } = await this.pool.query<Pick<UserRow, "id" | "name" | "display_name" | "avatar_url">>(
      "SELECT id, name, display_name, avatar_url FROM users ORDER BY created_at ASC, id ASC",
    );
    return rows.map(row => ({
      id: row.id, name: row.name, displayName: row.display_name, avatarUrl: row.avatar_url,
    }));
  }

  async listAllUsersPlatform() {
    const { rows } = await this.pool.query<Pick<UserRow, "id" | "name" | "display_name" | "avatar_url" | "role">>(
      "SELECT id,name,display_name,avatar_url,role FROM users ORDER BY created_at ASC,id ASC",
    );
    return rows.map(row => ({
      id: row.id, name: row.name, displayName: row.display_name, avatarUrl: row.avatar_url,
      role: row.role === "admin" ? "admin" : "user",
    }));
  }

  async updateUserProfile(id: string, displayName?: string, bio?: string): Promise<void> {
    if (displayName === undefined && bio === undefined) return;
    await this.pool.query(
      `UPDATE users SET
        display_name = CASE WHEN $2 THEN $3 ELSE display_name END,
        bio = CASE WHEN $4 THEN $5 ELSE bio END
       WHERE id = $1`,
      [id, displayName !== undefined, displayName, bio !== undefined, bio],
    );
  }

  async updateUserAvatar(id: string, url: string): Promise<void> {
    await this.pool.query("UPDATE users SET avatar_url = $2 WHERE id = $1", [id, url]);
  }

  async existingUserIds(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.pool.query<{ id: string }>(
      "SELECT id FROM users WHERE id = ANY($1::text[])", [ids],
    );
    const existing = new Set(rows.map(row => row.id));
    return ids.filter(id => existing.has(id));
  }

  async findUserById(id: string) {
    const { rows: [row] } = await this.pool.query<UserRow>(
      `SELECT ${userColumns} FROM users WHERE id = $1`, [id],
    );
    return row ? userRecord(row) : null;
  }

  async findUserByName(name: string): Promise<PasswordUser | null> {
    const { rows: [row] } = await this.pool.query<PasswordRow>(
      `SELECT ${userColumns}, password, auth_version, auth_generation, must_change_password FROM users WHERE name = $1`,
      [name],
    );
    return row ? {
      ...userRecord(row),
      password: row.password,
      authVersion: Number(row.auth_version),
      authGeneration: row.auth_generation,
      mustChangePassword: Number(row.must_change_password) === 1,
    } : null;
  }

  async createAuthSessionForUserVersion(
    userId: string, version: number, generation: string, now = new Date(),
  ): Promise<CreatedAuthSession | null> {
    const token = randomBytes(32).toString("base64url");
    const hash = tokenHash(token);
    const expiresAt = new Date(now.getTime() + AUTH_SESSION_MAX_AGE_MS);
    const timestamp = now.toISOString();
    return this.transaction(async (client) => {
      // Serialize issuance with password changes. A separate insert after the
      // row lock cannot publish a session for a stale credential version.
      const user = await client.query(
        "SELECT id FROM users WHERE id = $1 AND auth_version = $2 AND auth_generation = $3 FOR UPDATE",
        [userId, version, generation],
      );
      if (user.rowCount === 0) return null;
      await client.query("DELETE FROM auth_sessions WHERE expires_at <= $1", [timestamp]);
      await client.query(
        `INSERT INTO auth_sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
         VALUES ($1, $2, $3, $3, $4)`,
        [hash, userId, timestamp, expiresAt.toISOString()],
      );
      return { token, tokenHash: hash, expiresAt };
    });
  }

  async resolveAuthSession(token: string, now = new Date()): Promise<ResolvedAuthSession | null> {
    if (!token) return null;
    const hash = tokenHash(token);
    const { rows: [row] } = await this.pool.query<{ user_id: string; expires_at: string; last_seen_at: string }>(
      "SELECT user_id, expires_at, last_seen_at FROM auth_sessions WHERE token_hash = $1 AND expires_at > $2",
      [hash, now.toISOString()],
    );
    if (!row) return null;
    return {
      tokenHash: hash,
      userId: row.user_id,
      expiresAt: new Date(row.expires_at),
      shouldRefresh: now.getTime() - Date.parse(row.last_seen_at) >= AUTH_SESSION_REFRESH_INTERVAL_MS,
    };
  }

  async refreshAuthSession(hash: string, now = new Date()): Promise<{ expiresAt: Date } | null> {
    const expiresAt = new Date(now.getTime() + AUTH_SESSION_MAX_AGE_MS);
    const { rows: [row] } = await this.pool.query<{ expires_at: string }>(
      `UPDATE auth_sessions
       SET last_seen_at = GREATEST(last_seen_at, $2), expires_at = GREATEST(expires_at, $3)
       WHERE token_hash = $1 AND expires_at > $2 RETURNING expires_at`,
      [hash, now.toISOString(), expiresAt.toISOString()],
    );
    return row ? { expiresAt: new Date(row.expires_at) } : null;
  }

  async revokeAuthSession(hash: string): Promise<boolean> {
    const { rowCount } = await this.pool.query("DELETE FROM auth_sessions WHERE token_hash = $1", [hash]);
    return rowCount === 1;
  }

  async validateApiKey(key: string): Promise<string | null> {
    const { rows: [row] } = await this.pool.query<{ user_id: string }>(
      "SELECT k.user_id FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key = $1 OR k.key = $2", [key, apiKeyStorageValue(key)],
    );
    return row?.user_id ?? null;
  }

  async createApiKey(userId: string) {
    const key = randomBytes(24).toString("hex");
    const createdAt = new Date().toISOString();
    const { rowCount } = await this.pool.query(`
      INSERT INTO api_keys (key, user_id, created_at)
      SELECT $1, id, $3 FROM users WHERE id = $2 FOR KEY SHARE
    `, [apiKeyStorageValue(key), userId, createdAt]);
    return rowCount ? { key, userId, createdAt } : null;
  }

  async listApiKeysByUser(userId: string) {
    const { rows } = await this.pool.query<{ key: string; created_at: string }>(
      "SELECT key, created_at FROM api_keys WHERE user_id = $1 ORDER BY created_at",
      [userId],
    );
    return rows.map(row => ({ key: maskStoredApiKey(row.key), createdAt: row.created_at }));
  }

  async updateUserPasswordAndRevokeSessions(
    id: string, passwordHash: string, mustChange: boolean, version?: number, generation?: string,
  ): Promise<number | null> {
    if ((version === undefined) !== (generation === undefined)) {
      throw new Error("Password update requires both credential version and generation");
    }
    return this.transaction(async (client) => {
      const { rows: [row] } = await client.query<{ auth_version: string }>(
        `UPDATE users SET password = $2, must_change_password = $3, auth_version = auth_version + 1
         WHERE id = $1 AND ($4::bigint IS NULL OR auth_version = $4)
           AND ($5::text IS NULL OR auth_generation = $5) RETURNING auth_version`,
        [id, passwordHash, mustChange ? 1 : 0, version, generation],
      );
      if (!row) return null;
      await client.query("DELETE FROM auth_sessions WHERE user_id = $1", [id]);
      return Number(row.auth_version);
    });
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }
}
