import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { deleteObject, listAppObjects, openObject, putObjectFromFile } from "./s3-client.js";

interface Scope { owner: string; app: string; directory: string }
interface ContentFile { name: string; contentType: string; uploader?: string; size: number }
interface Limits { maxFileEntries: number; maxExpandedBytes: number }

async function stage(scope: Scope, directory: string, limits: Limits) {
  const prefix = scope.owner + "/" + scope.app + "/";
  const objects = (await listAppObjects(scope.owner, scope.app)).filter(file => file.key.startsWith(prefix));
  if (objects.length > limits.maxFileEntries || objects.reduce((sum, file) => sum + file.size, 0) > limits.maxExpandedBytes) {
    throw new Error("预览附件超过复制大小限制");
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const files: ContentFile[] = [];
  for (const file of objects) {
    const name = file.key.slice(prefix.length);
    if (!/^[0-9a-f]{20}\.[a-z0-9]+$/i.test(name)) throw new Error("应用附件名称无效");
    const object = await openObject(file.key);
    if (!object) throw new Error("复制时应用附件已不存在");
    const target = path.join(directory, name);
    await pipeline(object.body, createWriteStream(target, { flags: "wx", mode: 0o600 }));
    if ((await stat(target)).size !== file.size) throw new Error("复制时应用附件大小已改变");
    const uploader = await readFile(path.join(scope.directory, ".content-access", name + ".json"), "utf8")
      .then(value => JSON.parse(value).user as string | undefined)
      .catch(error => { if (error.code !== "ENOENT") throw error; return undefined; });
    files.push({ name, contentType: object.contentType ?? "application/octet-stream", size: file.size, uploader });
  }
  await writeFile(path.join(directory, "files.json"), JSON.stringify(files), { flag: "wx", mode: 0o600 });
  return files;
}

async function replace(scope: Scope, directory: string, files: ContentFile[]) {
  const prefix = scope.owner + "/" + scope.app + "/";
  const current = (await listAppObjects(scope.owner, scope.app)).filter(file => file.key.startsWith(prefix));
  const index = path.join(scope.directory, ".content-access");
  const wanted = new Set(files.map(file => file.name));
  await mkdir(index, { recursive: true, mode: 0o700 });
  for (const file of files) {
    await putObjectFromFile(prefix + file.name, path.join(directory, file.name), file.contentType);
    if (file.uploader) await writeFile(path.join(index, file.name + ".json"), JSON.stringify({ user: file.uploader }), { mode: 0o600 });
    else await rm(path.join(index, file.name + ".json"), { force: true });
  }
  for (const file of current) {
    const name = file.key.slice(prefix.length);
    if (!wanted.has(name)) {
      if (!/^[0-9a-f]{20}\.[a-z0-9]+$/i.test(name)) throw new Error("预览附件名称无效");
      await deleteObject(file.key);
    }
  }
  for (const file of await readdir(index)) {
    if (/^[0-9a-f]{20}\.[a-z0-9]+\.json$/i.test(file) && !wanted.has(file.slice(0, -5))) {
      await rm(path.join(index, file), { force: true });
    }
  }
}

export async function copyPostgresPreviewContent<T>(
  production: Scope, preview: Scope, backupDirectory: string, limits: Limits, copyDatabase: () => Promise<T>,
) {
  const backup = path.join(backupDirectory, "content");
  const candidate = path.join(backupDirectory, ".incoming-content");
  const previous = await stage(preview, backup, limits);
  try {
    const files = await stage(production, candidate, limits);
    try {
      await replace(preview, candidate, files);
      const result = await copyDatabase();
      return { ...result, fileCount: files.length, fileSize: files.reduce((sum, file) => sum + file.size, 0) };
    } catch (error) {
      try { await replace(preview, backup, previous); }
      catch (rollback) { throw new AggregateError([error, rollback], "无法恢复预览附件"); }
      throw error;
    }
  } finally {
    await rm(candidate, { recursive: true, force: true });
  }
}
