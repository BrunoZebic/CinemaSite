/**
 * Plays a generated film in the real site, in WebKit's own HLS player and in
 * Chromium with hls.js, from a stand-in CDN that applies Bunny's documented
 * token rules to every request. Needs nix, or ffmpeg and Playwright's browsers.
 * Makes no sound: the film is silent and the browsers can't reach a sound card.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "@playwright/test";
import { sha256Hex } from "../../lib/server/screenings";
import { createSignedBunnyManifestUrl } from "../../lib/video/bunnyToken";
import {
  convertPicture,
  packageStream,
  type StreamFile,
} from "../../scripts/kino/convert";
import { chooseAudio, probeFilm } from "../../scripts/kino/film";
import { findFfmpeg, run } from "../../scripts/kino/tools";
import {
  INVITE_CODE,
  SERVICE_KEY,
  startStandIns,
  TOKEN_KEY,
  toOldLinkForm,
} from "../kino/support/standIns";
import {
  launchSilentBrowsers,
  type Engine,
  type SilentBrowsers,
} from "./support/silentBrowsers";

const FILM_SEC = 150;
const SUBTITLE = "Četiri šišmiša, žđć";
const ENGINES: Engine[] = ["webkit", "chromium"];
const EXPECTED_PLAYER = { webkit: "native", chromium: "hls.js" };

let dir: string;
let site: ChildProcess;
let siteUrl: string;
let siteOutput = "";
let standIns: Awaited<ReturnType<typeof startStandIns>>;
let browsers: SilentBrowsers;
let film: StreamFile[];

async function createFilm(): Promise<StreamFile[]> {
  const tools = await findFfmpeg();
  const source = path.join(dir, "film.mkv");
  const subtitles = path.join(dir, "film.hr.srt");
  await writeFile(
    subtitles,
    `1\n00:00:00,500 --> 00:02:29,000\n${SUBTITLE}\n`,
  );
  await run(tools.ffmpeg, [
    ...["-v", "error", "-f", "lavfi", "-i", `testsrc2=size=320x240:rate=24:duration=${FILM_SEC}`],
    ...["-f", "lavfi", "-i", `anullsrc=r=48000:cl=stereo:d=${FILM_SEC}`],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", source],
  ]);
  const info = await probeFilm(tools, source);
  const say = () => {};
  const picture = await convertPicture({
    tools,
    film: info,
    audio: chooseAudio(info),
    workDir: path.join(dir, "work"),
    say,
  });
  return packageStream({
    tools,
    film: info,
    subtitles: { kind: "file", path: subtitles, language: "hr", label: "Hrvatski" },
    workDir: path.join(dir, "work"),
    versionDir: path.join(dir, "version"),
    picture,
    say,
  });
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startSite(): Promise<void> {
  const port = await freePort();
  siteUrl = `http://localhost:${port}`;
  site = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "dev", "--port", String(port)],
    {
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: standIns.urls.database,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "stand-in-anon-key",
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
        ROOM_COOKIE_SECRET: "stand-in-cookie-secret",
        BUNNY_CDN_BASE_URL: standIns.urls.cdn,
        BUNNY_TOKEN_AUTH_KEY: TOKEN_KEY,
        BUNNY_TOKEN_AUTH_MODE: "advanced",
        BUNNY_TOKEN_EXPIRY_SEC: "",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  );
  const collect = (chunk: Buffer) => {
    siteOutput += chunk.toString();
  };
  site.stdout!.on("data", collect);
  site.stderr!.on("data", collect);
  // Next compiles each address on its first visit. Unprepared, that delay would
  // spoil the player's clock measurement.
  for (const address of ["/premiere/warm-up", "/api/time", "/api/rooms/warm-up/bootstrap"]) {
    await until("the site to start", () =>
      fetch(siteUrl + address).then(
        (response) => response.ok,
        () => false,
      ),
    );
  }
}

async function until(
  what: string,
  check: () => Promise<unknown> | unknown,
  timeoutMs = 45_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Waited too long for ${what}.`);
    }
    await sleep(200);
  }
}

/** Every test has its own film folder, so that its requests can be told apart. */
async function addFilm(name: string): Promise<string> {
  for (const file of film) {
    standIns.state.files.set(
      `/screenings/${name}/${file.remotePath}`,
      await readFile(file.localPath),
    );
  }
  return `/screenings/${name}/master.m3u8`;
}

