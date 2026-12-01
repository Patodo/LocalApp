import type { FastifyInstance, FastifyRequest } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { getPageDir, readPageMeta } from "./page-storage.cjs";
import { closeConnectionsForPage, withDbQueue } from "./app-db.cjs";
import { assertAppDataWritable } from "./app-data-maintenance.cjs";

export interface ApplicationDatabaseHost {
  dataDir: string;
  userId(request: FastifyRequest): string;
  usesPostgres?(owner: string, app: string): boolean;
  postgresSnapshot?(owner: string, app: string): Promise<{ stream: NodeJS.ReadableStream; size: number }>;
}
export async function registerApplicationDatabase(app: FastifyInstance, host: ApplicationDatabaseHost) {
  app.get<{ Querystring: { name?: string } }>("/api/db/snapshot", async (req, reply) => {
    const pageName = req.query.name;
    if (!pageName) {
      return reply.status(400).send({ success: false, error: "name is required" });
    }

    const pageDir = getPageDir(host.dataDir, host.userId(req), pageName);
    const meta = readPageMeta(host.dataDir, host.userId(req), pageName);
    if (!meta) {
      return reply.status(404).send({ success: false, error: "Page not found" });
    }

    if (host.usesPostgres?.(host.userId(req),pageName)) {
      if (!host.postgresSnapshot) {
        return reply.status(503).send({ success:false,code:"APP_POSTGRES_SNAPSHOT_UNAVAILABLE",error:"PostgreSQL snapshot export is not configured" });
      }
      try {
        const { stream,size } = await host.postgresSnapshot(host.userId(req),pageName);
        return reply.type("application/octet-stream").header("Content-Length",size)
          .header("Content-Disposition","attachment; filename=application.dump").header("Cache-Control","no-store").send(stream);
      } catch (error) {
        req.log.error({ err:error },"PostgreSQL application snapshot failed");
        return reply.status(503).send({ success:false,code:"APP_POSTGRES_SNAPSHOT_FAILED",error:"Could not export the PostgreSQL application snapshot" });
      }
    }
    const dbPath = path.join(pageDir, "app.db");
    const bytes = fs.existsSync(dbPath) ? fs.readFileSync(dbPath) : Buffer.alloc(0);
    return reply.type("application/octet-stream").send(bytes);
  });

  app.post<{ Body: { name?: string; backup?: string } }>("/api/db/restore", async (req, reply) => {
    const { name, backup } = req.body ?? {};
    if (!name || !backup) {
      return reply.status(400).send({ success: false, error: "name and backup are required" });
    }
    if (!/^v[12]$/.test(backup)) {
      return reply.status(400).send({ success: false, error: "Invalid backup" });
    }

    const pageDir = getPageDir(host.dataDir, host.userId(req), name);
    const meta = readPageMeta(host.dataDir, host.userId(req), name);
    if (!meta) {
      return reply.status(404).send({ success: false, error: "Page not found" });
    }

    if (host.usesPostgres?.(host.userId(req),name)) {
      return reply.status(409).send({ success:false,code:"APP_POSTGRES_RESTORE_REQUIRED",error:"Use a PostgreSQL backup to restore this application" });
    }
    const backupPath = path.join(pageDir, `app.db.backup.${backup}`);
    if (!fs.existsSync(backupPath)) {
      return reply.status(404).send({ success: false, error: `Backup ${backup} not found` });
    }

    const dbPath = path.join(pageDir, "app.db");
    await withDbQueue(dbPath, async () => {
      assertAppDataWritable(pageDir);
      closeConnectionsForPage(pageDir);
      fs.copyFileSync(backupPath, dbPath);
    });
    return { success: true, data: { name, backup } };
  });
}
