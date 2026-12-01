import { createHmac, timingSafeEqual } from "node:crypto";
import type { PostgresAppDataArchiveManifest } from "@localapp/app-foundation/app-data-archive";

export function postgresArchiveSignature(key: Buffer) {
  if (key.length !== 32) throw new Error("PostgreSQL archive signing key must be exactly 32 bytes");
  function signManifest({ signature: _signature, ...manifest }: PostgresAppDataArchiveManifest): string {
    return createHmac("sha256",key).update("localapp-postgres-data-v2\0").update(JSON.stringify(manifest)).digest("hex");
  }
  return {
    signManifest,
    verifyManifest(manifest: PostgresAppDataArchiveManifest): boolean {
      const signature = manifest.signature;
      if (typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) return false;
      return timingSafeEqual(Buffer.from(signature,"hex"),Buffer.from(signManifest(manifest),"hex"));
    },
  };
}