function addRunningScreening(room: string, manifestPath: string): number {
  const startUnixMs = Date.now() - 5_000;
  standIns.state.rows.push({
    room_slug: room,
    title: "Test film",
    premiere_start_unix_ms: startUnixMs,
    film_duration_sec: FILM_SEC,
    video_provider: "hls",
    video_manifest_path: manifestPath,
    invite_code_hash: sha256Hex(INVITE_CODE),
    is_active: true,
  });
  return startUnixMs;
}

const requestsFor = (name: string) =>
  standIns.state.cdnRequests.filter(({ filePath }) =>
    filePath.startsWith(`/screenings/${name}/`),
  );

const readPlayer = (page: Page) =>
  page.evaluate(() => {
    const video = document.querySelector("video");
    const probe = window.__HLS_E2E_PROBE__;
    return {
      engine: probe?.playbackEngine,
      state: probe?.playbackStartState,
      recovery: probe?.recoveryState,
      time: video?.currentTime ?? 0,
      width: video?.videoWidth ?? 0,
      subtitles: [...(video?.textTracks ?? [])]
        .filter((track) => track.mode === "showing")
        .flatMap((track) => [...(track.activeCues ?? [])])
        .map((cue) => (cue as VTTCue).text),
    };
  });

async function enterRoom(page: Page, room: string): Promise<void> {
  await page.goto(`${siteUrl}/premiere/${room}`);
  await page.getByTestId("invite-code-input").fill(INVITE_CODE);
  await page.getByTestId("identity-nickname-input").fill("Guest");
  await page.getByTestId("invite-submit").click();
  await page.getByTestId("gesture-play-cta").click();
}

/** Three seconds of film in three seconds, without a jump: seeks move the time too. */
async function waitForPlayback(page: Page): Promise<void> {
  await until("the film to run", () =>
    page.evaluate(async () => {
      const video = document.querySelector("video");
      if (!video?.videoWidth || video.paused || video.seeking) {
        return false;
      }
      let jumps = 0;
      video.onseeking = () => {
        jumps += 1;
      };
      const from = video.currentTime;
      await new Promise((resolve) => setTimeout(resolve, 3000));
      video.onseeking = null;
      return jumps === 0 && Math.abs(video.currentTime - from - 3) < 0.6;
    }),
  );
  assert.equal((await readPlayer(page)).state, "PLAYING");
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "safari-test-"));
  standIns = await startStandIns();
  [film, browsers] = await Promise.all([
    createFilm(),
    launchSilentBrowsers(path.join(dir, "home")),
    startSite(),
  ]).then(([files, launched]) => [files, launched] as const);
});

after(async () => {
  await Promise.all(Object.values(browsers ?? {}).map((browser) => browser.close()));
  site?.kill("SIGTERM");
  standIns?.close();
  await rm(dir, { recursive: true, force: true });
});

