import { createHmac } from "crypto";

type ManifestPathResolutionInput = {
  manifestPath: string | null | undefined;
  legacyManifestUrl: string | null | undefined;
  cdnBaseUrl: string | null | undefined;
};

type ManifestPathResolutionSuccess = {
  ok: true;
  manifestPath: string;
};

type ManifestPathResolutionFailure = {
  ok: false;
  error: string;
};

export type ManifestPathResolutionResult =
  | ManifestPathResolutionSuccess
  | ManifestPathResolutionFailure;

const ALLOWED_MANIFEST_PATH = /^\/[A-Za-z0-9/_\-.]+$/;

function reject(error: string): ManifestPathResolutionFailure {
  return {
    ok: false,
    error,
  };
}

function normalizePathSlashes(pathname: string): string {
  return pathname.replace(/\/{2,}/g, "/");
}

function validateManifestPath(rawPath: string): ManifestPathResolutionResult {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return reject("Missing HLS manifest path.");
  }
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return reject("Manifest path must be an absolute path starting with '/'.");
  }
  if (trimmed.includes("\\") || trimmed.includes("..")) {
    return reject("Manifest path contains invalid path traversal characters.");
  }
  if (trimmed.includes("//")) {
    return reject("Manifest path cannot contain repeated slashes.");
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    return reject("Manifest path must not contain query or hash values.");
  }
  if (trimmed.includes("://")) {
    return reject("Manifest path must not include protocol or hostname.");
  }
  if (/%2e/i.test(trimmed) || /%2f/i.test(trimmed)) {
    return reject("Manifest path contains encoded traversal components.");
  }
  if (!ALLOWED_MANIFEST_PATH.test(trimmed)) {
    return reject("Manifest path contains unsupported characters.");
  }
  if (!trimmed.startsWith("/screenings/")) {
    return reject("Manifest path must start with /screenings/.");
  }
  if (!trimmed.toLowerCase().endsWith("/master.m3u8")) {
    return reject("Manifest path must end with /master.m3u8.");
  }
  return {
    ok: true,
    manifestPath: trimmed,
  };
}

function extractPathFromLegacyUrl(
  legacyManifestUrl: string,
  cdnBaseUrl: string | null | undefined,
): ManifestPathResolutionResult {
  if (!cdnBaseUrl) {
    return reject("BUNNY_CDN_BASE_URL is required for legacy manifest URL migration.");
  }

  let legacyUrl: URL;
  let baseUrl: URL;

  try {
    legacyUrl = new URL(legacyManifestUrl);
    baseUrl = new URL(cdnBaseUrl);
  } catch {
    return reject("Invalid manifest URL or CDN base URL.");
  }

  if (legacyUrl.origin !== baseUrl.origin) {
    return reject("Legacy manifest URL host does not match BUNNY_CDN_BASE_URL.");
  }
  if (legacyUrl.search || legacyUrl.hash) {
    return reject("Legacy manifest URL must not contain query or hash values.");
  }

  return validateManifestPath(legacyUrl.pathname);
}

export function resolveManifestPath(
  input: ManifestPathResolutionInput,
): ManifestPathResolutionResult {
  if (input.manifestPath) {
    return validateManifestPath(input.manifestPath);
  }
  if (input.legacyManifestUrl) {
    return extractPathFromLegacyUrl(input.legacyManifestUrl, input.cdnBaseUrl);
  }
  return reject("Missing HLS manifest configuration for this screening.");
}

function ensureDirectoryTokenPath(manifestPath: string): string {
  const lastSlashIndex = manifestPath.lastIndexOf("/");
  if (lastSlashIndex <= 0) {
    return "/";
  }

  let directory = manifestPath.slice(0, lastSlashIndex + 1);
  if (!directory.startsWith("/")) {
    directory = `/${directory}`;
  }
  if (!directory.endsWith("/")) {
    directory = `${directory}/`;
  }
  return normalizePathSlashes(directory);
}

type SignManifestInput = {
  cdnBaseUrl: string;
  manifestPath: string;
  tokenKey: string;
  expiresInSeconds: number;
  nowUnixMs?: number;
};

/**
 * Signs the film's folder and puts the signature into the path. Players resolve
 * the addresses in a playlist against its own address, so every part inherits
 * the signature. Apple's player can't add one, and a query is not inherited.
 * https://bunny.net/docs/cdn/security/token-authentication/advanced.md
 */
export function createSignedBunnyManifestUrl({
  cdnBaseUrl,
  manifestPath,
  tokenKey,
  expiresInSeconds,
  nowUnixMs = Date.now(),
}: SignManifestInput): string {
  const validated = validateManifestPath(manifestPath);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const { origin } = new URL(cdnBaseUrl);
  const expires = Math.floor(nowUnixMs / 1000) + Math.max(60, expiresInSeconds);
  const tokenPath = ensureDirectoryTokenPath(validated.manifestPath);
  const signature = createHmac("sha256", tokenKey)
    .update(`${tokenPath}${expires}token_path=${tokenPath}`, "utf8")
    .digest("base64url");
  return `${origin}/bcdn_token=HS256-${signature}&token_path=${encodeURIComponent(tokenPath)}&expires=${expires}${validated.manifestPath}`;
}
