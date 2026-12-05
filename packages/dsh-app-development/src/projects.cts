import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "sql.js";
export interface DevelopmentPersistence { database(): Database; flush(): void; }
import { resolveWorkspacePath } from "@localapp/dsh-app-platform/workspace-path";
import { getPageMetaPath, type PageMeta } from "@localapp/dsh-app-platform/page-storage";
import { validateName } from "@localapp/dsh-app-platform/validate-name";

export class DevelopmentError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
export type SourceFile = string | { encoding: "base64"; content: string };
export function sourceBytes(content: SourceFile): Buffer {
  if (typeof content === "string") return Buffer.from(content, "utf8");
  if (!content || content.encoding !== "base64" || typeof content.content !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content.content)) throw new DevelopmentError("二进制源码编码无效");
  return Buffer.from(content.content, "base64");
}
export function sourceDisplay(content: SourceFile | null): string | null {
  return content === null ? null : typeof content === "string" ? content : `[二进制文件 sha256:${contentHash(sourceBytes(content))}]`;
}
export interface DevelopmentProject {
  id: string;
  ownerId: string;
  name: string;
  createdAt: string;
}
export interface SourceVersion {
  id: string;
  projectId: string;
  message: string;
  createdAt: string;
  digest: string;
}
export interface ProjectMetadata {
  list(ownerId: string): Promise<DevelopmentProject[]>;
  get(id: string, ownerId: string): Promise<DevelopmentProject | null>;
  findById?(id: string): Promise<DevelopmentProject | null>;
  listOtherOwners?(user: string): Promise<DevelopmentProject[]>;
  create(project: DevelopmentProject, initial: SourceVersion, files: string): Promise<void>;
  rename(id: string, ownerId: string, name: string): Promise<boolean>;
  versions(id: string, ownerId: string): Promise<SourceVersion[]>;
  snapshot(version: SourceVersion, ownerId: string, files: string): Promise<SourceVersion>;
  versionFiles(id: string, ownerId: string, version: string): Promise<string | null>;
}
const excluded = new Set([
  "node_modules",
  ".git",
  "dist",
  ".npm",
  ".pnpm",
  ".cache",
  ".next",
  "coverage",
  ".tmp",
  "tmp",
  ".localapp-public-skills",
  ".localapp-attachments",
]);
const MAX_FILE = 2 * 1024 * 1024,
  MAX_SOURCE = 32 * 1024 * 1024,
  MAX_FILES = 5000;
export const contentHash = (content: string | Buffer) =>
  createHash("sha256").update(content).digest("hex");
function allowed(relative: string) {
  const parts = relative.split("/");
  return (
    relative.length > 0 &&
    !relative.includes("\\") &&
    !parts.some(
      (p) =>
        !p ||
        p === "." ||
        p === ".." ||
        excluded.has(p) ||
        p === ".env" ||
        p.startsWith(".env.") ||
        p === ".npmrc" ||
        p.endsWith(".pem") ||
        p.endsWith(".key"),
    ) &&
    !relative.startsWith(".localapp/")
  );
}
export function canDevelopApplication(dataDir: string, owner: string, name: string, user: string): boolean {
  if (owner === user) return true;
  if (!user || !/^[a-zA-Z0-9_-]{1,80}$/.test(owner) || validateName(name)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(getPageMetaPath(dataDir, owner, name), "utf8")) as PageMeta;
    return meta?.userId === owner && Array.isArray(meta.coDevelopers) && meta.coDevelopers.includes(user);
  } catch {
    return false;
  }
}
export class ProjectStore {
private rows<T>(sql: string, args: string[] = []): T[] {
  const stmt = this.persistence.database().prepare(sql);
  try {
    stmt.bind(args);
    const result: T[] = [];
    while (stmt.step()) result.push(stmt.getAsObject() as unknown as T);
    return result;
  } finally {
    stmt.free();
  }
}

