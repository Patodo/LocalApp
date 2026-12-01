import { createWriteStream } from "node:fs";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createDataArchive, extractAndValidateDataArchive, type ArchiveLimits, type PostgresAppDataArchiveManifest } from "@localapp/app-foundation/app-data-archive";
import { AppDataError } from "@localapp/app-foundation/app-data-errors";
import { postgresImportGuardPath, withAppDataMaintenance } from "@localapp/app-foundation/app-data-maintenance";
import { readPageMeta } from "@localapp/app-foundation/page-storage";
import type { ApplicationDataSettingsHost } from "@localapp/dsh-app-platform/data-settings-routes";
import { deleteObject, listAppObjects, openObject, putObjectFromFile } from "./s3-client.js";
import type { PostgresApplications } from "./postgres-apps.js";
import { exportPostgresAppSnapshot, restorePostgresAppSnapshot } from "./postgres-app-snapshot.js";

type Identity = Parameters<NonNullable<ApplicationDataSettingsHost["postgresExport"]>>[1];
type ArchiveFile = { path: string; objectKey: string; contentType?: string };

export function postgresAppArchives(
  dumpCommand: string, apps: PostgresApplications, dataDir: string, limits: ArchiveLimits,
  signature?: {
    signManifest(manifest: PostgresAppDataArchiveManifest): string;
    verifyManifest(manifest: PostgresAppDataArchiveManifest): boolean;
  },
  restoreCommand?: string,
): Pick<ApplicationDataSettingsHost,"postgresExport" | "postgresImport"> {
  async function create(directory: string, application: Identity, postgresSchema: string) {
    const archivePath = path.join(directory,"application.zip");
    const databasePath = path.join(directory,"application.dump");
    const { stream } = await exportPostgresAppSnapshot(dumpCommand,postgresSchema,dataDir,limits.maxCompressedBytes);
    await pipeline(stream,createWriteStream(databasePath,{ flags:"wx",mode:0o600 }));
    const objects = await listAppObjects(application.owner,application.name);
    await createDataArchive({ outputPath:archivePath,databasePath,postgresSchema,application,
      objects,openObject,limits,signManifest:signature?.signManifest });
    await rm(databasePath,{force:true});
    return archivePath;
  }
  async function replaceFiles(application: Identity, files: ArchiveFile[]) {
    const current = await listAppObjects(application.owner,application.name);
    const desired = new Set(files.map(file => file.objectKey));
    for (const file of files) await putObjectFromFile(file.objectKey,file.path,file.contentType ?? "application/octet-stream");
    for (const file of current) if (!desired.has(file.key)) await deleteObject(file.key);
  }

  return {
    postgresExport: (pageDir,application) => withAppDataMaintenance(pageDir,async () => {
      const root = path.join(dataDir,".staging","postgres-app-archives");
      await mkdir(root,{ recursive:true,mode:0o700 });
      const directory = await mkdtemp(path.join(root,"archive-"));
      const cleanup = () => rm(directory,{ recursive:true,force:true });
      try {
        const archivePath = await create(directory,application,apps.schemaFor(application.owner,application.name));
        return {archivePath,cleanup};
      } catch (error) {
        await cleanup();
        throw error;
      }
    }),
    postgresImport: restoreCommand && signature ? (pageDir,application,archivePath) => withAppDataMaintenance(pageDir,async () => {
      const current = readPageMeta(dataDir,application.owner,application.name);
      if (current?.lifecycle?.status !== "offline" || current.currentVersion !== application.version) {
        throw new AppDataError("APP_POSTGRES_RESTORE_REQUIRES_OFFLINE","Take the application offline before importing data");
      }
      const schema = apps.schemaFor(application.owner,application.name);
      const directory = path.join(pageDir,".data-operations","postgres-import");
      const guard = postgresImportGuardPath(pageDir);
      const safetyArchive = path.join(directory,"application.zip");
      const validate = (input: string, target: string) => extractAndValidateDataArchive({
        archivePath:input,stagingDir:path.join(directory,target),expectedApplication:application,
        limits,postgres:{schema,version:application.version,verifyManifest:signature.verifyManifest},
      });
      async function recover() {
        const backup = await validate(safetyArchive,"rollback");
        await replaceFiles(application,backup.files);
        await restorePostgresAppSnapshot(restoreCommand!,schema,backup.databasePath);
      }
      if (await stat(guard).then(() => true,error => {
        if (error.code === "ENOENT") return false;
        throw error;
      })) {
        try { await recover(); }
        catch { throw new AppDataError("APP_DATA_ROLLBACK_FAILED","Could not recover the previous PostgreSQL data import"); }
      }
      await rm(directory,{recursive:true,force:true});
      let keepRecovery = false;
      try {
        const candidate = await validate(archivePath,"candidate");
        await create(directory,application,schema);
        await writeFile(guard,"restore pending\n",{flag:"wx",mode:0o600,flush:true});
        try {
          await replaceFiles(application,candidate.files);
          await restorePostgresAppSnapshot(restoreCommand,schema,candidate.databasePath);
        } catch {
          try { await recover(); }
          catch {
            keepRecovery = true;
            throw new AppDataError("APP_DATA_ROLLBACK_FAILED","Could not roll back the PostgreSQL data import");
          }
          throw new AppDataError("APP_POSTGRES_RESTORE_FAILED","PostgreSQL archive could not be restored");
        }
        await rm(guard,{force:true});
        return {
          databaseSize:candidate.manifest.database.size,fileCount:candidate.files.length,
          fileSize:candidate.manifest.files.reduce((total,file) => total+file.size,0),
        };
      } finally {
        if (!keepRecovery) await rm(directory,{recursive:true,force:true});
      }
    },{ recoverPostgresImport:true }) : undefined,
  };
}
