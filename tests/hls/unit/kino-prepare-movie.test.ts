import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  describePlaylistProblem,
  neededDiskBytes,
  planRenditions,
  planTiming,
} from "../../../scripts/kino/convert";
import { describeCosts } from "../../../scripts/kino/costs";
import {
  chooseAudio,
  nearestFps,
  readProbe,
  type FilmInfo,
  type ProbeOutput,
} from "../../../scripts/kino/film";
import {
  createRedactor,
  parseKeysText,
  readKeys,
  toKeys,
} from "../../../scripts/kino/keys";
import { lockFolder } from "../../../scripts/kino/lock";
import {
  findFilm,
  parseRoom,
  parseShowtime,
  slugify,
} from "../../../scripts/kino/request";
import {
  buildRow,
  reviewRoom,
  type ScreeningRow,
} from "../../../scripts/kino/screening";
import {
  chooseSubtitles,
  decodeSubtitleBytes,
  describeSubtitleFit,
  parseSubtitles,
  repairCroatianLetters,
} from "../../../scripts/kino/subtitles";
import { pickProbes } from "../../../scripts/kino/verify";

const STALKER: ProbeOutput = {
  format: { duration: "9714.311" },
  streams: [
    {
      index: 0,
      codec_type: "video",
      codec_name: "hevc",
      width: 1436,
      height: 1080,
      avg_frame_rate: "24000/1001",
      disposition: { default: 1 },
    },
    {
      index: 1,
      codec_type: "audio",
      channels: 2,
      disposition: { default: 1 },
      tags: { language: "rus", title: "Main Movie" },
    },
    { index: 2, codec_type: "subtitle", codec_name: "subrip", tags: { language: "eng" } },
    { index: 5, codec_type: "subtitle", codec_name: "subrip", tags: { language: "hrv" } },
  ],
};

function withStream(changes: object): ProbeOutput {
  const [video, ...rest] = STALKER.streams!;
  return { ...STALKER, streams: [{ ...video, ...changes }, ...rest] };
}

