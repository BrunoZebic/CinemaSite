import { readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildAuthKeySet, redactText } from "../hls/redact";
import { KinoError } from "./errors";

const REQUIRED = [
  "BUNNY_STORAGE_ZONE",
  "BUNNY_STORAGE_PASSWORD",
  "BUNNY_STORAGE_HOST",
  "BUNNY_CDN_BASE_URL",
  "BUNNY_TOKEN_AUTH_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "KINO_SITE_URL",
] as const;
const OPTIONAL = ["SCREENING_INVITE_CODE", "SCREENING_HOST_PASSPHRASE"] as const;
// Invite code and passphrase are left out: they may be ordinary words, and
// hiding those would mangle film names and the link. They are never printed.
const SECRET = [
  "BUNNY_STORAGE_PASSWORD",
  "BUNNY_TOKEN_AUTH_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;
const ADDRESSES = [
  "BUNNY_STORAGE_HOST",
  "BUNNY_CDN_BASE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "KINO_SITE_URL",
] as const;

export type Keys = Record<(typeof REQUIRED)[number], string> &
  Record<(typeof OPTIONAL)[number], string | null>;

export type KeysResult =
  | { status: "ready"; keys: Keys }
  | { status: "missing_file" }
  | { status: "incomplete"; missing: string[] };

export function keysFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.KINO_KEYS_FILE ||
    path.join(
      env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
      "kino",
      "keys.env",
    )
  );
}

export function parseKeysText(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const match = rawLine.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=(.*)$/);
    if (match) {
      values[match[1]] = match[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return values;
}

function normalizeAddress(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new KinoError(`${name} in the keys file is not a web address.`);
  }
  const isThisComputer = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !isThisComputer) {
    throw new KinoError(`${name} in the keys file must start with https://.`);
  }
  return url.origin;
}

export function toKeys(values: Record<string, string>): KeysResult {
  const missing = REQUIRED.filter((name) => !values[name]);
  if (missing.length) {
    return { status: "incomplete", missing };
  }
  const keys = Object.fromEntries([
    ...REQUIRED.map((name) => [name, values[name]]),
    ...OPTIONAL.map((name) => [name, values[name] || null]),
  ]) as Keys;
  for (const name of ADDRESSES) {
    keys[name] = normalizeAddress(name, keys[name]);
  }
  return { status: "ready", keys };
}

export function readKeys(filePath: string): KeysResult {
  const stats = statSync(filePath, { throwIfNoEntry: false });
  if (!stats) {
    return { status: "missing_file" };
  }
  if (stats.mode & 0o077) {
    throw new KinoError(
      `Other users of this computer can read the keys file. Run: chmod 600 "${filePath}"`,
    );
  }
  return toKeys(parseKeysText(readFileSync(filePath, "utf8")));
}

/** Removes keys and link signatures from anything that is printed. */
export function createRedactor(keys: Keys | null): (text: string) => string {
  const authKeys = buildAuthKeySet();
  const secrets = keys
    ? SECRET.map((name) => keys[name])
        .flatMap((value) => [value, encodeURIComponent(value)])
        .sort((a, b) => b.length - a.length)
    : [];
  return (text) =>
    secrets.reduce(
      (result, secret) => result.split(secret).join("[hidden]"),
      redactText(text, authKeys),
    );
}
