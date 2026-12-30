import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, statfs, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { createStorageClient, describeFiles } from "./bunnyStorage";
import {
  convertPicture,
  estimateConversion,
  neededDiskBytes,
  packageStream,
  planRenditions,
  remainingEncodeShare,
  SETTINGS_VERSION,
  type Estimate,
} from "./convert";
import { describeCosts } from "./costs";
import { KinoError } from "./errors";
import { chooseAudio, fileName, fingerprintFilm, probeFilm } from "./film";
import { createRedactor, keysFilePath, readKeys, type Keys } from "./keys";
import {
  findFilm,
  formatBytes,
  formatDuration,
  formatShowtime,
  parseRoom,
  parseShowtime,
  slugify,
  titleFromFile,
} from "./request";
import {
  readScreening,
  reviewRoom,
  selectFilm,
  type Selection,
} from "./screening";
import { chooseSubtitles } from "./subtitles";
import { findFfmpeg, findTestBrowser, stopAllTools } from "./tools";
import { checkCdnFile, checkPlayback, checkSite, createCdnReader, pickSamples } from "./verify";

const USAGE = `Prepares a film for projection: converts it, uploads it to Bunny, selects it for
the room and checks that it plays.

  pnpm kino:prepare <film> "<showtime>"             only checks and estimates
  pnpm kino:prepare <film> "<showtime>" --confirm   does it

  <film>       a file, or part of its name in ~/Movies, for example: stalker
  <showtime>   your local time: "2027-01-02 20:30", "tomorrow 20:30" or "20:30"

Options:
  --room <name>         room (default: demo)
  --title <text>        title in the room (default: the file name)
  --subtitles <file>    subtitles to use, or "none" (default: Croatian)
  --audio <number>      sound track, counted from 1 (default: the main one)
  --viewers <number>    viewers for the cost estimate (default: 10)
  --convert-only        converts on this computer, uploads and selects nothing
  --replace-running     allows replacing a screening that runs or starts soon
  --confirm             uploads to Bunny and changes the screening

Stop it with Ctrl+C at any time; the same command continues where it stopped.
Keys: see kino-keys.example.env`;

/** The film must be ready this long before the doors open. */
const LATEST_FINISH_MS = 2 * 60 * 1000;

let redact = createRedactor(null);
const say = (line: string) => process.stdout.write(`${redact(line)}\n`);

function shortHash(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 10);
}

function lockFolder(dir: string): () => void {
  const lockPath = path.join(dir, "lock");
  try {
    const pid = Number(readFileSync(lockPath, "utf8"));
    process.kill(pid, 0);
    throw new KinoError(
      `This film is already being prepared by another run (process ${pid}).`,
    );
  } catch (error) {
    if (error instanceof KinoError) {
      throw error;
    }
    // No lock, or its process is gone.
    rmSync(lockPath, { force: true });
  }
  writeFileSync(lockPath, String(process.pid), { flag: "wx" });
  return () => rmSync(lockPath, { force: true });
}

async function getEstimate(
  workDir: string,
  compute: (tempDir: string) => Promise<Estimate>,
): Promise<Estimate> {
  const cachePath = path.join(workDir, "estimate.json");
  try {
    return JSON.parse(await readFile(cachePath, "utf8")) as Estimate;
  } catch {
    // Not estimated yet.
  }
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "kino-estimate-"));
  const removeTempDir = () => rmSync(tempDir, { recursive: true, force: true });
  process.once("exit", removeTempDir);
  try {
    const estimate = await compute(tempDir);
    await mkdir(workDir, { recursive: true });
    await writeFile(cachePath, JSON.stringify(estimate));
    return estimate;
  } finally {
    process.off("exit", removeTempDir);
    await rm(tempDir, { recursive: true, force: true });
  }
}

function loadKeys(): { keys: Keys | null; problem: string | null } {
  const filePath = keysFilePath();
  const result = readKeys(filePath);
  if (result.status === "ready") {
    redact = createRedactor(result.keys);
    return { keys: result.keys, problem: null };
  }
  return {
    keys: null,
    problem:
      result.status === "missing_file"
        ? `There is no keys file at ${filePath}. See kino-keys.example.env.`
        : `The keys file lacks ${result.missing.join(", ")}. See kino-keys.example.env.`,
  };
}

