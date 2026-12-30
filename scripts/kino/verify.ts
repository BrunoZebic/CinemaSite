import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { createSignedBunnyManifestUrl } from "@/lib/video/bunnyToken";
import { buildAuthKeySet, stripAuthParams } from "../hls/redact";
import { CONTENT_TYPES, type LocalFile } from "./bunnyStorage";
import { KinoError } from "./errors";
import type { Keys } from "./keys";
import type { Selection } from "./screening";
import { run, type FfmpegTools } from "./tools";

const TIMEOUT_MS = 60_000;
const TOKEN_LIFETIME_SEC = 3600;
const ATTEMPTS = 6;
/** No further attempt after this long. */
const PATIENCE_MS = 120_000;

type Answer = { status: number; ok: boolean; headers: Headers; body: Buffer };

/** A new file may be missing for a moment. A refusal does not go away. */
function isTemporary(status: number): boolean {
  return status === 404 || status === 429 || status >= 500;
}

/**
 * Asks again for about half a minute while there is no answer or a temporary
 * one. Returns the last answer, or null if there was none.
 */
async function fetchPatiently(
  url: string | URL,
  init: RequestInit = {},
  retryDelayMs: number = 1000,
): Promise<Answer | null> {
  const startedAt = Date.now();
  let answer: Answer | null = null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      if (Date.now() - startedAt > PATIENCE_MS) {
        break;
      }
      await sleep(retryDelayMs * 2 ** (attempt - 1));
    }
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const { status, ok, headers } = response;
      answer = {
        status,
        ok,
        headers,
        body: Buffer.from(await response.arrayBuffer()),
      };
    } catch {
      answer = null;
    }
    if (answer && !isTemporary(answer.status)) {
      break;
    }
  }
  return answer;
}

/** Fetches files of one film from the CDN the way the player does. */
export function createCdnReader(
  keys: Keys,
  manifestPath: string,
  { retryDelayMs }: { retryDelayMs?: number } = {},
) {
  async function get(
    remotePath: string,
    { signed = true }: { signed?: boolean } = {},
  ): Promise<Answer> {
    const manifestUrl = signed
      ? createSignedBunnyManifestUrl({
          cdnBaseUrl: keys.BUNNY_CDN_BASE_URL,
          manifestPath,
          tokenKey: keys.BUNNY_TOKEN_AUTH_KEY,
          expiresInSeconds: TOKEN_LIFETIME_SEC,
        })
      : `${keys.BUNNY_CDN_BASE_URL}${manifestPath}`;
    const answer = await fetchPatiently(
      new URL(remotePath, manifestUrl),
      { headers: { Origin: keys.KINO_SITE_URL }, redirect: "manual" },
      retryDelayMs,
    );
    if (!answer) {
      throw new KinoError(
        "The Bunny CDN did not answer. Check BUNNY_CDN_BASE_URL in the keys file.",
      );
    }
    return answer;
  }
  return { get };
}

export type CdnReader = ReturnType<typeof createCdnReader>;

/** Checks one file: arrives unchanged, is readable by the site, and is protected. */
export async function checkCdnFile(
  cdn: CdnReader,
  file: LocalFile,
  siteUrl: string,
): Promise<void> {
  const signed = await cdn.get(file.remotePath);
  if (signed.status === 403 || signed.status === 401) {
    throw new KinoError(
      "The Bunny CDN refused a signed link. BUNNY_TOKEN_AUTH_KEY must be the key of this pull zone, and in its Security settings \"Token IP Validation\" and \"Block Direct URL File Access\" must be off.",
    );
  }
  if (signed.status === 404) {
    throw new KinoError(
      "The Bunny CDN does not have the uploaded file. The pull zone must use this storage zone as its origin.",
    );
  }
  if (!signed.ok) {
    throw new KinoError(`The Bunny CDN answered with status ${signed.status}.`);
  }
  const checksum = createHash("sha256").update(signed.body).digest("hex");
  if (checksum.toUpperCase() !== file.checksum) {
    throw new KinoError(
      `The Bunny CDN delivers ${file.remotePath} differently from what was uploaded.`,
    );
  }
  const allowed = signed.headers.get("access-control-allow-origin");
  if (allowed !== "*" && allowed !== siteUrl) {
    const extension = path.extname(file.remotePath).slice(1);
    throw new KinoError(
      `Browsers may not load .${extension} files from the Bunny CDN. In the pull zone's CORS settings (under Headers), add "${extension}" to the list of extensions.`,
    );
  }

  const unsigned = await cdn.get(file.remotePath, { signed: false });
  if (unsigned.status === 429 || unsigned.status >= 500) {
    throw new KinoError(
      `The Bunny CDN answered with status ${unsigned.status} when asked without a signed link, so it is unclear whether the film is protected. Run the same command again.`,
    );
  }
  if (unsigned.status !== 401 && unsigned.status !== 403) {
    throw new KinoError(
      "The film can be downloaded without a signed link. Switch on Token Authentication in the Bunny pull zone.",
    );
  }
}

