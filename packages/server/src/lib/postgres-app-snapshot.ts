import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export async function exportPostgresAppSnapshot(
  command: string, schema: string, dataDir: string, maxBytes: number,
) {
  if (!path.isAbsolute(command) || !/^app_[a-z0-9_]{1,48}$/.test(schema)) {
    throw new Error("Invalid PostgreSQL snapshot command or schema");
  }
  const spool = path.join(dataDir, ".staging", "postgres-snapshots");
  await mkdir(spool,{ recursive:true, mode:0o700 });
  const directory = await mkdtemp(path.join(spool,"snapshot-"));
  const file = path.join(directory,"application.dump");
  const cleanup = () => rm(directory,{ recursive:true, force:true });
  try {
    const signal = AbortSignal.timeout(120_000);
    const process = spawn(command,[schema],{ stdio:["ignore","pipe","ignore"],signal });
    const completion = new Promise<void>((resolve,reject) => {
      process.once("error",reject);
      process.once("close",code => code === 0 ? resolve() : reject(new Error("PostgreSQL snapshot command failed")));
    });
    let bytes = 0;
    const limit = new Transform({
      transform(chunk: Buffer,_encoding,done) {
        bytes += chunk.length;
        if (bytes > maxBytes) done(new Error("PostgreSQL snapshot exceeds the configured archive limit"));
        else done(null,chunk);
      },
    });
    try {
      await Promise.all([completion,pipeline(process.stdout,limit,createWriteStream(file,{ flags:"wx", mode:0o600 }),{signal})]);
    } catch (error) {
      process.kill("SIGKILL");
      await completion.catch(() => undefined);
      throw error;
    }
    const size = (await stat(file)).size;
    if (!size) throw new Error("PostgreSQL snapshot command produced no data");
    const stream = createReadStream(file);
    stream.once("close",() => { void cleanup().catch(() => undefined); });
    return { stream,size };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function restorePostgresAppSnapshot(command: string, schema: string, dump: string): Promise<void> {
  if (!path.isAbsolute(command) || !/^app_[a-z0-9_]{1,48}$/.test(schema)) {
    throw new Error("Invalid PostgreSQL restore command or schema");
  }
  const signal = AbortSignal.timeout(120_000);
  const process = spawn(command,[schema],{stdio:["pipe","ignore","ignore"],signal});
  const completion = new Promise<void>((resolve,reject) => {
    process.once("error",reject);
    process.once("close",code => code === 0 ? resolve() : reject(new Error("PostgreSQL restore command failed")));
  });
  try {
    await Promise.all([completion,pipeline(createReadStream(dump),process.stdin,{signal})]);
  } catch (error) {
    process.kill("SIGKILL");
    await completion.catch(() => undefined);
    throw error;
  }
}