function withTempDir(work: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kino-unit-"));
  try {
    work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("showtime accepts the short forms in local time", () => {
  const now = new Date(2026, 11, 31, 21, 0);
  const cases: Array<[string, Date]> = [
    ["2027-01-02 20:30", new Date(2027, 0, 2, 20, 30)],
    ["2027-01-02T20:30", new Date(2027, 0, 2, 20, 30)],
    ["today 22:15", new Date(2026, 11, 31, 22, 15)],
    ["tomorrow 9:05", new Date(2027, 0, 1, 9, 5)],
    ["20:30", new Date(2027, 0, 1, 20, 30)],
    ["23:30", new Date(2026, 11, 31, 23, 30)],
    ["2027-01-02T20:30:00+01:00", new Date("2027-01-02T19:30:00Z")],
  ];
  for (const [input, expected] of cases) {
    assert.equal(parseShowtime(input, now).getTime(), expected.getTime(), input);
  }
});

test("showtime refuses what does not exist", () => {
  for (const input of ["soon", "2027-02-30 20:00", "2027-01-02 25:00", "20.30", ""]) {
    assert.throws(() => parseShowtime(input), /showtime/i, input);
  }
});

test("a film is found by path or by part of its name", () => {
  withTempDir((dir) => {
    for (const name of ["Stalker (1979).mkv", "Solaris (2002).mkv", "Solaris (2002).hr.srt", "Čovjek (1950).avi"]) {
      writeFileSync(path.join(dir, name), "");
    }
    const stalker = path.join(dir, "Stalker (1979).mkv");
    assert.equal(findFilm("stalker", dir), stalker);
    assert.equal(findFilm(stalker, "/nowhere"), stalker);
    assert.equal(findFilm("covjek", dir), path.join(dir, "Čovjek (1950).avi"));
    assert.throws(() => findFilm("s", dir), /several films/);
    assert.throws(() => findFilm("mirror", dir), /No film/);
  });
});

test("slugs fit the manifest path rules", () => {
  assert.equal(slugify("Stalker (1979)"), "stalker-1979");
  assert.equal(slugify("Tko pjeva đavlu? Čuvaj se!"), "tko-pjeva-davlu-cuvaj-se");
  assert.equal(slugify("Сталкер"), "film");
  assert.throws(() => parseRoom("de mo"));
});

test("a probe is read into the facts the conversion needs", () => {
  const film = readProbe("/x/Stalker (1979).mkv", 1, STALKER);
  assert.deepEqual(film.fps, { num: 24000, den: 1001 });
  assert.equal(film.audio[0].language, "rus");
  assert.throws(
    () => readProbe("/x.mkv", 1, withStream({ color_transfer: "smpte2084" })),
    /HDR/,
  );
  assert.throws(() => readProbe("/x.mkv", 1, { ...STALKER, streams: [] }), /picture/);
  assert.deepEqual(nearestFps(2997 / 125), { num: 24000, den: 1001 });
  assert.deepEqual(nearestFps(25), { num: 25, den: 1 });
});

test("a cover image is not taken for the film, commentary not for its sound", () => {
  const film = readProbe("/x.mkv", 1, {
    ...STALKER,
    streams: [
      { index: 0, codec_type: "video", width: 591, height: 800, avg_frame_rate: "0/0" },
      ...STALKER.streams!.map((stream) => ({ ...stream, index: stream.index + 1 })),
      { index: 9, codec_type: "audio", tags: { title: "Commentary" }, disposition: { default: 1 } },
    ],
  });
  assert.equal(film.videoIndex, 1);
  film.audio.reverse();
  assert.equal(chooseAudio(film).title, "Main Movie");
  assert.equal(chooseAudio(film, "1").title, "Commentary");
  assert.throws(() => chooseAudio(film, "3"));
});

test("renditions keep the shape, never enlarge and stay even", () => {
  const sizes = (changes: object) =>
    planRenditions(readProbe("/x.mkv", 1, withStream(changes))).map(
      ({ width, height }) => `${width}x${height}`,
    );
  assert.deepEqual(sizes({}), ["1436x1080", "638x480"]);
  assert.deepEqual(sizes({ width: 1920, height: 816 }), ["1920x816", "854x362"]);
  assert.deepEqual(sizes({ width: 3840, height: 2160 }), ["1920x1080", "854x480"]);
  assert.deepEqual(sizes({ width: 448, height: 336 }), ["448x336"]);
  assert.deepEqual(
    sizes({ width: 720, height: 576, sample_aspect_ratio: "64:45" }),
    ["1024x576"],
  );
});

test("parts are whole numbers of segments and cover the film", () => {
  const film = readProbe("/x.mkv", 1, STALKER);
  const timing = planTiming(film);
  assert.equal(timing.segmentFrames, 144);
  assert.equal(timing.partFrames % timing.segmentFrames, 0);
  assert.equal(timing.partCount, 81);
});

test("playlists may differ by rounding, not by a frame", () => {
  const frameSec = 1001 / 24000;
  const playlist = (durations: number[]) =>
    ["#EXTM3U", ...durations.map((value, i) => `#EXTINF:${value.toFixed(6)},\nseg_${i}.ts`)].join("\n");
  // As long as Stalker: 1619 pieces.
  const pieces = Array<number>(1619).fill(144 * frameSec);
  const total = pieces.reduce((sum, value) => sum + value, 0);
  const problem = (other: number[], durationSec = total) =>
    describePlaylistProblem([playlist(pieces), playlist(other)], durationSec, frameSec);
  const change = (index: number, by: number) =>
    pieces.map((value, i) => (i === index ? value + by : value));

  assert.equal(problem(pieces), null);
  assert.equal(problem(pieces.map((value, i) => value + (i % 2 ? 1e-4 : -1e-4))), null);
  assert.equal(problem(change(1618, 0.001)), null);
  assert.match(problem(change(800, -frameSec))!, /piece 801 lasts/);
  assert.match(problem(change(1618, frameSec))!, /piece 1619 lasts/);
  // One frame moved over a cut: same count, same total.
  assert.match(
    problem(change(5, frameSec).map((value, i) => (i === 6 ? value - frameSec : value)))!,
    /piece 6 lasts/,
  );
  assert.match(problem(pieces.slice(1))!, /1619 pieces, another 1618/);
  assert.match(problem(pieces, total + 6)!, /the film/);
});

test("a nearly finished conversion still needs room for the whole stream", () => {
  const estimate = { bytes: 4e9, highBytes: 3e9, encodeSec: 1 };
  assert.equal(neededDiskBytes(estimate, 1), 13e9);
  assert.equal(neededDiskBytes(estimate, 0), 7e9);
});

test("one small file of every kind is tried first, never the master", () => {
  const file = (remotePath: string, length: number) => ({
    remotePath,
    localPath: "",
    length,
    checksum: "",
  });
  const files = [
    file("subs/index.m3u8", 90),
    file("subs/sub_00000.vtt", 40),
    file("subs/sub_00001.vtt", 20),
    file("high/index.m3u8", 80),
    file("high/seg_00000.ts", 4000),
    file("low/seg_00000.ts", 300),
    file("master.m3u8", 10),
  ];
  assert.deepEqual(
    pickProbes(files).map(({ remotePath }) => remotePath),
    ["high/index.m3u8", "subs/sub_00001.vtt", "low/seg_00000.ts"],
  );
});

test("subtitles: a file next to the film wins, then the track inside, else stop", () => {
  withTempDir((dir) => {
    const filmPath = path.join(dir, "Stalker (1979).mkv");
    const film = readProbe(filmPath, 1, STALKER);
    assert.deepEqual(chooseSubtitles(film, undefined), {
      kind: "track",
      streamIndex: 5,
      language: "hr",
      label: "Hrvatski",
    });
    const sidecar = path.join(dir, "Stalker (1979).hr.srt");
    writeFileSync(sidecar, "");
    assert.equal(chooseSubtitles(film, undefined).kind, "file");
    assert.equal(chooseSubtitles(film, "none").kind, "none");

    const other: FilmInfo = { ...film, path: "/x/Other.mkv", subtitles: [] };
    assert.throws(() => chooseSubtitles(other, undefined), /Other\.hr\.srt/);
    assert.throws(
      () =>
        chooseSubtitles(
          { ...other, subtitles: [{ index: 2, language: "hrv", codec: "dvd_subtitle" }] },
          undefined,
        ),
      /No Croatian subtitles/,
    );
  });
});

test("subtitles in Windows-1250 and UTF-8 are both read", () => {
  const cp1250 = Uint8Array.from([0x9a, 0x74, 0x6f, 0x20, 0xe8, 0xf0, 0x9e]);
  assert.equal(decodeSubtitleBytes(cp1250), "što čđž");
  assert.equal(decodeSubtitleBytes(Buffer.from("što")), "što");
});

test("misread Croatian letters are repaired, correct text is left alone", () => {
  assert.deepEqual(repairCroatianLetters("Sjeæam se. Èekaj, doði, veèeras"), {
    text: "Sjećam se. Čekaj, dođi, večeras",
    repaired: 4,
  });
  const correct = "Kći čita Molièrea, è, è, è";
  assert.equal(repairCroatianLetters(correct).text, correct);
});

test("SRT oddities become clean cues", () => {
  const cues = parseSubtitles(
    [
      "\uFEFF1",
      "00:00:01,000 --> 00:00:02,500",
      '<font color="#fff">Dobar</font> <i>dan</i>',
      "",
      "drugi red",
      "",
      "2",
      "00:00:03,000 --> 00:00:04,000",
      "{\\an8}Gore & dolje < 5",
      "3",
      "01:00:00,000 --> 01:00:01,000",
      "1979",
      "",
      "4",
      "00:00:09,000 --> 00:00:08,000",
      "backwards",
    ].join("\r\n"),
  );
  assert.deepEqual(
    cues.map(({ startSec, endSec, settings, payload }) => [startSec, endSec, settings, payload]),
    [
      [1, 2.5, "", ["Dobar <i>dan</i>", "drugi red"]],
      [3, 4, "line:5%", ["Gore &amp; dolje &lt; 5"]],
      [3600, 3601, "", ["1979"]],
    ],
  );
  assert.throws(() => describeSubtitleFit([], 100), /empty/);
  assert.match(describeSubtitleFit(cues, 1000)!, /longer/);
  assert.match(describeSubtitleFit(cues, 9000)!, /incomplete/);
  assert.equal(describeSubtitleFit(cues, 3700), null);
});

const KEY_VALUES = {
  BUNNY_STORAGE_ZONE: "zone",
  BUNNY_STORAGE_PASSWORD: "storage/password+1",
  BUNNY_STORAGE_HOST: "storage.bunnycdn.com",
  BUNNY_CDN_BASE_URL: "https://zone.b-cdn.net/",
  BUNNY_TOKEN_AUTH_KEY: "token-key",
  NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  KINO_SITE_URL: "https://cinema.example",
};

test("keys are read, checked and never shown", () => {
  assert.deepEqual(parseKeysText('# note\nA_KEY = "x=1" \nB=\n'), { A_KEY: "x=1", B: "" });

  const result = toKeys(KEY_VALUES);
  assert.ok(result.status === "ready");
  assert.equal(result.keys.BUNNY_STORAGE_HOST, "https://storage.bunnycdn.com");
  assert.equal(result.keys.BUNNY_CDN_BASE_URL, "https://zone.b-cdn.net");
  assert.equal(result.keys.SCREENING_INVITE_CODE, null);

  const text = createRedactor(result.keys)(
    `storage/password+1 ${encodeURIComponent("storage/password+1")} service-key https://zone.b-cdn.net/a/master.m3u8?token=abc&expires=1`,
  );
  assert.doesNotMatch(text, /password|service-key|abc/);

  assert.deepEqual(toKeys({ ...KEY_VALUES, KINO_SITE_URL: "" }), {
    status: "incomplete",
    missing: ["KINO_SITE_URL"],
  });
  assert.throws(
    () => toKeys({ ...KEY_VALUES, KINO_SITE_URL: "http://cinema.example" }),
    /https/,
  );
});

test("a keys file others can read is refused", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "keys.env");
    assert.equal(readKeys(file).status, "missing_file");
    writeFileSync(file, "", { mode: 0o644 });
    assert.throws(() => readKeys(file), /chmod 600/);
  });
});

