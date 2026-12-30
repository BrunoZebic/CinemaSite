import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Decides like the Bunny CDN whether a request is signed. Written from Bunny's
 * documentation, on purpose without the code that signs our links:
 * https://bunny.net/docs/cdn/security/token-authentication/advanced.md
 * https://github.com/BunnyWay/BunnyCDN.TokenAuthentication (README)
 */
export type TokenForm = "path" | "query" | "none";

export type TokenDecision = {
  allowed: boolean;
  form: TokenForm;
  /** Path of the file, without the signature. */
  filePath: string;
  token: string;
};

export function decideLikeBunny(
  requestTarget: string,
  securityKey: string,
  nowUnixMs: number = Date.now(),
): TokenDecision {
  const [rawPath, rawQuery = ""] = requestTarget.split("?", 2);
  const inPath = rawPath.match(/^\/bcdn_token=([^/]*)(\/.*)$/);
  const filePath = decodeURIComponent(inPath ? inPath[2] : rawPath);
  const params = new URLSearchParams(
    inPath ? `token=${inPath[1]}` : rawQuery,
  );

  const token = params.get("token") ?? "";
  const expires = params.get("expires") ?? "";
  const form: TokenForm = !token ? "none" : inPath ? "path" : "query";
  const refuse = { allowed: false, form, filePath, token };

  // "Directory-style tokens reject ordinary query parameters."
  if (!token || (inPath && rawQuery)) {
    return refuse;
  }
  if (!/^\d+$/.test(expires) || Number(expires) <= nowUnixMs / 1000) {
    return refuse;
  }
  // "pathAllowed is matched as a prefix by the edge."
  const tokenPath = params.get("token_path");
  if (tokenPath !== null && !filePath.startsWith(tokenPath)) {
    return refuse;
  }

  // "alphabetically-sorted parameters joined as key=value pairs separated by &,
  // excluding token and expires"
  const signingData = [...params]
    .filter(([name]) => name !== "token" && name !== "expires")
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  const expected = `HS256-${createHmac("sha256", securityKey)
    .update(`${tokenPath ?? filePath}${expires}${signingData}`)
    .digest("base64url")}`;
  const isRight =
    expected.length === token.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(token));
  return { ...refuse, allowed: isRight };
}
