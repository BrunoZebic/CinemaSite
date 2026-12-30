/**
 * Runs the real command on a generated film against stand-ins. Needs ffmpeg, or
 * nix to get it. Makes no sound: nothing is played outside a muted browser.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { findFfmpeg, run } from "../../scripts/kino/tools";
import {
  INVITE_CODE,
  SERVICE_KEY,
  startStandIns,
  STORAGE_PASSWORD,
  TOKEN_KEY,
} from "./support/standIns";

const DAY_MS = 24 * 60 * 60 * 1000;
const SHOWTIME = new Date(Math.ceil((Date.now() + 2 * DAY_MS) / 60_000) * 60_000);

let standIns: Awaited<ReturnType<typeof startStandIns>>;
let dir: string;
let film: string;
let filmHash: string;

const hashFilm = async () =>
  createHash("sha256").update(await readFile(film)).digest("hex");

function prepare(
  args: string[],
  onOutput: (output: string, stop: () => void) => void = () => {},
  env: Record<string, string> = {},
): Promise<{ code: number | null; output: string }> {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "scripts/kino/prepareMovie.ts", film, SHOWTIME.toISOString(), ...args],
    {
      env: {
        ...process.env,
        KINO_KEYS_FILE: path.join(dir, "keys.env"),
        XDG_DATA_HOME: path.join(dir, "data"),
        ...env,
      },
    },
  );
  let output = "";
  const collect = (chunk: Buffer) => {
    output += chunk.toString();
    onOutput(output, () => child.kill("SIGTERM"));
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  return new Promise((resolve) => {
    child.on("close", (code) => {
      for (const secret of [STORAGE_PASSWORD, TOKEN_KEY, SERVICE_KEY, INVITE_CODE, "token="]) {
        assert.ok(!output.includes(secret), "a key or signed link was printed");
      }
      resolve({ code, output });
    });
  });
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "kino-test-"));
  standIns = await startStandIns();
  await writeFile(path.join(dir, "keys.env"), standIns.keysText, { mode: 0o600 });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: standIns.urls.database,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    BUNNY_CDN_BASE_URL: standIns.urls.cdn,
    BUNNY_TOKEN_AUTH_KEY: TOKEN_KEY,
    ROOM_COOKIE_SECRET: "stand-in-cookie-secret",
  });

  // 150 seconds: one full part of two minutes and one short part.
  film = path.join(dir, "Test Film (1979).mkv");
  const srt = path.join(dir, "subs.srt");
  await writeFile(
    srt,
    "1\n00:00:01,000 --> 00:00:03,000\nPrva rečenica\n\n2\n00:02:20,000 --> 00:02:25,000\nZadnja rečenica\n",
  );
  const { ffmpeg } = await findFfmpeg();
  await run(ffmpeg, [
    ...["-v", "error", "-f", "lavfi", "-i", "testsrc=size=800x608:rate=24000/1001:duration=150"],
    ...["-f", "lavfi", "-i", "sine=frequency=440:duration=150", "-i", srt],
    ...["-map", "0:v", "-map", "1:a", "-map", "2:s", "-c:v", "libx264", "-preset", "ultrafast"],
    ...["-c:a", "ac3", "-c:s", "srt", "-metadata:s:s:0", "language=hrv", film],
  ]);
  filmHash = await hashFilm();
});

after(async () => {
  standIns?.close();
  await rm(dir, { recursive: true, force: true });
});

test("a dry run changes nothing", async () => {
  const { code, output } = await prepare([]);
  assert.equal(code, 0, output);
  assert.match(output, /Subtitles: +Hrvatski, from inside the film/);
  assert.match(output, /dry run/);
  assert.equal(standIns.state.puts.length, 0);
  assert.equal(standIns.state.databaseWrites, 0);
});

test("without a keys file the dry run still checks the film", async () => {
  const { code, output } = await prepare([], undefined, {
    KINO_KEYS_FILE: path.join(dir, "none.env"),
  });
  assert.equal(code, 0, output);
  assert.match(output, /PROBLEM: There is no keys file/);
});

test("a stopped run continues, and ends with the film selected", async () => {
  const stopped = await prepare(["--confirm"], (output, stop) => {
    if (/Conversion: 50 %/.test(output)) {
      stop();
    }
  });
  assert.equal(stopped.code, 143, stopped.output);
  assert.equal(standIns.state.puts.length, 0);

  standIns.state.failNextPuts = 2;
  const { code, output } = await prepare(["--confirm"]);
  assert.equal(code, 0, output);
  assert.match(output, /continuing at part 2 of 2/);
  assert.match(output, /READY: Test Film \(1979\)/);
  assert.match(output, new RegExp(`${standIns.urls.site}/premiere/demo`));

  const [row] = standIns.state.rows;
  assert.equal(row.room_slug, "demo");
  assert.equal(row.premiere_start_unix_ms, SHOWTIME.getTime());
  // 3597 frames at 23.976 per second are a little over 150 s; rounded up.
  assert.equal(row.film_duration_sec, 151);
  assert.equal(row.is_active, true);
  assert.match(
    String(row.video_manifest_path),
    /^\/screenings\/test-film-1979-[0-9a-f]{10}\/master\.m3u8$/,
  );
  assert.equal(standIns.state.puts.at(-1), row.video_manifest_path);
  const master = standIns.state.files.get(String(row.video_manifest_path))!.toString();
  assert.match(master, /LANGUAGE="hr"/);
  assert.match(master, /RESOLUTION=800x608/);
  assert.equal(await hashFilm(), filmHash);
  assert.match(output, /covers picture, sound and subtitles the way Safari/);
  assert.doesNotMatch(output, /NOTE: Safari/);
});

test("running it again converts and uploads nothing", async () => {
  const puts = standIns.state.puts.length;
  const { code, output } = await prepare(["--confirm"]);
  assert.equal(code, 0, output);
  assert.match(output, /already finished earlier/);
  assert.match(output, /Bunny already has everything/);
  assert.equal(standIns.state.puts.length, puts);
});

test("a site that still signs links the old way is noticed", async () => {
  standIns.state.siteUsesOldLinks = true;
  const { code, output } = await prepare(["--confirm"]);
  standIns.state.siteUsesOldLinks = false;
  assert.equal(code, 0, output);
  assert.match(output, /NOTE: Safari, including on iPhone and iPad, can't play it/);
});

test("a running screening is only replaced when asked to", async () => {
  const [row] = standIns.state.rows;
  Object.assign(row, {
    title: "Another film",
    premiere_start_unix_ms: Date.now() - 60_000,
    video_manifest_path: "/screenings/another/master.m3u8",
  });
  const refused = await prepare(["--confirm"]);
  assert.equal(refused.code, 1);
  assert.match(refused.output, /is running: "Another film"/);
  assert.equal(row.title, "Another film");

  const replaced = await prepare(["--confirm", "--replace-running"]);
  assert.equal(replaced.code, 0, replaced.output);
  assert.match(replaced.output, /WARNING: this replaces a screening that is running/);
  assert.equal(row.title, "Test Film (1979)");
});

test("a film that Bunny would give to anyone is not selected", async () => {
  const [row] = standIns.state.rows;
  row.title = "Before";
  standIns.state.cdnIsPublic = true;
  const { code, output } = await prepare(["--confirm"]);
  standIns.state.cdnIsPublic = false;
  assert.equal(code, 1);
  assert.match(output, /without a signed link/);
  assert.equal(row.title, "Before");
});

test("a closed door for one kind of file shows before the big upload", async () => {
  for (const extension of [".ts", ".vtt"]) {
    standIns.state.files.clear();
    standIns.state.puts.length = 0;
    standIns.state.cdnWithoutCors = [extension];
    const { code, output } = await prepare(["--confirm"]);
    standIns.state.cdnWithoutCors = [];
    assert.equal(code, 1);
    assert.match(output, new RegExp(`may not load \\${extension} files`));
    assert.ok(standIns.state.puts.length <= 3, standIns.state.puts.join());
    assert.ok(!standIns.state.puts.some((name) => name.endsWith("master.m3u8")));
  }
});