const NOW = Date.UTC(2027, 0, 2, 12);
const HOUR_MS = 3_600_000;
const CURRENT: ScreeningRow = {
  room_slug: "demo",
  title: "Old film",
  premiere_start_unix_ms: NOW + 48 * HOUR_MS,
  film_duration_sec: 3600,
  silence_duration_sec: 20,
  discussion_duration_min: 45,
  video_provider: "hls",
  video_manifest_path: "/screenings/old/master.m3u8",
  poster_image_url: "/old.jpg",
  invite_code_hash: "hash",
  host_passphrase_hash: "host-hash",
  is_active: true,
};
const WANTED = {
  room: "demo",
  startUnixMs: NOW + 72 * HOUR_MS,
  title: "New film",
  inviteCode: null,
  hostPassphrase: null,
  manifestPath: "/screenings/new/master.m3u8",
};
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

test("a running or soon starting screening is protected", () => {
  const at = (startsInHours: number, replace = false) =>
    reviewRoom(
      { ...CURRENT, premiere_start_unix_ms: NOW + startsInHours * HOUR_MS },
      WANTED,
      replace,
      NOW,
    );
  assert.match(at(-0.5).blocker!, /is running/);
  assert.match(at(-1.5).blocker!, /is running/); // discussion after the film
  assert.match(at(1).blocker!, /about to start/);
  assert.equal(at(1, true).blocker, null);
  assert.match(at(1, true).notes.join(), /WARNING/);
  assert.equal(at(48).blocker, null);
  assert.match(at(48).notes.join(), /replaces the planned screening "Old film"/);
  assert.match(at(-10).notes.join(), /is over/);
});

