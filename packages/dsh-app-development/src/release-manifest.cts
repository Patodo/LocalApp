export type ReleaseAssetKind = "cli" | "desktop" | "npm";
export type ReleaseSignatureStatus = "signed" | "ad-hoc" | "unsigned" | "not-applicable";

interface ReleaseAssetMetadata {
  version: string;
  filename: string;
  url: string;
  size: number;
  sha256: string;
}

interface LegacyReleaseAsset extends ReleaseAssetMetadata {
  kind: "cli" | "desktop";
  os: string;
  arch: string;
  signature: ReleaseSignatureStatus;
}

interface NpmReleaseAsset extends ReleaseAssetMetadata {
  kind: "npm";
  package: "@patodo/localapp";
  os: "any";
  arch: "any";
  signature: "not-applicable";
}

export type ReleaseAsset = LegacyReleaseAsset | NpmReleaseAsset;

interface NativeAdapter {
  platform: string;
  arch: string;
  target: string;
}

interface ReleaseManifestMetadata {
  latest: string;
  min: string;
  generatedAt: string;
}

export type ReleaseManifest = ReleaseManifestMetadata & (
  | { schemaVersion: 1; assets: LegacyReleaseAsset[] }
  | { schemaVersion: 2; nativeAdapters: NativeAdapter[]; assets: [NpmReleaseAsset] }
);

export interface ReleaseManifestSnapshot {
  manifest: ReleaseManifest;
  fetchedAt: number;
  stale: boolean;
}

export interface ReleaseManifestProvider {
  get(): Promise<ReleaseManifestSnapshot>;
}

export class ReleaseManifestError extends Error {
  constructor(
    public readonly code:
      | "CLI_RELEASE_MANIFEST_INVALID"
      | "CLI_RELEASE_MANIFEST_UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "ReleaseManifestError";
  }
}

interface ReleaseManifestClientOptions {
  manifestUrl: string;
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  maxBytes?: number;
  cacheTtlMs?: number;
  staleTtlMs?: number;
  requestTimeoutMs?: number;
}

const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_STALE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const MAX_RELEASE_ASSET_BYTES = 512 * 1024 * 1024;
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const SAFE_FILENAME_PATTERN = /^[A-Za-z0-9._+-]+$/;

export class ReleaseManifestClient implements ReleaseManifestProvider {
  private readonly manifestUrl: string;
  private readonly fetcher: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly now: () => number;
  private readonly maxBytes: number;
  private readonly cacheTtlMs: number;
  private readonly staleTtlMs: number;
  private readonly requestTimeoutMs: number;
  private cache?: Omit<ReleaseManifestSnapshot, "stale">;

