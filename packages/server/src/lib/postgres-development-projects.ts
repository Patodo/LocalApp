import type { Pool, PoolClient } from "pg";
import { DevelopmentError, type DevelopmentProject, type ProjectMetadata, type SourceVersion } from "@localapp/dsh-app-development/projects";

const projectColumns = 'id,"ownerId",name,"createdAt"';
const versionColumns = 'v.id,v."projectId",v.message,v."createdAt",v.digest';
const versionOrder = 'v."createdAt" DESC,v.ordinal DESC';

export function postgresDevelopmentProjects(pool: Pool): ProjectMetadata {
  async function transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
      throw error;
    } finally { client.release(discard); }
  }
  async function insertVersion(client: PoolClient, version: SourceVersion, files: string) {
    await client.query('INSERT INTO development_versions(id,"projectId",message,"createdAt",digest,files) VALUES ($1,$2,$3,$4,$5,$6)',
      [version.id,version.projectId,version.message,version.createdAt,version.digest,files]);
  }
  function nameConflict(error: unknown): never {
    if ((error as { code?: string }).code === "23505") throw new DevelopmentError("项目名称已存在",409);
    throw error;
  }
  return {
    async list(ownerId) {
      return (await pool.query<DevelopmentProject>(`SELECT ${projectColumns} FROM development_projects
        WHERE "ownerId"=$1 ORDER BY "createdAt" DESC,id DESC`,[ownerId])).rows;
    },
    async get(id,ownerId) {
      return (await pool.query<DevelopmentProject>(`SELECT ${projectColumns} FROM development_projects
        WHERE id=$1 AND "ownerId"=$2`,[id,ownerId])).rows[0] ?? null;
    },
    async findById(id) {
      return (await pool.query<DevelopmentProject>(`SELECT ${projectColumns} FROM development_projects
        WHERE id=$1`, [id])).rows[0] ?? null;
    },
    async listOtherOwners(user) {
      return (await pool.query<DevelopmentProject>(`SELECT ${projectColumns} FROM development_projects
        WHERE "ownerId"<>$1 ORDER BY "createdAt" DESC,id DESC`, [user])).rows;
    },
    async create(project,initial,files) {
      if (initial.projectId !== project.id) throw new Error("Initial version does not belong to the project");
      await transaction(async client => {
        try {
          await client.query('INSERT INTO development_projects(id,"ownerId",name,"createdAt") VALUES ($1,$2,$3,$4)',
            [project.id,project.ownerId,project.name,project.createdAt]);
        } catch (error) { nameConflict(error); }
        await insertVersion(client,initial,files);
      });
    },
    async rename(id,ownerId,name) {
      try {
        return (await pool.query('UPDATE development_projects SET name=$3 WHERE id=$1 AND "ownerId"=$2',
          [id,ownerId,name])).rowCount === 1;
      } catch (error) { nameConflict(error); }
    },
    async versions(id,ownerId) {
      return (await pool.query<SourceVersion>(`SELECT ${versionColumns} FROM development_versions v
        JOIN development_projects p ON p.id=v."projectId"
        WHERE p.id=$1 AND p."ownerId"=$2 ORDER BY ${versionOrder}`,[id,ownerId])).rows;
    },
    async snapshot(version,ownerId,files) {
      return transaction(async client => {
        const project = await client.query('SELECT 1 FROM development_projects WHERE id=$1 AND "ownerId"=$2 FOR UPDATE',
          [version.projectId,ownerId]);
        if (!project.rowCount) throw new DevelopmentError("Project not found",404);
        const previous = (await client.query<SourceVersion>(`SELECT ${versionColumns} FROM development_versions v
          WHERE v."projectId"=$1 ORDER BY ${versionOrder} LIMIT 1`,[version.projectId])).rows[0];
        if (previous?.digest === version.digest) return previous;
        await insertVersion(client,version,files);
        return version;
      });
    },
    async versionFiles(id,ownerId,version) {
      return (await pool.query<{files:string}>(`SELECT v.files FROM development_versions v
        JOIN development_projects p ON p.id=v."projectId"
        WHERE p.id=$1 AND p."ownerId"=$2 AND v.id=$3`,[id,ownerId,version])).rows[0]?.files ?? null;
    },
  };
}