test("the same film at the same time: nothing to change is always fine", () => {
  const review = reviewRoom(
    {
      ...CURRENT,
      premiere_start_unix_ms: NOW + HOUR_MS,
      invite_code_hash: sha256("code"),
      host_passphrase_hash: sha256("phrase"),
    },
    {
      room: "demo",
      title: CURRENT.title,
      startUnixMs: NOW + HOUR_MS,
      manifestPath: CURRENT.video_manifest_path!,
      inviteCode: "code",
      hostPassphrase: "phrase",
    },
    false,
    NOW,
  );
  assert.equal(review.blocker, null);
  assert.deepEqual(review.notes, ["This film is already selected for this time."]);
});

test("the same film at the same time: other changes are named and guarded", () => {
  const at = (startsInHours: number, changes: object, replace = false) =>
    reviewRoom(
      { ...CURRENT, premiere_start_unix_ms: NOW + startsInHours * HOUR_MS },
      {
        ...WANTED,
        title: CURRENT.title,
        startUnixMs: NOW + startsInHours * HOUR_MS,
        manifestPath: CURRENT.video_manifest_path!,
        ...changes,
      },
      replace,
      NOW,
    );
  const cases: Array<[object, RegExp]> = [
    [{ title: "Typo fixed" }, /title changes from "Old film" to "Typo fixed"/],
    [{ inviteCode: "other" }, /invite code changes/],
    [{ hostPassphrase: "other" }, /host passphrase changes/],
  ];
  for (const [changes, expected] of cases) {
    const early = at(48, changes);
    assert.equal(early.blocker, null);
    assert.match(early.notes.join(), expected);
    assert.doesNotMatch(early.notes.join(), /replaces/);

    assert.match(at(1, changes).blocker!, /about to start/);
    assert.match(at(1, changes).blocker!, expected);
    const forced = at(1, changes, true);
    assert.equal(forced.blocker, null);
    assert.match(forced.notes.join(), /WARNING/);
    assert.match(forced.notes.join(), expected);
  }
});