  readonly directory: string;
  private readonly locks = new Map<string, symbol>();
  constructor(
    private readonly dataDir: string,
    private readonly persistence: DevelopmentPersistence,
    private readonly metadata?: ProjectMetadata,
  ) {
    this.directory = path.join(dataDir, "development", "projects");
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    if (metadata) return;
    this.persistence.database()
      .run(`CREATE TABLE IF NOT EXISTS development_projects(id TEXT PRIMARY KEY, ownerId TEXT NOT NULL, name TEXT NOT NULL, createdAt TEXT NOT NULL, UNIQUE(ownerId,name));
CREATE TABLE IF NOT EXISTS development_versions(id TEXT PRIMARY KEY, projectId TEXT NOT NULL, message TEXT NOT NULL, createdAt TEXT NOT NULL, digest TEXT NOT NULL, files TEXT NOT NULL);`);
    this.persistence.flush();
  }
  list(ownerId: string, includeDrafts = false) {
    return this.rows<DevelopmentProject>(
      "SELECT * FROM development_projects WHERE ownerId=? ORDER BY createdAt DESC", [ownerId],
    ).filter(project => includeDrafts || this.isReady(project));
  }
  private isReady(project: DevelopmentProject) {
    const file = path.join(this.directory, project.id, "creation.json");
    return !fs.existsSync(file) || JSON.parse(fs.readFileSync(file, "utf8")).state === "ready";
  }
  async listAsync(ownerId: string, includeDrafts = false) {
    if (!this.metadata) return this.list(ownerId, includeDrafts);
    return (await this.metadata.list(ownerId)).filter(project => includeDrafts || this.isReady(project));
  }
  private sharedWith(project: DevelopmentProject, user: string) {
    return canDevelopApplication(this.dataDir, project.ownerId, project.name, user) && this.isReady(project);
  }
  async listAccessibleAsync(user: string) {
    const own = await this.listAsync(user);
    const candidates = this.metadata
      ? await this.metadata.listOtherOwners?.(user) ?? []
      : this.rows<DevelopmentProject>("SELECT * FROM development_projects WHERE ownerId<>? ORDER BY createdAt DESC", [user]);
    return [...own, ...candidates.filter(project => this.sharedWith(project, user))];
  }
  async getAsync(id: string, user: string) {
    const project = this.metadata
      ? await this.metadata.get(id, user) ?? await this.metadata.findById?.(id)
      : this.rows<DevelopmentProject>("SELECT * FROM development_projects WHERE id=?", [id])[0];
    if (!project || (project.ownerId !== user && !this.sharedWith(project, user))) {
      throw new DevelopmentError("Project not found", 404);
    }
    return project;
  }
  async workspaceAsync(id: string, ownerId: string) {
    await this.getAsync(id, ownerId);
    return path.join(this.directory, id, "workspace");
  }
  async createAsync(ownerId: string, name: string, files: Record<string, SourceFile>) {
    if (!this.metadata) return this.create(ownerId, name, files);
    const error = validateName(name);
    if (error) throw new DevelopmentError(error);
    const project = { id: randomUUID(), ownerId, name, createdAt: new Date().toISOString() };
    const root = path.join(this.directory, project.id, "workspace");
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    try {
      for (const [file, content] of Object.entries(files)) {
        if (allowed(file)) this.save(root, file, content);
      }
      const { version, encoded } = this.captureVersion(root, project.id, "创建项目");
      await this.metadata.create(project, version, encoded);
      return project;
    } catch (error) {
      fs.rmSync(path.dirname(root), { recursive: true, force: true });
      if ((error as { code?: string }).code === "23505") throw new DevelopmentError("项目名称已存在", 409);
      throw error;
    }
  }
  get(id: string, ownerId: string) {
    const p = this.rows<DevelopmentProject>(
      "SELECT * FROM development_projects WHERE id=? AND ownerId=?",
      [id, ownerId],
    )[0];
    if (!p) throw new DevelopmentError("Project not found", 404);
    return p;
  }
  workspace(id: string, ownerId: string) {
    this.get(id, ownerId);
    return path.join(this.directory, id, "workspace");
  }
  create(ownerId: string, name: string, files: Record<string, SourceFile>) {
    const error = validateName(name);
    if (error) throw new DevelopmentError(error);
    if (this.list(ownerId).some((p) => p.name === name))
      throw new DevelopmentError("项目名称已存在", 409);
    const p: DevelopmentProject = {
      id: randomUUID(),
      ownerId,
      name,
      createdAt: new Date().toISOString(),
    };
    const root = path.join(this.directory, p.id, "workspace");
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    try {
      for (const [file, content] of Object.entries(files)) {
        if (!allowed(file)) continue;
        this.save(root, file, content);
      }
      this.persistence.database().run("INSERT INTO development_projects VALUES(?,?,?,?)", [
        p.id,
        ownerId,
        name,
        p.createdAt,
      ]);
      this.snapshot(p.id, ownerId, "创建项目");
      this.persistence.flush();
      return p;
    } catch (e) {
      this.persistence.database().run("DELETE FROM development_projects WHERE id=?", [p.id]);
      fs.rmSync(path.dirname(root), { recursive: true, force: true });
      this.persistence.flush();
      throw e;
    }
  }
  nameDraft(id: string, user: string, name: string, description: string) {
    const project = this.get(id, user);
    if (validateName(name) || this.list(user).some(p => p.id !== id && p.name === name)) throw new DevelopmentError("应用名称无效或已存在", 409);
    this.writeDraftName(this.workspace(id, user), name, description);
    this.persistence.database().run("UPDATE development_projects SET name=? WHERE id=? AND ownerId=?", [name, project.id, user]);
    this.snapshot(id, user, "确认应用名称"); this.persistence.flush();
  }
  async nameDraftAsync(id: string, user: string, name: string, description: string) {
    if (!this.metadata) return this.nameDraft(id, user, name, description);
    const root = await this.workspaceAsync(id, user);
    if (validateName(name)) throw new DevelopmentError("应用名称无效", 409);
    if (!await this.metadata.rename(id, user, name)) throw new DevelopmentError("Project not found", 404);
    this.writeDraftName(root, name, description);
    await this.snapshotAsync(id, user, "确认应用名称");
  }
  private writeDraftName(root: string, name: string, description: string) {
    const manifest = JSON.parse(this.readAt(root, "manifest.json").content);
    const pkg = JSON.parse(this.readAt(root, "package.json").content);
    manifest.name = name;
    manifest.description = description;
    pkg.name = name;
    this.save(root, "manifest.json", JSON.stringify(manifest, null, 2));
    this.save(root, "package.json", JSON.stringify(pkg, null, 2));
  }
  read(id: string, user: string, relative: string) {
    return this.readAt(this.workspace(id, user), relative);
  }
  async readAsync(id: string, user: string, relative: string) {
    return this.readAt(await this.workspaceAsync(id, user), relative);
  }
  private readAt(root: string, relative: string) {
    if (!allowed(relative)) throw new DevelopmentError("不允许访问此文件");
    const file = resolveWorkspacePath(root, relative);
    if (!fs.existsSync(file)) throw new DevelopmentError("文件不存在", 404);
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_FILE)
      throw new DevelopmentError("文件过大或不是普通文件");
    const fileBytes = fs.readFileSync(file);
    const content = fileBytes.toString("utf8");
    if (content.includes("\0") || !Buffer.from(content, "utf8").equals(fileBytes))
      throw new DevelopmentError("二进制文件不支持文本编辑");
    return { path: relative, content, hash: contentHash(content) };
  }
  write(
    id: string,
    user: string,
    relative: string,
    content: string,
    expectedHash: string | null,
  ) {
    this.assertIdle(id, user);
    this.writeAt(this.workspace(id, user), relative, content, expectedHash);
  }
  async writeAsync(id: string, user: string, relative: string, content: string, expectedHash: string | null) {
    const root = await this.workspaceAsync(id, user);
    this.assertUnlocked(id);
    this.writeAt(root, relative, content, expectedHash);
  }
  private writeAt(root: string, relative: string, content: string, expectedHash: string | null) {
    if (!allowed(relative)) throw new DevelopmentError("不允许访问此文件");
    const file = resolveWorkspacePath(root, relative);
    const current = fs.existsSync(file)
      ? this.readAt(root, relative).hash
      : null;
    if (current !== expectedHash)
      throw new DevelopmentError("文件已改变，请重新读取后保存，避免冲突", 409);
    this.save(root, relative, content);
  }
  private save(root: string, relative: string, content: SourceFile) {
    if (typeof content === "string" && content.includes("\0")) throw new DevelopmentError("文本文件包含二进制内容");
    const bytes = sourceBytes(content);
    if (bytes.length > MAX_FILE) throw new DevelopmentError("文件超过大小限制");
    const file = resolveWorkspacePath(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = path.join(path.dirname(file), `.save-${randomUUID()}`);
    try {
      fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  files(id: string, user: string) {
    return Object.keys(this.capture(this.workspace(id, user)));
  }
  sourceFiles(id: string, user: string) { return this.capture(this.workspace(id, user)); }
  async sourceFilesAsync(id: string, user: string) {
    return this.capture(await this.workspaceAsync(id, user));
  }
  exportSource(id: string, user: string) {
    const unlock = this.lock(id, user);
    try {
      const project = this.get(id, user);
      const files = this.sourceFiles(id, user);
      return { project, files, digest: contentHash(JSON.stringify(files)) };
    } finally { unlock(); }
  }
  async exportSourceAsync(id: string, user: string) {
    const project = await this.getAsync(id, user);
    const unlock = this.lockWorkspace(id);
    try {
      const files = this.capture(path.join(this.directory, id, "workspace"));
      return { project, files, digest: contentHash(JSON.stringify(files)) };
    } finally {
      unlock();
    }
  }
  private capture(root: string) {
    const files: Record<string, SourceFile> = {};
    let bytes = 0,
      count = 0;
    const walk = (dir: string) => {
      for (const entry of fs
        .readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))) {
        const abs = path.join(dir, entry.name),
          rel = path.relative(root, abs).split(path.sep).join("/");
        if (!allowed(rel)) continue;
        if (entry.isSymbolicLink())
          throw new DevelopmentError("源码不能包含符号链接");
        if (entry.isDirectory()) walk(abs);
        else if (entry.isFile()) {
          const stat = fs.statSync(abs);
          bytes += stat.size;
          if (++count > MAX_FILES || bytes > MAX_SOURCE || stat.size > MAX_FILE)
            throw new DevelopmentError("项目源码超过大小限制");
          const fileBytes = fs.readFileSync(abs);
          const text = fileBytes.toString("utf8");
          files[rel] = !text.includes("\0") && Buffer.from(text, "utf8").equals(fileBytes) ? text : { encoding: "base64", content: fileBytes.toString("base64") };
        }
      }
    };
    walk(root);
    return files;
  }
  versions(id: string, user: string) {
    this.get(id, user);
    return this.rows<SourceVersion>(
      "SELECT id,projectId,message,createdAt,digest FROM development_versions WHERE projectId=? ORDER BY rowid DESC",
      [id],
    );
  }
  async versionsAsync(id: string, user: string) {
    const project = await this.getAsync(id, user);
    if (!this.metadata) return this.versions(id, project.ownerId);
    return this.metadata.versions(id, project.ownerId);
  }
  snapshot(id: string, user: string, message: string) {
    const { version: v, encoded } = this.captureVersion(this.workspace(id, user), id, message);
    const previous = this.versions(id, user)[0];
    if (previous?.digest === v.digest) return previous;
    this.persistence.database().run("INSERT INTO development_versions VALUES(?,?,?,?,?,?)", [
      v.id,
      id,
      message,
      v.createdAt,
      v.digest,
      encoded,
    ]);
    this.persistence.flush();
    return v;
  }
  private captureVersion(root: string, projectId: string, message: string) {
    const encoded = JSON.stringify(this.capture(root));
    const version: SourceVersion = {
      id: randomUUID(),
      projectId,
      message,
      createdAt: new Date().toISOString(),
      digest: contentHash(encoded),
    };
    return { version, encoded };
  }
  async snapshotAsync(id: string, user: string, message: string) {
    const project = await this.getAsync(id, user);
    if (!this.metadata) return this.snapshot(id, project.ownerId, message);
    const root = path.join(this.directory, id, "workspace");
    const { version, encoded } = this.captureVersion(root, id, message);
    return this.metadata.snapshot(version, project.ownerId, encoded);
  }
  async versionFilesAsync(id: string, user: string, version: string): Promise<Record<string, SourceFile>> {
    const project = await this.getAsync(id, user);
    if (!this.metadata) return this.versionFiles(id, project.ownerId, version);
    const files = await this.metadata.versionFiles(id, project.ownerId, version);
    if (files === null) throw new DevelopmentError("源码版本不存在", 404);
    return JSON.parse(files);
  }
  versionFiles(
    id: string,
    user: string,
    version: string,
  ): Record<string, SourceFile> {
    this.get(id, user);
    const v = this.rows<{ files: string }>(
      "SELECT files FROM development_versions WHERE projectId=? AND id=?",
      [id, version],
    )[0];
    if (!v) throw new DevelopmentError("源码版本不存在", 404);
    return JSON.parse(v.files);
  }
  restore(id: string, user: string, version: string) {
    this.assertIdle(id, user);
    const files = this.versionFiles(id, user, version);
    this.snapshot(id, user, "恢复前自动保存");
    const root = this.workspace(id, user);
    const old = this.installRestoredFiles(root, files);
    fs.rmSync(old, { recursive: true, force: true });
    return this.snapshot(id, user, "恢复源码");
  }
  async restoreAsync(id: string, user: string, version: string) {
    const project = await this.getAsync(id, user);
    if (!this.metadata) return this.restore(id, project.ownerId, version);
    const root = path.join(this.directory, id, "workspace");
    const unlock = this.lockWorkspace(id);
    try {
      const files = await this.versionFilesAsync(id, user, version);
      await this.snapshotAsync(id, user, "恢复前自动保存");
      const old = this.installRestoredFiles(root, files);
      let snapshot: SourceVersion;
      try {
        snapshot = await this.snapshotAsync(id, user, "恢复源码");
      } catch (error) {
        fs.rmSync(root, { recursive: true });
        fs.renameSync(old, root);
        throw error;
      }
      fs.rmSync(old, { recursive: true, force: true });
      return snapshot;
    } finally {
      unlock();
    }
  }
  private installRestoredFiles(root: string, files: Record<string, SourceFile>) {
    const stage = path.join(path.dirname(root), `restore-${randomUUID()}`);
    fs.mkdirSync(stage);
    const old = root + "-" + randomUUID();
    try {
      for (const [file, content] of Object.entries(files))
        this.save(stage, file, content);
      fs.renameSync(root, old);
      try {
        fs.renameSync(stage, root);
      } catch (e) {
        fs.renameSync(old, root);
        throw e;
      }
      return old;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  replaceSource(id: string, user: string, files: Record<string, SourceFile>, expectedDigest: string) {
    const project = this.get(id, user);
    const unlock = this.lockWorkspace(id);
    try {
      const replacement = this.stageReplacement(project, files, expectedDigest);
      let version: SourceVersion;
      try {
        version = this.snapshot(id, user, "同步本地源码");
      } catch (error) {
        replacement.rollback();
        throw error;
      }
      replacement.commit();
      return { version, digest: version.digest };
    } finally {
      unlock();
    }
  }
  async replaceSourceAsync(id: string, user: string, files: Record<string, SourceFile>, expectedDigest: string) {
    const project = await this.getAsync(id, user);
    if (!this.metadata) return this.replaceSource(id, project.ownerId, files, expectedDigest);
    const unlock = this.lockWorkspace(id);
    try {
      const replacement = this.stageReplacement(project, files, expectedDigest);
      let version: SourceVersion;
      try {
        version = await this.snapshotAsync(id, user, "同步本地源码");
      } catch (error) {
        replacement.rollback();
        throw error;
      }
      replacement.commit();
      return { version, digest: version.digest };
    } finally {
      unlock();
    }
  }
  private stageReplacement(project: DevelopmentProject, files: Record<string, SourceFile>, expectedDigest: string) {
    const root = path.join(this.directory, project.id, "workspace");
    const current = this.capture(root);
    if (contentHash(JSON.stringify(current)) !== expectedDigest)
      throw new DevelopmentError("服务端源码已改变，请重新拉取并合并", 409);
    if (!files || typeof files !== "object" || Array.isArray(files) || Object.keys(files).length > MAX_FILES || Buffer.byteLength(JSON.stringify(files)) > MAX_SOURCE)
      throw new DevelopmentError("源码超过限制");
    for (const file of Object.keys(files)) {
      if (!allowed(file)) throw new DevelopmentError("不允许同步此文件");
    }
    let manifest, pkg;
    try {
      manifest = JSON.parse(sourceBytes(files["manifest.json"]).toString());
      pkg = JSON.parse(sourceBytes(files["package.json"]).toString());
    } catch {
      throw new DevelopmentError("源码缺少 manifest.json 或 package.json");
    }
    if (manifest.name !== project.name || !pkg.scripts?.test || !pkg.scripts?.build)
      throw new DevelopmentError("应用名称不匹配或缺少 test/build 脚本");
    const stage = root + "-stage-" + randomUUID();
    const old = root + "-old-" + randomUUID();
    try {
      fs.cpSync(root, stage, { recursive: true, dereference: false });
      for (const file of Object.keys(current)) fs.rmSync(resolveWorkspacePath(stage, file));
      for (const [file, content] of Object.entries(files)) this.save(stage, file, content);
      this.capture(stage);
      fs.renameSync(root, old);
      try {
        fs.renameSync(stage, root);
      } catch (error) {
        fs.renameSync(old, root);
        throw error;
      }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    return {
      commit: () => fs.rmSync(old, { recursive: true, force: true }),
      rollback: () => {
        fs.rmSync(root, { recursive: true });
        fs.renameSync(old, root);
      },
    };
  }
  assertIdle(id: string, user: string) {
    this.get(id, user);
    this.assertUnlocked(id);
  }
  async assertIdleAsync(id: string, user: string) {
    await this.getAsync(id, user);
    this.assertUnlocked(id);
  }
  private assertUnlocked(id: string) {
    if (this.locks.has(id))
      throw new DevelopmentError("项目正在占用，请先停止当前任务", 409);
  }
  lock(id: string, user: string) {
    this.get(id, user);
    return this.lockWorkspace(id);
  }
  async lockAsync(id: string, user: string) {
    await this.getAsync(id, user);
    return this.lockWorkspace(id);
  }
  private lockWorkspace(id: string) {
    this.assertUnlocked(id);
    const token = Symbol();
    this.locks.set(id, token);
    return () => {
      if (this.locks.get(id) === token) this.locks.delete(id);
    };
  }
  busy(id: string, user: string) {
    this.get(id, user);
    return this.locks.has(id);
  }
  async busyAsync(id: string, user: string) {
    await this.getAsync(id, user);
    return this.locks.has(id);
  }
}