describe("a film from a CDN with Bunny's token rules", { concurrency: true }, () => {
  for (const engine of ENGINES) {
    test(`${engine}: the film plays in sync, with subtitles`, async (t) => {
      const name = `plays-${engine}`;
      const startUnixMs = addRunningScreening(name, await addFilm(name));
      const page = await browsers[engine].newPage();
      t.after(() => page.close());

      const html = await (await fetch(`${siteUrl}/premiere/${name}`)).text();
      assert.doesNotMatch(html, /bcdn_token/, "a link without an invite code");

      await enterRoom(page, name);
      await waitForPlayback(page);

      const player = await readPlayer(page);
      const wantedSec = (Date.now() - startUnixMs) / 1000;
      assert.equal(player.engine, EXPECTED_PLAYER[engine]);
      assert.equal(player.recovery, "IDLE");
      assert.ok(
        Math.abs(player.time - wantedSec) < 1.5,
        `at ${player.time.toFixed(1)} s instead of ${wantedSec.toFixed(1)} s`,
      );

      if (engine === "chromium") {
        await until("the subtitle text", async () =>
          (await readPlayer(page)).subtitles.includes(SUBTITLE),
        );
      } else {
        // The Linux player ignores subtitles in a stream. Safari finds them by
        // the same rule: relative to the address of the film.
        const text = await page.evaluate(async () => {
          const film = document.querySelector("video")!.currentSrc;
          const list = new URL("subs/index.m3u8", film);
          const [piece] = (await (await fetch(list)).text()).match(/^[^#\s]+$/m)!;
          return (await fetch(new URL(piece, list))).text();
        });
        assert.ok(text.includes(SUBTITLE));
      }
      assert.ok(
        requestsFor(name).some(({ filePath }) => filePath.endsWith(".vtt")),
      );
      const requests = requestsFor(name);
      assert.ok(requests.some(({ filePath }) => filePath.endsWith(".ts")));
      assert.deepEqual(
        requests.filter(({ form, status }) => form !== "path" || status !== 200),
        [],
      );
    });

    test(`${engine}: a new link before the old one ends`, async (t) => {
      const name = `refresh-${engine}`;
      addRunningScreening(name, await addFilm(name));
      const page = await browsers[engine].newPage();
      t.after(() => page.close());

      // The first link counts as nearly over; the player then fetches a new one.
      let shortened = false;
      await page.route(`**/api/rooms/${name}/bootstrap`, async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        if (!shortened && body.finalManifestUrl) {
          shortened = true;
          body.tokenExpiresAtUnixMs = Date.now() + 100_000;
        }
        await route.fulfill({ response, json: body });
      });
      await enterRoom(page, name);
      await waitForPlayback(page);
      assert.ok(shortened);

      const tokens = () => new Set(requestsFor(name).map(({ token }) => token));
      await until("a new link", () => tokens().size > 1);
      await waitForPlayback(page);
      assert.equal((await readPlayer(page)).recovery, "IDLE");
      assert.deepEqual(
        requestsFor(name).filter(({ status }) => status !== 200),
        [],
      );
    });
  }

  test("webkit: the old kind of link fails, as in Safari", async (t) => {
    const page = await browsers.webkit.newPage();
    t.after(() => page.close());
    const load = async (name: string, change: (link: string) => string) => {
      const link = createSignedBunnyManifestUrl({
        cdnBaseUrl: standIns.urls.cdn,
        manifestPath: await addFilm(name),
        tokenKey: TOKEN_KEY,
        expiresInSeconds: 600,
      });
      await page.setContent("<video muted playsinline></video>");
      return page.evaluate(
        (src) =>
          new Promise<string>((resolve) => {
            const video = document.querySelector("video")!;
            video.addEventListener("error", () => resolve("error"));
            video.addEventListener("canplay", () => resolve("canplay"));
            setTimeout(() => resolve("nothing"), 15_000);
            video.src = src;
          }),
        change(link),
      );
    };

    assert.equal(await load("link-new", (link) => link), "canplay");
    assert.notEqual(await load("link-old", toOldLinkForm), "canplay");
    const [master, ...parts] = requestsFor("link-old");
    assert.deepEqual([master.form, master.status], ["query", 200]);
    assert.ok(parts.length > 0);
    assert.ok(parts.every(({ form, status }) => form === "none" && status === 403));
  });
});

test("the site never prints a signed link", () => {
  assert.doesNotMatch(siteOutput, /bcdn_token|HS256/);
});