test("another film: a new host passphrase is named", () => {
  assert.match(
    reviewRoom(CURRENT, { ...WANTED, hostPassphrase: "other" }, false, NOW).notes.join(),
    /host passphrase changes/,
  );
});

test("a lock holds only while its run is alive", () => {
  withTempDir((dir) => {
    const lock = path.join(dir, "lock");
    const gone = String(spawnSync(process.execPath, ["-e", ""]).pid);
    for (const left of ["", "\n", "0", "-1", "12.5", "abc", "\0\0\0\0", "99999999999999", gone]) {
      writeFileSync(lock, left);
      const unlock = lockFolder(dir);
      assert.equal(readFileSync(lock, "utf8"), String(process.pid), JSON.stringify(left));
      unlock();
      assert.ok(!existsSync(lock));
    }
    lockFolder(dir);
    assert.throws(() => lockFolder(dir), /already being prepared/);
  });
});

test("a keys file copied into the repository stays out of git", () => {
  const isIgnored = (file: string) =>
    spawnSync("git", ["check-ignore", "--no-index", "-q", file]).status === 0;
  for (const file of ["keys.env", "kino-keys.env", "scripts/kino/keys.env", "keys.env.bak", "keys.env~", ".env.local"]) {
    assert.ok(isIgnored(file), file);
  }
  for (const file of ["kino-keys.example.env", ".env.example", "scripts/kino/keys.ts"]) {
    assert.ok(!isIgnored(file), file);
  }
});

test("a room without an invite code is refused", () => {
  assert.match(reviewRoom(null, WANTED, false, NOW).blocker!, /anyone could watch/);
  assert.equal(
    reviewRoom(null, { ...WANTED, inviteCode: "code" }, false, NOW).blocker,
    null,
  );
});

test("the row changes only what the film changes", () => {
  const selection = {
    ...WANTED,
    title: "Stalker (1979)",
    durationSec: 9713.2,
    hostPassphrase: null,
  };
  const row = buildRow(CURRENT, selection);
  assert.equal(row.film_duration_sec, 9714);
  assert.equal(row.poster_image_url, null);
  assert.ok(!("invite_code_hash" in row) && !("host_passphrase_hash" in row));
  assert.ok(!("video_manifest_url" in row));

  const sameFilm = buildRow(
    { ...CURRENT, video_manifest_path: WANTED.manifestPath },
    { ...selection, inviteCode: "code" },
  );
  assert.ok(!("poster_image_url" in sameFilm));
  assert.match(String(sameFilm.invite_code_hash), /^[0-9a-f]{64}$/);
});

test("costs name their amounts and source", () => {
  const text = describeCosts(4e9, 3e9, 10).join("\n");
  assert.match(text, /\$0\.04 a month/);
  assert.match(text, /\$0\.03 per viewer, about \$0\.30 for 10 viewers/);
  assert.match(text, /docs\.bunny\.net/);
});
