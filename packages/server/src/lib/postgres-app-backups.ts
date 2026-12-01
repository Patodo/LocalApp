import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { AppDataError } from "@localapp/app-foundation/app-data-errors";
import { readPageMeta } from "@localapp/app-foundation/page-storage";
import { withAppDataMaintenance } from "@localapp/app-foundation/app-data-maintenance";
import type { ApplicationDataSettingsHost } from "@localapp/dsh-app-platform/data-settings-routes";
import type { PostgresApplications } from "./postgres-apps.js";
import { exportPostgresAppSnapshot, restorePostgresAppSnapshot } from "./postgres-app-snapshot.js";

type PostgresBackups = NonNullable<ApplicationDataSettingsHost["postgresBackups"]>;
type BackupIdentity = Parameters<PostgresBackups["create"]>[1];

export function postgresAppBackups(
  command: string, apps: PostgresApplications, dataDir: string, maxBytes: number, restoreCommand?: string,
): PostgresBackups & {
  beforeReplace<T>(pageDir: string, identity: BackupIdentity, operation: (backupDirectory: string) => Promise<T>): Promise<T & { safetyBackupId: string }>;
} {
  const root = (pageDir: string) => path.join(pageDir,".postgres-backups");
  const notFound = () => new AppDataError("APP_BACKUP_NOT_FOUND","PostgreSQL backup not found");
  const idPattern = /^[a-f0-9-]{36}$/;
  const backupDir = (pageDir: string, id: string) => {
    if (!idPattern.test(id)) throw notFound();
    return path.join(root(pageDir),id);
  };

  async function checksum(file: string) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
  }
  async function backup(pageDir: string,
    identity: BackupIdentity,
    name?: string, source: "manual" | "automatic" = "manual",
  ) {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const staging = path.join(root(pageDir),".pending-"+id);
    await mkdir(staging,{ recursive:true,mode:0o700 });
    try {
      const schema = apps.schemaFor(identity.owner,identity.name);
      const { stream,size } = await exportPostgresAppSnapshot(command,schema,dataDir,maxBytes);
      const dump = path.join(staging,"application.dump");
      await pipeline(stream,createWriteStream(dump,{ flags:"wx",mode:0o600 }));
      const record = {
        id, name: typeof name === "string" ? name.trim().slice(0,120) || createdAt : createdAt,
        createdAt, size, source, format:"postgresql" as const, fileCount:0, fileSize:0,
      };
      await writeFile(path.join(staging,"backup.json"),JSON.stringify({ ...record,identity,schema,sha256:await checksum(dump) }),{ flag:"wx",mode:0o600 });
      await rename(staging,backupDir(pageDir,id));
      return record;
    } finally {
      await rm(staging,{ recursive:true,force:true });
    }
  }

  return {
    beforeReplace: (pageDir, identity, operation) => withAppDataMaintenance(pageDir, async () => {
      const safety = await backup(pageDir, identity, "同步前备份", "automatic");
      return { ...await operation(backupDir(pageDir,safety.id)), safetyBackupId: safety.id };
    }),
    async list(pageDir) {
      const entries = await readdir(root(pageDir),{ withFileTypes:true }).catch(error => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      const backups = await Promise.all(entries.filter(entry => entry.isDirectory() && idPattern.test(entry.name))
        .map(async entry => {
          try {
            return JSON.parse(await readFile(path.join(backupDir(pageDir,entry.name),"backup.json"),"utf8"));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw error;
          }
        }));
      return backups.filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    },
    create: (pageDir,identity,name) => withAppDataMaintenance(pageDir,() => backup(pageDir,identity,name)),
    restore: restoreCommand ? async (pageDir,identity,id) => {
      return withAppDataMaintenance(pageDir,async () => {
        const current = readPageMeta(dataDir,identity.owner,identity.name);
        if (current?.lifecycle?.status !== "offline" || current.currentVersion !== identity.version) {
          throw new AppDataError("APP_POSTGRES_RESTORE_REQUIRES_OFFLINE","Take the application offline before restoring its database");
        }
        const directory = backupDir(pageDir,id);
        const record = await readFile(path.join(directory,"backup.json"),"utf8").then(JSON.parse).catch(error => {
          if (error.code === "ENOENT") throw notFound();
          throw error;
        });
        const schema = apps.schemaFor(identity.owner,identity.name);
        const dump = path.join(directory,"application.dump");
        if (record.identity?.owner !== identity.owner || record.identity?.name !== identity.name ||
            record.identity?.version !== identity.version || record.schema !== schema ||
            record.sha256 !== await checksum(dump)) {
          throw new AppDataError("APP_DATABASE_SCHEMA_INCOMPATIBLE","Backup does not match the current application version or failed verification");
        }
        const safety = await backup(pageDir,identity,"恢复前备份","automatic");
        try { await restorePostgresAppSnapshot(restoreCommand,schema,dump); }
        catch { throw new AppDataError("APP_POSTGRES_RESTORE_FAILED","PostgreSQL restore failed"); }
        return safety.id;
      });
    } : undefined,
    async download(pageDir,id) {
      const handle = await open(path.join(backupDir(pageDir,id),"application.dump"),"r").catch(error => {
        if (error.code === "ENOENT") throw notFound();
        throw error;
      });
      try {
        return { stream:handle.createReadStream(),size:(await handle.stat()).size };
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
    async delete(pageDir,id) {
      await withAppDataMaintenance(pageDir,async () => {
        const directory = backupDir(pageDir,id);
        try { await readFile(path.join(directory,"backup.json")); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") throw notFound();
          throw error;
        }
        const removed = path.join(root(pageDir),".removed-"+id);
        await rename(directory,removed);
        await rm(removed,{ recursive:true,force:true });
      });
    },
  };
}