  constructor(options: ReleaseManifestClientOptions) {
    this.manifestUrl = options.manifestUrl;
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.staleTtlMs = options.staleTtlMs ?? DEFAULT_STALE_TTL_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  async get(): Promise<ReleaseManifestSnapshot> {
    if (!this.manifestUrl.trim()) {
      throw new ReleaseManifestError(
        "CLI_RELEASE_MANIFEST_UNAVAILABLE",
        "no CLI release manifest URL is configured",
      );
    }
    const sourceUrl = parseHttpsUrl(this.manifestUrl, "manifest URL");
    const now = this.now();
    if (this.cache && now - this.cache.fetchedAt <= this.cacheTtlMs) {
      return { ...this.cache, stale: false };
    }

    try {
      const response = await this.fetcher(sourceUrl.href, {
        redirect: "follow",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      if (!response.ok) {
        throw new Error(`manifest request returned ${response.status}`);
      }
      if (response.url) {
        parseHttpsUrl(response.url, "manifest response URL");
      }
      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > this.maxBytes) {
        throw new ReleaseManifestError(
          "CLI_RELEASE_MANIFEST_INVALID",
          "release manifest exceeds the configured byte limit",
        );
      }
      const body = await readBoundedBody(response, this.maxBytes);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        throw new ReleaseManifestError(
          "CLI_RELEASE_MANIFEST_INVALID",
          "release manifest is not valid JSON",
        );
      }
      const manifest = validateReleaseManifest(parsed, sourceUrl);
      this.cache = { manifest, fetchedAt: now };
      return { ...this.cache, stale: false };
    } catch (error) {
      if (this.cache && now - this.cache.fetchedAt <= this.staleTtlMs) {
        return { ...this.cache, stale: true };
      }
      if (error instanceof ReleaseManifestError) throw error;
      throw new ReleaseManifestError(
        "CLI_RELEASE_MANIFEST_UNAVAILABLE",
        "no validated CLI release manifest is currently available",
      );
    }
  }
}

export function findCliAsset(
  manifest: ReleaseManifest,
  target: { version: string; os?: string; arch?: string },
): ReleaseAsset | undefined {
  if (manifest.schemaVersion === 2) {
    if (target.version !== manifest.latest) return undefined;
    if (target.os === undefined && target.arch === undefined) return manifest.assets[0];

    const platform = target.os === "macos" ? "darwin" : target.os === "windows" ? "win32" : target.os;
    const arch = target.arch === "x86_64" ? "x64" : target.arch === "aarch64" ? "arm64" : target.arch;
    return manifest.nativeAdapters.some(adapter => adapter.platform === platform && adapter.arch === arch)
      ? manifest.assets[0] : undefined;
  }
  return manifest.assets.find(
    (asset) =>
      asset.kind === "cli"
      && asset.version === target.version
      && asset.os === target.os
      && asset.arch === target.arch,
  );
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ReleaseManifestError(
        "CLI_RELEASE_MANIFEST_INVALID",
        "release manifest exceeds the configured byte limit",
      );
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function validateReleaseManifest(value: unknown, sourceUrl: URL): ReleaseManifest {
  if (!isRecord(value)) return invalid("release manifest must be an object");
  const { schemaVersion } = value;
  if (schemaVersion !== 1 && schemaVersion !== 2) return invalid("unsupported release manifest schema");
  const keys = ["schemaVersion", "latest", "min", "generatedAt", "assets"];
  assertExactKeys(value, schemaVersion === 2 ? [...keys, "nativeAdapters"] : keys);
  if (!isSemver(value.latest) || !isSemver(value.min)) {
    return invalid("release versions must be semantic versions");
  }
  if (
    typeof value.generatedAt !== "string"
    || !Number.isFinite(Date.parse(value.generatedAt))
    || !Array.isArray(value.assets)
    || value.assets.length === 0
  ) {
    return invalid("release manifest metadata is incomplete");
  }

  const metadata = { latest: value.latest, min: value.min, generatedAt: value.generatedAt };
  if (schemaVersion === 2) {
    if (value.assets.length !== 1) return invalid("release manifest must contain one npm package");
    const asset = value.assets[0];
    if (!isRecord(asset)) return invalid("release asset must be an object");
    assertExactKeys(asset, [...ASSET_KEYS, "package"]);
    const npm = validateAssetMetadata(asset, sourceUrl);
    if (asset.kind !== "npm" || asset.package !== "@patodo/localapp" || asset.os !== "any" || asset.arch !== "any"
      || asset.signature !== "not-applicable" || npm.version !== metadata.latest || npm.filename !== `localapp-${npm.version}.tgz`) {
      return invalid("invalid LocalApp npm release asset");
    }

    return { ...metadata, schemaVersion, nativeAdapters: validateNativeAdapters(value.nativeAdapters),
      assets: [{ ...npm, kind: "npm", package: "@patodo/localapp", os: "any", arch: "any", signature: "not-applicable" }] };
  }

  const seen = new Set<string>();
  const assets = value.assets.map((asset): LegacyReleaseAsset => {
    if (!isRecord(asset)) return invalid("release asset must be an object");
    assertExactKeys(asset, ASSET_KEYS);
    const { kind, os, arch, signature } = asset;
    if (kind !== "cli" && kind !== "desktop") return invalid("invalid asset kind");
    if (!isSafeName(os) || !isSafeName(arch)) return invalid("invalid asset target");
    if (signature !== "signed" && signature !== "ad-hoc" && signature !== "unsigned" && signature !== "not-applicable") {
      return invalid("asset signature status is invalid");
    }
    const details = validateAssetMetadata(asset, sourceUrl);
    const key = `${kind}:${details.version}:${os}:${arch}`;
    if (seen.has(key)) return invalid("release manifest contains a duplicate target");
    seen.add(key);
    return { ...details, kind, os, arch, signature };
  });

  return { ...metadata, schemaVersion, assets };
}

const ASSET_KEYS = ["kind", "version", "os", "arch", "filename", "url", "size", "sha256", "signature"];

function validateAssetMetadata(asset: Record<string, unknown>, sourceUrl: URL): ReleaseAssetMetadata {
  const { version, filename, url, size, sha256 } = asset;
  if (!isSemver(version)) return invalid("invalid asset version");
  if (typeof filename !== "string" || !SAFE_FILENAME_PATTERN.test(filename)) return invalid("invalid asset filename");
  const assetUrl = parseHttpsUrl(url, "asset URL");
  if (assetUrl.origin !== sourceUrl.origin) return invalid("asset URL has an untrusted origin");
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || size > MAX_RELEASE_ASSET_BYTES) {
    return invalid("asset size is outside the supported range");
  }
  if (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)) return invalid("asset SHA-256 is invalid");
  return { version, filename, url: assetUrl.href, size, sha256 };
}

function validateNativeAdapters(value: unknown): NativeAdapter[] {
  if (!Array.isArray(value) || value.length === 0) return invalid("release native adapter list is missing");
  const seen = new Set<string>();
  return value.map(candidate => {
    if (!isRecord(candidate)) return invalid("invalid native adapter target");
    assertExactKeys(candidate, ["platform", "arch", "target"]);
    const { platform, arch, target } = candidate;
    if (!isSafeName(platform) || !isSafeName(arch) || target !== `${platform}-${arch}` || seen.has(target)) {
      return invalid("invalid or duplicate native adapter target");
    }
    seen.add(target);
    return { platform, arch, target };
  });
}

function parseHttpsUrl(value: unknown, label: string): URL {
  try {
    if (typeof value !== "string") throw new Error();
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error();
    return url;
  } catch {
    throw new ReleaseManifestError(
      "CLI_RELEASE_MANIFEST_INVALID",
      `${label} must be an HTTPS URL without embedded credentials`,
    );
  }
}

function assertExactKeys(value: Record<string, unknown>, expected: string[]): void {
  const actual = Object.keys(value).sort();
  const allowed = [...expected].sort();
  if (actual.length !== allowed.length || actual.some((key, index) => key !== allowed[index])) {
    invalid("release manifest contains unknown or missing fields");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSemver(value: unknown): value is string {
  return typeof value === "string" && SEMVER_PATTERN.test(value);
}

function isSafeName(value: unknown): value is string {
  return typeof value === "string" && SAFE_NAME_PATTERN.test(value);
}

function invalid(message: string): never {
  throw new ReleaseManifestError("CLI_RELEASE_MANIFEST_INVALID", message);
}