async function main(): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs({
      // pnpm hands the separating "--" on to the script.
      args: process.argv.slice(2).filter((arg) => arg !== "--"),
      allowPositionals: true,
      options: {
        room: { type: "string", default: "demo" },
        title: { type: "string" },
        subtitles: { type: "string" },
        audio: { type: "string" },
        viewers: { type: "string", default: "10" },
        "convert-only": { type: "boolean", default: false },
        "replace-running": { type: "boolean", default: false },
        confirm: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    throw new KinoError(`${(error as Error).message}\n\n${USAGE}`);
  }
  const { values, positionals } = parsed;
  if (values.help || !positionals.length) {
    say(USAGE);
    return;
  }
  const convertOnly = values["convert-only"];
  if (positionals.length > 2 || (positionals.length < 2 && !convertOnly)) {
    throw new KinoError(
      `Give the film and the showtime, each in quotes if it has spaces.\n\n${USAGE}`,
    );
  }
  if (convertOnly && values.confirm) {
    throw new KinoError("Use either --convert-only or --confirm.");
  }

  // --- Checks -----------------------------------------------------------------
  const filmPath = findFilm(
    positionals[0],
    process.env.KINO_MOVIES_DIR || path.join(os.homedir(), "Movies"),
  );
  const showtime = positionals[1] ? parseShowtime(positionals[1]) : null;
  if (showtime && showtime.getTime() <= Date.now() + LATEST_FINISH_MS) {
    throw new KinoError(`The showtime ${formatShowtime(showtime)} is not in the future.`);
  }
  const room = parseRoom(values.room);
  const viewers = Number(values.viewers);
  if (!Number.isInteger(viewers) || viewers < 1) {
    throw new KinoError("--viewers must be a whole number.");
  }
  const title = values.title?.trim() || titleFromFile(filmPath);

  const tools = await findFfmpeg();
  const film = await probeFilm(tools, filmPath);
  const audio = chooseAudio(film, values.audio);
  const subtitles = chooseSubtitles(film, values.subtitles);
  const renditions = planRenditions(film);

  say(`Film:       ${fileName(film)}, ${formatDuration(film.durationSec)}, ${film.videoCodec} ${film.width}x${film.height}, ${formatBytes(film.sizeBytes)}`);
  say(`Sound:      ${audio.language}${audio.title ? ` (${audio.title})` : ""}${film.audio.length > 1 ? `, one of ${film.audio.length} tracks` : ""}`);
  say(
    `Subtitles:  ${
      subtitles.kind === "none"
        ? "none"
        : `${subtitles.label}, from ${subtitles.kind === "file" ? path.basename(subtitles.path) : "inside the film"}`
    }`,
  );
  if (showtime) {
    say(`Showtime:   ${formatShowtime(showtime)}, room "${room}", title "${title}"`);
  }
  say(`Converter:  ${tools.source}`);

  const mediaId = shortHash(
    await fingerprintFilm(filmPath),
    SETTINGS_VERSION,
    String(audio.index),
  );
  const slug = slugify(titleFromFile(filmPath));
  const workRoot = path.join(
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
    "kino",
  );
  const workDir = path.join(workRoot, `${slug}-${mediaId}`);
  const versionId = shortHash(
    mediaId,
    subtitles.kind === "file"
      ? createHash("sha256").update(await readFile(subtitles.path)).digest("hex")
      : subtitles.kind === "track"
        ? `track ${subtitles.streamIndex}`
        : "none",
    subtitles.kind === "none" ? "" : subtitles.language,
  );
  const versionDir = path.join(workDir, `version-${versionId}`);
  const remoteDir = `screenings/${slug}-${versionId}`;

  say("Estimating size and time from short clips ...");
  const estimate = await getEstimate(workDir, (tempDir) =>
    estimateConversion(tools, film, tempDir),
  );
  const encodeShare = await remainingEncodeShare(workDir, film);
  const encodeSecLeft = estimate.encodeSec * encodeShare;
  say(
    `Converted:  about ${formatBytes(estimate.bytes)}, H.264 ${renditions.map(({ width, height }) => `${width}x${height}`).join(" and ")}. ` +
      (encodeShare
        ? `Takes about ${formatDuration(encodeSecLeft)} on this computer.`
        : "Already converted."),
  );
  for (const line of describeCosts(estimate.bytes, estimate.highBytes, viewers)) {
    say(`Cost:       ${line}`);
  }

  const problems: string[] = [];
  await mkdir(workRoot, { recursive: true });
  const disk = await statfs(workRoot);
  const freeBytes = disk.bavail * disk.bsize;
  const neededBytes = encodeShare ? neededDiskBytes(estimate) * encodeShare : 0;
  say(`Disk:       ${formatBytes(freeBytes)} free, up to ${formatBytes(neededBytes)} needed`);
  if (freeBytes < neededBytes) {
    problems.push(`Not enough free disk space in ${workRoot}.`);
  }
  if (showtime && Date.now() + encodeSecLeft * 1000 > showtime.getTime()) {
    problems.push("The conversion would not finish before the showtime.");
  }

  let keys: Keys | null = null;
  let selection: Selection | null = null;
  if (!convertOnly && showtime) {
    const loaded = loadKeys();
    keys = loaded.keys;
    if (loaded.problem) {
      problems.push(loaded.problem);
    }
    if (keys) {
      selection = {
        room,
        title,
        startUnixMs: showtime.getTime(),
        durationSec: film.durationSec,
        manifestPath: `/${remoteDir}/master.m3u8`,
        inviteCode: keys.SCREENING_INVITE_CODE?.trim() || null,
        hostPassphrase: keys.SCREENING_HOST_PASSPHRASE?.trim() || null,
      };
      const review = reviewRoom(
        await readScreening(keys, room),
        selection,
        values["replace-running"],
      );
      review.notes.forEach((note) => say(`Room:       ${note}`));
      if (review.blocker) {
        problems.push(review.blocker);
      }
      await createStorageClient(keys).list(remoteDir);
      say("Bunny:      the storage key works");
    }
  }

  if (problems.length) {
    say("");
    problems.forEach((problem) => say(`PROBLEM: ${problem}`));
    if (values.confirm || convertOnly) {
      throw new KinoError("Nothing was changed.");
    }
  }
  if (!values.confirm && !convertOnly) {
    say("");
    say("This was a dry run: nothing was converted, uploaded or changed.");
    say(
      problems.length
        ? "Solve the problem above, then run it again."
        : "To do it, run the same command with --confirm.",
    );
    return;
  }

  // --- Conversion ---------------------------------------------------------------
  mkdirSync(workDir, { recursive: true });
  const unlock = lockFolder(workDir);
  process.once("exit", unlock);
  say("");
  const picture = await convertPicture({ tools, film, audio, workDir, say });
  const files = await describeFiles(
    await packageStream({
      tools,
      film,
      subtitles,
      workDir,
      versionDir,
      picture,
      say,
    }),
  );
  const totalBytes = files.reduce((sum, file) => sum + file.length, 0);
  say(`Conversion: done, ${formatBytes(totalBytes)} in ${workDir}`);
  if (convertOnly) {
    say("Nothing was uploaded or selected.");
    return;
  }
  if (!keys || !selection) {
    throw new KinoError("The keys are missing.");
  }
  selection.durationSec = picture.durationSec;

  // --- Upload -------------------------------------------------------------------
  const storage = createStorageClient(keys);
  const cdn = createCdnReader(keys, selection.manifestPath);
  const siteUrl = keys.KINO_SITE_URL;
  const missing = await storage.findMissing(remoteDir, files);
  if (missing.length) {
    // One small piece goes all the way first: a wrong setting shows up before
    // gigabytes are uploaded.
    const probe =
      files.find((file) => file.remotePath.startsWith("subs/")) ?? files[0];
    await storage.upload(remoteDir, probe);
    await checkCdnFile(cdn, probe, siteUrl);

    const missingBytes = missing.reduce((sum, file) => sum + file.length, 0);
    say(
      `Upload:     ${formatBytes(missingBytes)}${missing.length < files.length ? " still missing" : ""}`,
    );
    const startedAt = Date.now();
    let lastShown = startedAt;
    await storage.uploadAll(remoteDir, missing, (uploaded) => {
      if (Date.now() - lastShown < 30_000 && uploaded < missingBytes) {
        return;
      }
      lastShown = Date.now();
      const left =
        ((Date.now() - startedAt) / 1000) * (missingBytes / uploaded - 1);
      say(
        `Upload:     ${Math.floor((uploaded / missingBytes) * 100)} %` +
          (left > 1 ? `, about ${formatDuration(left)} left` : ""),
      );
    });
    if ((await storage.findMissing(remoteDir, files)).length) {
      throw new KinoError(
        "Bunny does not have all files yet. Run the same command again.",
      );
    }
  } else {
    say("Upload:     Bunny already has everything.");
  }

  // --- Check, then select -------------------------------------------------------
  for (const sample of pickSamples(files)) {
    await checkCdnFile(cdn, sample, siteUrl);
  }
  say("Check:      Bunny delivers the film unchanged and only with a signed link.");
  say(
    `Check:      ${await checkPlayback({
      cdn,
      tools,
      browserPath: await findTestBrowser(),
      durationSec: picture.durationSec,
      hasSubtitles: subtitles.kind !== "none",
    })}`,
  );

  if (selection.startUnixMs <= Date.now() + LATEST_FINISH_MS) {
    throw new KinoError(
      "The showtime has passed or is only moments away, so the film was not selected. It is converted and uploaded: run the command again with a later showtime.",
    );
  }
  const current = await readScreening(keys, room);
  const review = reviewRoom(current, selection, values["replace-running"]);
  if (review.blocker) {
    throw new KinoError(
      `${review.blocker} The film is converted and uploaded, but not selected.`,
    );
  }
  await selectFilm(keys, current, selection);
  say(`Selected:   "${title}" in room "${room}"`);
  for (const line of await checkSite(keys, selection)) {
    say(`Check:      ${line}`);
  }

  say("");
  say(`READY: ${title}, ${formatShowtime(new Date(selection.startUnixMs))}`);
  say(`Link:        ${siteUrl}/premiere/${room}`);
  say(
    `Invite code: ${selection.inviteCode ? "SCREENING_INVITE_CODE in your keys file" : "the one this room already has"}`,
  );
  say("Open the link before the showtime and enter the code. This computer may be switched off.");
}

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  process.on(signal, () => {
    stopAllTools();
    say("\nStopped. Run the same command again to continue.");
    process.exit(code);
  });
}

main().catch((error: unknown) => {
  stopAllTools();
  const message =
    error instanceof KinoError
      ? error.message
      : `Unexpected problem: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
  process.stderr.write(`${redact(`\nSTOPPED: ${message}`)}\n`);
  process.exitCode = 1;
});
