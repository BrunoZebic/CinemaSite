import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { CONTENT_TYPES } from "../../../scripts/kino/bunnyStorage";
import { decideLikeBunny, type TokenForm } from "./bunnyTokenRules";

/**
 * Stand-ins for Bunny Storage, the Bunny CDN, the database API and the site, all
 * on this computer. The site part answers with the app's own bootstrap code.
 */
export const STORAGE_PASSWORD = "stand-in-storage-password";
export const TOKEN_KEY = "stand-in-token-key";
export const SERVICE_KEY = "stand-in-service-key";
export const INVITE_CODE = "stand-in-invite";
const ZONE = "cinema";

type Row = Record<string, unknown>;

/** The same signature in the query, where the parts of a film don't inherit it. */
export function toOldLinkForm(link: string): string {
  const [, origin, signature, filePath] = link.match(
    /^(https?:\/\/[^/]+)\/bcdn_token=([^/]+)(\/.*)$/,
  )!;
  return `${origin}${filePath}?token=${signature}`;
}

export async function startStandIns() {
  const state = {
    files: new Map<string, Buffer>(),
    puts: [] as string[],
    failNextPuts: 0,
    cdnIsPublic: false,
    /** Statuses the CDN gives next, whatever is asked, as during a short lag. */
    cdnNextStatuses: [] as number[],
    /** Extensions missing in the pull zone's CORS list, for example ".ts". */
    cdnWithoutCors: [] as string[],
    cdnRequests: [] as Array<{
      filePath: string;
      form: TokenForm;
      token: string;
      status: number;
    }>,
    /** The site as it was before links were signed in the path. */
    siteUsesOldLinks: false,
    rows: [] as Row[],
    databaseWrites: 0,
  };

  const readBody = async (request: http.IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  };
  const sha256 = (data: Buffer) =>
    createHash("sha256").update(data).digest("hex").toUpperCase();

  const storage = async (
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ) => {
    const pathname = decodeURIComponent(request.url!.split("?")[0]);
    if (request.headers.accesskey !== STORAGE_PASSWORD) {
      return response.writeHead(401).end();
    }
    if (!pathname.startsWith(`/${ZONE}/`)) {
      return response.writeHead(404).end();
    }
    const filePath = pathname.slice(ZONE.length + 1);
    if (request.method === "PUT") {
      const body = await readBody(request);
      if (state.failNextPuts > 0) {
        state.failNextPuts -= 1;
        return response.writeHead(500).end();
      }
      if (request.headers.checksum !== sha256(body)) {
        return response.writeHead(400).end();
      }
      state.puts.push(filePath);
      state.files.set(filePath, body);
      return response.writeHead(201).end();
    }
    const entries = [...state.files]
      .filter(
        ([name]) =>
          name.startsWith(filePath) && !name.slice(filePath.length).includes("/"),
      )
      .map(([name, data]) => ({
        ObjectName: name.slice(filePath.length),
        Length: data.length,
        IsDirectory: false,
        Checksum: sha256(data),
      }));
    return response
      .writeHead(entries.length ? 200 : 404)
      .end(JSON.stringify(entries));
  };

  const cdn = (request: http.IncomingMessage, response: http.ServerResponse) => {
    const { allowed, form, filePath, token } = decideLikeBunny(
      request.url!,
      TOKEN_KEY,
    );
    const file = state.files.get(filePath);
    const status =
      state.cdnNextStatuses.shift() ??
      (!allowed && !state.cdnIsPublic ? 403 : file ? 200 : 404);
    state.cdnRequests.push({ filePath, form, token, status });
    return response
      .writeHead(status, {
        ...(state.cdnWithoutCors.includes(path.extname(filePath))
          ? {}
          : { "Access-Control-Allow-Origin": "*" }),
        "Access-Control-Allow-Headers": "*",
        "Content-Type":
          CONTENT_TYPES[path.extname(filePath)] ?? "application/octet-stream",
        "Content-Length": status === 200 ? file!.length : 0,
      })
      .end(status === 200 ? file : undefined);
  };

  const matches = (row: Row, params: URLSearchParams) =>
    [...params].every(([column, condition]) => {
      const [operator, ...rest] = condition.split(".");
      const value = rest.join(".");
      return (
        !["eq", "is"].includes(operator) || String(row[column] ?? null) === value
      );
    });

  const database = async (
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ) => {
    const url = new URL(request.url!, "http://database");
    if (request.headers.apikey !== SERVICE_KEY) {
      return response.writeHead(401).end('{"message":"Invalid API key"}');
    }
    if (url.pathname !== "/rest/v1/screenings") {
      return response.writeHead(200).end("[]");
    }
    const found = state.rows.filter((row) => matches(row, url.searchParams));
    response.setHeader("Content-Type", "application/json");
    if (request.method === "GET") {
      const single = request.headers.accept?.includes("vnd.pgrst.object");
      return response
        .writeHead(200)
        .end(JSON.stringify(single ? found[0] : found));
    }
    const body = JSON.parse((await readBody(request)).toString()) as Row;
    state.databaseWrites += 1;
    if (request.method === "POST") {
      state.rows.push(body);
      return response.writeHead(201).end();
    }
    found.forEach((row) => Object.assign(row, body));
    return response.writeHead(200).end(JSON.stringify(found));
  };

  const site = async (
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ) => {
    const { buildRoomBootstrap, getScreeningConfig, sha256Hex } = await import(
      "@/lib/server/screenings"
    );
    const { createRoomAccessToken, getAccessCookieName } = await import(
      "@/lib/server/session"
    );
    const [, room, action] = request.url!.match(/^\/api\/rooms\/([^/]+)\/(\w+)$/)!;
    if (action === "access") {
      const { inviteCode } = JSON.parse((await readBody(request)).toString()) as {
        inviteCode: string;
      };
      const screening = await getScreeningConfig(room);
      const isRight = screening?.inviteCodeHash === sha256Hex(inviteCode);
      return response
        .writeHead(isRight ? 200 : 403, {
          "Set-Cookie": `${getAccessCookieName(room)}=${createRoomAccessToken(room)}; Path=/`,
        })
        .end("{}");
    }
    const cookies = Object.fromEntries(
      (request.headers.cookie ?? "").split("; ").map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
    );
    const bootstrap = await buildRoomBootstrap(room, cookies);
    if (state.siteUsesOldLinks && bootstrap.finalManifestUrl) {
      bootstrap.finalManifestUrl = toOldLinkForm(bootstrap.finalManifestUrl);
    }
    return response.writeHead(200).end(JSON.stringify(bootstrap));
  };

  const servers: http.Server[] = [];
  const listen = async (
    handler: (
      request: http.IncomingMessage,
      response: http.ServerResponse,
    ) => unknown,
  ) => {
    const server = http.createServer((request, response) => {
      Promise.resolve(handler(request, response)).catch((error: unknown) => {
        console.error(error);
        response.writeHead(500).end();
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const urls = {
    storage: await listen(storage),
    cdn: await listen(cdn),
    database: await listen(database),
    site: await listen(site),
  };
  const keysText = [
    `BUNNY_STORAGE_ZONE=${ZONE}`,
    `BUNNY_STORAGE_PASSWORD=${STORAGE_PASSWORD}`,
    `BUNNY_STORAGE_HOST=${urls.storage}`,
    `BUNNY_CDN_BASE_URL=${urls.cdn}`,
    `BUNNY_TOKEN_AUTH_KEY=${TOKEN_KEY}`,
    `NEXT_PUBLIC_SUPABASE_URL=${urls.database}`,
    `SUPABASE_SERVICE_ROLE_KEY=${SERVICE_KEY}`,
    `KINO_SITE_URL=${urls.site}`,
    `SCREENING_INVITE_CODE=${INVITE_CODE}`,
    "",
  ].join("\n");

  return {
    state,
    urls,
    keysText,
    close: () => {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}