/**
 * The smallest file of every kind, to try before the big upload: the CDN has
 * separate rules per kind. Never the master, which must arrive last.
 */
export function pickProbes(files: LocalFile[]): LocalFile[] {
  const smallest = new Map<string, LocalFile>();
  for (const file of files) {
    const kind = path.extname(file.remotePath);
    const best = smallest.get(kind);
    if (
      file.remotePath !== "master.m3u8" &&
      (!best || file.length < best.length)
    ) {
      smallest.set(kind, file);
    }
  }
  return [...smallest.values()];
}

/** First, middle and last piece of every folder, and every playlist. */
export function pickSamples(files: LocalFile[]): LocalFile[] {
  const byFolder = new Map<string, LocalFile[]>();
  const playlists: LocalFile[] = [];
  for (const file of files) {
    if (file.remotePath.endsWith(".m3u8")) {
      playlists.push(file);
      continue;
    }
    const folder = path.posix.dirname(file.remotePath);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), file]);
  }
  const pieces = [...byFolder.values()].flatMap((folder) => [
    ...new Set([
      folder[0],
      folder[Math.floor(folder.length / 2)],
      folder[folder.length - 1],
    ]),
  ]);
  return [...pieces, ...playlists];
}

const PLAYER_PAGE = `<!doctype html><video id="v" muted playsinline></video>
<script src="/hls.js"></script><script>
const video = document.getElementById("v");
window.problem = null;
const hls = new Hls();
hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) window.problem = data.details; });
hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => { hls.subtitleTrack = 0; hls.subtitleDisplay = true; });
hls.loadSource("/film/master.m3u8");
hls.attachMedia(video);
</script>`;

/**
 * Serves the film on this computer and adds the signature on the way, so that
 * no signed link reaches a command line, a browser or a log.
 */
