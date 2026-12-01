import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { GroupRecord, GroupWithMeta } from "@localapp/dsh-multiuser/groups";

interface GroupRow {
  id: string;
  name: string;
  description: string | null;
  creator_id: string;
  system: string;
  created_at: string;
}

function groupRecord(row: GroupRow): GroupRecord {
  return {
    id: row.id, name: row.name, description: row.description, creatorId: row.creator_id,
    system: Number(row.system) === 1, createdAt: row.created_at,
  };
}

export class PostgresGroupsStore {
  constructor(private readonly pool: Pool) {}

  async createGroup(name: string, description: string | undefined, creatorId: string, system = false): Promise<GroupRecord> {
    const { rows: [row] } = await this.pool.query<GroupRow>(`
      WITH inserted AS (
        INSERT INTO groups (id, name, description, creator_id, system, created_at)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (name) DO NOTHING RETURNING *
      ), joined AS (
        INSERT INTO group_members (group_id, user_id, joined_at)
        SELECT id, creator_id, created_at FROM inserted
      )
      SELECT * FROM inserted
    `, [randomBytes(10).toString("hex"), name, description, creatorId, system ? 1 : 0, new Date().toISOString()]);
    if (!row) throw new Error("GROUP_NAME_EXISTS");
    return groupRecord(row);
  }

  async findGroupById(id: string): Promise<GroupRecord | null> {
    const { rows: [row] } = await this.pool.query<GroupRow>("SELECT * FROM groups WHERE id = $1", [id]);
    return row ? groupRecord(row) : null;
  }

  async listGroupsByUser(userId: string): Promise<GroupWithMeta[]> {
    const { rows } = await this.pool.query<GroupRow & { member_count: string }>(`
      SELECT g.*, (SELECT count(*) FROM group_members members WHERE members.group_id = g.id) AS member_count
      FROM groups g JOIN group_members mine ON mine.group_id = g.id
      WHERE mine.user_id = $1 ORDER BY g.system DESC, g.created_at ASC
    `, [userId]);
    return rows.map(row => ({
      ...groupRecord(row), memberCount: Number(row.member_count), isCreator: row.creator_id === userId,
    }));
  }

  async listSystemGroups(): Promise<GroupWithMeta[]> {
    const { rows } = await this.pool.query<GroupRow & { member_count: string }>(`
      SELECT g.*, (SELECT count(*) FROM group_members m WHERE m.group_id = g.id) AS member_count
      FROM groups g WHERE g.system = 1 ORDER BY g.created_at ASC, g.id ASC
    `);
    return rows.map(row => ({
      ...groupRecord(row), memberCount: Number(row.member_count), isCreator: false,
    }));
  }

  async updateGroup(id: string, name?: string, description?: string): Promise<void> {
    if (name === undefined && description === undefined) return;
    try {
      await this.pool.query(`
        UPDATE groups SET name = CASE WHEN $2 THEN $3 ELSE name END,
          description = CASE WHEN $4 THEN $5 ELSE description END WHERE id = $1
      `, [id, name !== undefined, name, description !== undefined, description]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new Error("GROUP_NAME_EXISTS", { cause: error });
      throw error;
    }
  }

  async deleteGroup(id: string): Promise<void> {
    await this.changeMembership(id, async client => {
      await client.query("DELETE FROM group_members WHERE group_id = $1", [id]);
      await client.query("DELETE FROM groups WHERE id = $1", [id]);
    });
  }

  async addGroupMembers(id: string, userIds: string[]): Promise<void> {
    if (!userIds.length) return;
    await this.changeMembership(id, async client => {
      await client.query(`
        INSERT INTO group_members (group_id, user_id, joined_at)
        SELECT $1, u.id, $3 FROM users u WHERE u.id = ANY($2::text[]) FOR KEY SHARE
        ON CONFLICT (group_id, user_id) DO NOTHING
      `, [id, userIds, new Date().toISOString()]);
    });
  }

  async removeGroupMembers(id: string, userIds: string[]): Promise<void> {
    if (!userIds.length) return;
    await this.changeMembership(id, async client => {
      await client.query("DELETE FROM group_members WHERE group_id = $1 AND user_id = ANY($2::text[])", [id, userIds]);
    });
  }

  async getGroupMembers(id: string) {
    const { rows } = await this.pool.query<{ id: string; name: string; display_name: string | null }>(`
      SELECT u.id, u.name, u.display_name
      FROM group_members m JOIN users u ON u.id = m.user_id
      WHERE m.group_id = $1 ORDER BY u.name ASC
    `, [id]);
    return rows.map(row => ({ id: row.id, name: row.name, displayName: row.display_name }));
  }

  async isUserInGroup(userId: string, groupName: string): Promise<boolean> {
    return this.isUserInAnyGroup(userId, [groupName]);
  }

  async isUserInAnyGroup(userId: string, groupNames: string[]): Promise<boolean> {
    const { rowCount } = await this.pool.query(`
      SELECT 1 FROM groups g JOIN group_members m ON m.group_id = g.id
      WHERE m.user_id = $1 AND g.name = ANY($2::text[]) LIMIT 1
    `, [userId, groupNames]);
    return rowCount === 1;
  }

  async listAdministratorOwnedGroupIds(userId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(`
      SELECT g.id FROM groups g
      JOIN group_members m ON m.group_id = g.id
      JOIN users u ON u.id = g.creator_id
      WHERE m.user_id = $1 AND g.system = 0 AND u.role = 'admin'
    `, [userId]);
    return rows.map(row => row.id);
  }

  private async changeMembership(id: string, operation: (client: PoolClient) => Promise<void>): Promise<void> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      // Serialize membership changes with deletion even for imported schemas
      // where group_members does not have a foreign key.
      const locked = await client.query("SELECT id FROM groups WHERE id = $1 FOR UPDATE", [id]);
      if (locked.rowCount) await operation(client);
      await client.query("COMMIT");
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