async function withLocalRelay<T>(
  cdn: CdnReader,
  work: (origin: string) => Promise<T>,
): Promise<T> {
  const hlsJs = path.join(
    path.dirname(createRequire(import.meta.url).resolve("hls.js")),
    "hls.min.js",
  );
  const server = http.createServer(async (request, response) => {
    try {
      const url = request.url ?? "/";
      if (url === "/player") {
        response.writeHead(200, { "Content-Type": "text/html" }).end(PLAYER_PAGE);
      } else if (url === "/hls.js") {
        response
          .writeHead(200, { "Content-Type": "application/javascript" })
          .end(await readFile(hlsJs));
      } else if (/^\/film\/[\w./-]+$/.test(url) && !url.includes("..")) {
        const upstream = await cdn.get(url.slice("/film/".length));
        response
          .writeHead(upstream.status, {
            "Content-Type":
              CONTENT_TYPES[path.extname(url)] ?? "application/octet-stream",
          })
          .end(upstream.body);
      } else {
        response.writeHead(404).end();
      }
    } catch {
      response.writeHead(502).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    return await work(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

type PlaybackInput = {
  cdn: CdnReader;
  tools: FfmpegTools;
  browserPath: string | null;
  durationSec: number;
  hasSubtitles: boolean;
};

/** Decodes and plays the film at the start, in the middle and near the end. */
export async function checkPlayback({
  cdn,
  tools,
  browserPath,
  durationSec,
  hasSubtitles,
}: PlaybackInput): Promise<string> {
  const positions = [0, durationSec / 2, Math.max(0, durationSec - 12)];
  return withLocalRelay(cdn, async (origin) => {
    for (const position of positions) {
      const output = await run(tools.ffmpeg, [
        ...["-nostdin", "-v", "error", "-xerror", "-ss", position.toFixed(3)],
        ...["-i", `${origin}/film/high/index.m3u8`, "-t", "4"],
        ...["-map", "0:v:0", "-map", "0:a:0", "-f", "framecrc", "-"],
      ]);
      const frames = output.split("\n").filter((line) => /^[01],/.test(line));
      if (!frames.some((line) => line.startsWith("0,")) || !frames.some((line) => line.startsWith("1,"))) {
        throw new KinoError(
          `Picture or sound is missing about ${Math.round(position / 60)} minutes in.`,
        );
      }
    }
    if (!browserPath) {
      return "The film decodes at the start, middle and end. No test browser was found, so please open the room once to see it play.";
    }

    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({
      executablePath: browserPath,
      args: ["--mute-audio"],
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${origin}/player`);
      for (const position of positions) {
        await page.evaluate((target) => {
          const video = document.querySelector("video")!;
          video.currentTime = target;
          void video.play();
        }, position);
        await page
          .waitForFunction(
            (target) => {
              const state = window as unknown as { problem: string | null };
              const video = document.querySelector("video")!;
              if (state.problem) {
                throw new Error(state.problem);
              }
              return video.videoWidth > 0 && video.currentTime > target + 1.5;
            },
            position,
            { timeout: TIMEOUT_MS },
          )
          .catch(() => {
            throw new KinoError(
              `The browser does not play the film about ${Math.round(position / 60)} minutes in.`,
            );
          });
      }
      if (
        hasSubtitles &&
        !(await page.evaluate(
          () => document.querySelector("video")!.textTracks.length > 0,
        ))
      ) {
        throw new KinoError("The browser does not find the subtitles.");
      }
    } finally {
      await browser.close();
    }
    return "The film plays in a silent test browser at the start, middle and end.";
  });
}

type SiteBootstrap = {
  screening: {
    title: string;
    premiereStartUnixMs: number;
    filmDurationSec: number;
  } | null;
  hasAccess: boolean;
  finalManifestUrl: string | null;
  playbackConfigError: string | null;
};

/** The addresses in a playlist, exactly as an HLS player resolves them. */
export function playlistAddresses(url: string, text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) =>
      line.startsWith("#") ? line.match(/URI="([^"]+)"/)?.[1] : line.trim(),
    )
    .filter((address): address is string => Boolean(address))
    .map((address) => new URL(address, url).toString());
}

/**
 * Follows a film link like Apple's own player, which asks for each address as
 * written and never adds a signature: every playlist, and its first piece.
 */
async function isPlayableAsWritten(
  masterUrl: string,
  masterText: string,
  ask: (url: string) => Promise<Answer>,
): Promise<boolean> {
  for (const playlistUrl of playlistAddresses(masterUrl, masterText)) {
    const playlist = await ask(playlistUrl);
    if (!playlist.ok) {
      return false;
    }
    const [firstPiece] = playlistAddresses(playlistUrl, playlist.body.toString());
    const piece = firstPiece ? await ask(firstPiece) : null;
    if (!piece?.ok) {
      return false;
    }
  }
  return true;
}

/** Enters the room on the live site like a guest and looks at what it gets. */
export async function checkSite(
  keys: Keys,
  selection: Selection,
): Promise<string[]> {
  const roomUrl = `${keys.KINO_SITE_URL}/api/rooms/${selection.room}`;
  const ask = async (url: string, init: RequestInit = {}) => {
    const answer = await fetchPatiently(url, init);
    if (!answer) {
      throw new KinoError(
        "The film is selected, but the site did not answer. Check KINO_SITE_URL in the keys file.",
      );
    }
    return answer;
  };

  let cookie = "";
  if (selection.inviteCode) {
    const access = await ask(`${roomUrl}/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inviteCode: selection.inviteCode }),
    });
    if (!access.ok) {
      throw new KinoError(
        "The film is selected, but the site did not accept the invite code. KINO_SITE_URL and the database may not belong together.",
      );
    }
    cookie = access.headers
      .getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .join("; ");
  }

  const response = await ask(`${roomUrl}/bootstrap`, { headers: { cookie } });
  let room: SiteBootstrap | null = null;
  try {
    room = JSON.parse(response.body.toString()) as SiteBootstrap | null;
  } catch {
    // Not an answer of this site; reported below.
  }
  if (
    room?.screening?.title !== selection.title ||
    room.screening.premiereStartUnixMs !== selection.startUnixMs ||
    room.screening.filmDurationSec !== Math.ceil(selection.durationSec)
  ) {
    throw new KinoError(
      "The film is selected in the database, but the site shows something else. KINO_SITE_URL and the database may not belong together.",
    );
  }
  if (!room.hasAccess) {
    return [
      "The site announces this film and time. Its film link was not tried, because SCREENING_INVITE_CODE is not in the keys file.",
    ];
  }
  if (
    !room.finalManifestUrl ||
    new URL(stripAuthParams(room.finalManifestUrl, buildAuthKeySet()))
      .pathname !== selection.manifestPath
  ) {
    throw new KinoError(
      `The film is selected, but the site can't hand it out: ${room.playbackConfigError ?? "wrong film link"}. Check the Bunny settings in Vercel.`,
    );
  }
  const master = await ask(room.finalManifestUrl);
  if (!master.ok) {
    throw new KinoError(
      "The film is selected, but Bunny refuses the site's film link. The Bunny settings in Vercel differ from the keys file.",
    );
  }
  const lines = ["The site lets a guest in and hands out this film."];
  lines.push(
    (await isPlayableAsWritten(room.finalManifestUrl, master.body.toString(), ask))
      ? "Its link also covers picture, sound and subtitles the way Safari on iPhone, iPad and Mac asks for them."
      : "NOTE: Safari, including on iPhone and iPad, can't play it: the site's link does not carry over to the parts of the film. The site probably runs an older version; deploy the current one.",
  );
  return lines;
}
