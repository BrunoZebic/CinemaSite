import { existsSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  buildSegmentWindows,
  buildSubtitlePlaylist,
  parseMediaPlaylistDurations,
  segmentWebVtt,
} from "@/lib/subtitles/hlsVtt";
import { KinoError } from "./errors";
import type { AudioTrack, FilmInfo } from "./film";
import {
  decodeSubtitleBytes,
  describeSubtitleFit,
  parseSubtitles,
  repairCroatianLetters,
  type SubtitleSource,
} from "./subtitles";
import { run, type FfmpegTools } from "./tools";

/** Part of the work folder name: raise it when the output changes. */
export const SETTINGS_VERSION = "h264-aac-ts-1";

const SEGMENT_SEC = 6;
const GOPS_PER_SEGMENT = 3;
const SEGMENTS_PER_PART = 20;
const AUDIO_KBPS = 160;
/** How much of the end of a file may lack a picture before it counts as broken. */
const MISSING_PICTURE_LIMIT_SEC = 30;

export type Rendition = {
  name: "high" | "low";
  width: number;
  height: number;
  crf: number;
  maxKbps: number;
  preset: string;
};

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

function fit(film: FilmInfo, maxWidth: number, maxHeight: number) {
  const scale = Math.min(
    1,
    maxWidth / film.displayWidth,
    maxHeight / film.height,
  );
  return {
    width: even(film.displayWidth * scale),
    height: even(film.height * scale),
  };
}

export function planRenditions(film: FilmInfo): Rendition[] {
  const high: Rendition = {
    name: "high",
    ...fit(film, 1920, 1080),
    crf: 20,
    maxKbps: 6000,
    preset: "fast",
  };
  const low: Rendition = {
    name: "low",
    ...fit(film, 854, 480),
    crf: 23,
    maxKbps: 1200,
    preset: "veryfast",
  };
  return high.height > low.height * 1.25 ? [high, low] : [high];
}

export type Timing = {
  gopFrames: number;
  segmentFrames: number;
  partFrames: number;
  partCount: number;
};

export function planTiming(film: FilmInfo): Timing {
  const fps = film.fps.num / film.fps.den;
  const gopFrames = Math.round((fps * SEGMENT_SEC) / GOPS_PER_SEGMENT);
  const segmentFrames = gopFrames * GOPS_PER_SEGMENT;
  const partFrames = segmentFrames * SEGMENTS_PER_PART;
  return {
    gopFrames,
    segmentFrames,
    partFrames,
    partCount: Math.max(1, Math.ceil((film.durationSec * fps) / partFrames)),
  };
}

function framesToSec(film: FilmInfo, frames: number): number {
  return (frames * film.fps.den) / film.fps.num;
}

function encodeArgs(
  film: FilmInfo,
  renditions: Rendition[],
  startFrame: number,
  frameCount: number,
  outputFor: (rendition: Rendition) => string[],
): string[] {
  const { gopFrames } = planTiming(film);
  // Cutting half a frame early keeps rounded timestamps from moving a frame
  // into the neighbouring part.
  const startSec = Math.max(0, framesToSec(film, startFrame - 0.5));
  const filters = [
    ...(film.interlaced ? ["bwdif=mode=send_frame"] : []),
    ...(startFrame > 0
      ? [`setpts=PTS-${framesToSec(film, 0.5).toFixed(6)}/TB`]
      : []),
    `fps=${film.fps.num}/${film.fps.den}:start_time=0`,
  ].join(",");
  const inputs = renditions.map((_, index) => `[in${index}]`).join("");
  const graph = [
    `[0:${film.videoIndex}]${filters},split=${renditions.length}${inputs}`,
    ...renditions.map(
      ({ width, height, name }, index) =>
        `[in${index}]scale=${width}:${height}:flags=lanczos,setsar=1,format=yuv420p[${name}]`,
    ),
  ].join(";");

  return [
    "-nostdin",
    "-v",
    "error",
    "-y",
    "-ss",
    startSec.toFixed(6),
    "-i",
    film.path,
    "-filter_complex",
    graph,
    ...renditions.flatMap((rendition) => [
      "-map",
      `[${rendition.name}]`,
      "-frames:v",
      String(frameCount),
      "-c:v",
      "libx264",
      "-preset",
      rendition.preset,
      "-profile:v",
      "high",
      "-crf",
      String(rendition.crf),
      "-maxrate",
      `${rendition.maxKbps}k`,
      "-bufsize",
      `${rendition.maxKbps * 2}k`,
      "-g",
      String(gopFrames),
      "-keyint_min",
      String(gopFrames),
      "-sc_threshold",
      "0",
      "-map_metadata",
      "-1",
      ...outputFor(rendition),
    ]),
  ];
}

export type Estimate = {
  bytes: number;
  highBytes: number;
  encodeSec: number;
};

const ESTIMATE_POSITIONS = [0.1, 0.3, 0.5, 0.7, 0.9];
const ESTIMATE_CLIP_SEC = 8;
/** MPEG-TS packaging and subtitles on top of picture and sound. */
const PACKAGING_OVERHEAD = 1.05;

/** Encodes a few short clips with the real settings and extrapolates. */
export async function estimateConversion(
  tools: FfmpegTools,
  film: FilmInfo,
  tempDir: string,
): Promise<Estimate> {
  const renditions = planRenditions(film);
  const fps = film.fps.num / film.fps.den;
  const clipSec = Math.min(ESTIMATE_CLIP_SEC, film.durationSec / 5);
  const clipFrames = Math.max(1, Math.floor(clipSec * fps));
  const sizes = { high: 0, low: 0 };
  let elapsedMs = 0;

  for (const [index, position] of ESTIMATE_POSITIONS.entries()) {
    const outputs = renditions.map(({ name }) =>
      path.join(tempDir, `${name}-${index}.h264`),
    );
    const startedAt = Date.now();
    await run(
      tools.ffmpeg,
      encodeArgs(
        film,
        renditions,
        Math.floor(film.durationSec * position * fps),
        clipFrames,
        ({ name }) => ["-f", "h264", path.join(tempDir, `${name}-${index}.h264`)],
      ),
      { lowPriority: true },
    );
    elapsedMs += Date.now() - startedAt;
    for (const [i, output] of outputs.entries()) {
      sizes[renditions[i].name] += (await stat(output)).size;
      await rm(output);
    }
  }

  const factor =
    film.durationSec / ((clipFrames / fps) * ESTIMATE_POSITIONS.length);
  const audioBytes = (AUDIO_KBPS * 1000 * film.durationSec) / 8;
  const highBytes = (sizes.high * factor + audioBytes) * PACKAGING_OVERHEAD;
  const lowBytes =
    renditions.length > 1
      ? (sizes.low * factor + audioBytes) * PACKAGING_OVERHEAD
      : 0;
  return {
    bytes: highBytes + lowBytes,
    highBytes,
    encodeSec: (elapsedMs / 1000) * factor,
  };
}

/**
 * The parts and the finished stream exist side by side for a moment. So however
 * little is left to encode, there must be room for the whole stream once more.
 */
export function neededDiskBytes(
  estimate: Estimate,
  encodeShare: number,
): number {
  return estimate.bytes * 1.5 * (encodeShare + 1) + 1e9;
}

async function countFrames(tools: FfmpegTools, file: string): Promise<number> {
  if (!(await stat(file)).size) {
    return 0;
  }
  const output = await run(tools.ffprobe, [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-count_packets",
    "-show_entries",
    "stream=nb_read_packets",
    "-of",
    "csv=p=0",
    file,
  ]);
  return Number.parseInt(output, 10) || 0;
}

/** Whether a part that was finished earlier is still whole on the disk. */
async function isPartWhole(
  tools: FfmpegTools,
  files: string[],
  frames: number,
): Promise<boolean> {
  const counts = await Promise.all(
    files.map((file) => countFrames(tools, file).catch(() => -1)),
  );
  return counts.every((count) => count === frames);
}

/**
 * Compares the playlists of the picture sizes with each other and the film.
 * Rounding may differ, but not by as much as half a frame: a missing or
 * misplaced frame is a real difference. Returns what is wrong, or null.
 */
export function describePlaylistProblem(
  playlists: string[],
  durationSec: number,
  frameSec: number,
): string | null {
  const [first, ...others] = playlists.map(parseMediaPlaylistDurations);
  for (const other of others) {
    if (other.length !== first.length) {
      return `one picture size has ${first.length} pieces, another ${other.length}`;
    }
    const index = other.findIndex(
      (value, i) => Math.abs(value - first[i]) >= frameSec / 2,
    );
    if (index >= 0) {
      return `piece ${index + 1} lasts ${first[index]} s in one picture size and ${other[index]} s in another`;
    }
  }
  for (const durations of [first, ...others]) {
    const total = durations.reduce((sum, value) => sum + value, 0);
    if (Math.abs(total - durationSec) > 0.5) {
      return `the pieces last ${total.toFixed(1)} s, the film ${durationSec.toFixed(1)} s`;
    }
  }
  return null;
}

export type ConvertInput = {
  tools: FfmpegTools;
  film: FilmInfo;
  audio: AudioTrack;
  workDir: string;
  say: (line: string) => void;
};

export type ConvertedPicture = { mediaDir: string; durationSec: number };

export function isPictureDone(workDir: string): boolean {
  return existsSync(path.join(workDir, "media.json"));
}

/** Share of the film that still has to be encoded, from 0 to 1. */
export async function remainingEncodeShare(
  workDir: string,
  film: FilmInfo,
): Promise<number> {
  if (isPictureDone(workDir)) {
    return 0;
  }
  const { partCount } = planTiming(film);
  const parts = await readdir(path.join(workDir, "parts")).catch(() => []);
  const done = parts.filter((name) => name.endsWith(".json")).length;
  return Math.max(0, 1 - done / partCount);
}

/** Encodes in parts, so a stopped run continues with the first missing one. */
export async function convertPicture({
  tools,
  film,
  audio,
  workDir,
  say,
}: ConvertInput): Promise<ConvertedPicture> {
  const mediaDir = path.join(workDir, "media");
  const donePath = path.join(workDir, "media.json");
  if (isPictureDone(workDir)) {
    say("Conversion: already finished earlier.");
    const { durationSec } = JSON.parse(await readFile(donePath, "utf8")) as {
      durationSec: number;
    };
    return { mediaDir, durationSec };
  }

  const renditions = planRenditions(film);
  const timing = planTiming(film);
  const partsDir = path.join(workDir, "parts");
  await mkdir(partsDir, { recursive: true });

  const partFile = (index: number, name: string) =>
    path.join(partsDir, `${String(index).padStart(4, "0")}-${name}.ts`);
  const frameCounts: number[] = [];
  let encodedParts = 0;
  const startedAt = Date.now();

  for (let index = 0; index < timing.partCount; index += 1) {
    const markerPath = path.join(
      partsDir,
      `${String(index).padStart(4, "0")}.json`,
    );
    if (existsSync(markerPath)) {
      const frames = await readFile(markerPath, "utf8")
        .then((text) => (JSON.parse(text) as { frames: number }).frames)
        .catch(() => -1);
      const files = renditions.map(({ name }) => partFile(index, name));
      if (await isPartWhole(tools, files, frames)) {
        frameCounts.push(frames);
        continue;
      }
      say(`Conversion: part ${index + 1} is damaged and is converted again.`);
      await rm(markerPath);
    }
    if (index > 0 && !encodedParts) {
      say(`Conversion: continuing at part ${index + 1} of ${timing.partCount}.`);
    }

    await run(
      tools.ffmpeg,
      encodeArgs(
        film,
        renditions,
        index * timing.partFrames,
        timing.partFrames,
        ({ name }) => ["-f", "mpegts", `${partFile(index, name)}.tmp`],
      ),
      { lowPriority: true },
    );
    const counts = await Promise.all(
      renditions.map(({ name }) =>
        countFrames(tools, `${partFile(index, name)}.tmp`),
      ),
    );
    if (counts.some((count) => count !== counts[0])) {
      throw new KinoError(`Part ${index + 1} came out uneven. Run it again.`);
    }
    for (const { name } of renditions) {
      await rename(`${partFile(index, name)}.tmp`, partFile(index, name));
    }
    await writeFile(markerPath, JSON.stringify({ frames: counts[0] }));
    frameCounts.push(counts[0]);

    encodedParts += 1;
    const left = timing.partCount - index - 1;
    const secPerPart = (Date.now() - startedAt) / 1000 / encodedParts;
    say(
      `Conversion: ${Math.floor(((index + 1) / timing.partCount) * 100)} %` +
        (left ? `, about ${Math.ceil((left * secPerPart) / 60)} min left` : ""),
    );
  }

  const firstShort = frameCounts.findIndex((count) => count < timing.partFrames);
  if (firstShort >= 0 && frameCounts.slice(firstShort + 1).some(Boolean)) {
    throw new KinoError(
      `The picture has a gap about ${Math.round(framesToSec(film, firstShort * timing.partFrames) / 60)} minutes in. The file looks damaged.`,
    );
  }
  const durationSec = framesToSec(
    film,
    frameCounts.reduce((sum, count) => sum + count, 0),
  );
  if (film.durationSec - durationSec > MISSING_PICTURE_LIMIT_SEC) {
    throw new KinoError(
      `The picture ends ${Math.round(film.durationSec - durationSec)} s before the file does. The file looks incomplete.`,
    );
  }

  const audioPath = path.join(partsDir, "audio.m4a");
  if (!existsSync(audioPath)) {
    say("Conversion: sound");
    await run(
      tools.ffmpeg,
      [
        ...["-nostdin", "-v", "error", "-y", "-i", film.path],
        ...["-map", `0:${audio.index}`, "-ac", "2", "-ar", "48000"],
        // Starts with the picture, fills holes and lasts as long as the picture.
        ...["-af", "aresample=async=1:first_pts=0,apad", "-t", durationSec.toFixed(6)],
        ...["-c:a", "aac", "-b:a", `${AUDIO_KBPS}k`, "-map_metadata", "-1"],
        ...["-f", "mp4", `${audioPath}.tmp`],
      ],
      { lowPriority: true },
    );
    await rename(`${audioPath}.tmp`, audioPath);
  }

  say("Conversion: cutting into stream pieces");
  await rm(mediaDir, { recursive: true, force: true });
  const segmentSec = framesToSec(film, timing.segmentFrames).toFixed(6);
  await Promise.all(
    renditions.map(async ({ name }) => {
      const list = frameCounts
        .flatMap((frames, index) =>
          frames
            ? [
                `file '${path.basename(partFile(index, name))}'`,
                `duration ${framesToSec(film, frames).toFixed(6)}`,
              ]
            : [],
        )
        .join("\n");
      const listPath = path.join(partsDir, `${name}.txt`);
      await writeFile(listPath, `ffconcat version 1.0\n${list}\n`);
      await mkdir(path.join(mediaDir, name), { recursive: true });
      await run(tools.ffmpeg, [
        ...["-nostdin", "-v", "error", "-y"],
        ...["-f", "concat", "-i", listPath, "-i", audioPath],
        ...["-map", "0:v:0", "-map", "1:a:0", "-c", "copy"],
        ...["-f", "hls", "-hls_time", segmentSec, "-hls_playlist_type", "vod"],
        ...["-hls_segment_type", "mpegts", "-hls_flags", "independent_segments"],
        "-hls_segment_filename",
        path.join(mediaDir, name, "seg_%05d.ts"),
        path.join(mediaDir, name, "index.m3u8"),
      ]);
    }),
  );

  const playlists = await Promise.all(
    renditions.map(({ name }) =>
      readFile(path.join(mediaDir, name, "index.m3u8"), "utf8"),
    ),
  );
  const problem = describePlaylistProblem(
    playlists,
    durationSec,
    framesToSec(film, 1),
  );
  if (problem) {
    throw new KinoError(
      `The stream pieces don't add up to the film: ${problem}. The converted parts are kept in ${partsDir}.`,
    );
  }

  await writeFile(`${donePath}.tmp`, JSON.stringify({ durationSec }));
  await rename(`${donePath}.tmp`, donePath);
  await rm(partsDir, { recursive: true, force: true });
  return { mediaDir, durationSec };
}

async function probeSegment(tools: FfmpegTools, file: string) {
  const output = await run(tools.ffprobe, [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,codec_name,profile,level,width,height,start_time,pix_fmt",
    "-of",
    "json",
    file,
  ]);
  const { streams = [] } = JSON.parse(output) as {
    streams?: Array<Record<string, string | number>>;
  };
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  if (
    video?.codec_name !== "h264" ||
    video.profile !== "High" ||
    video.pix_fmt !== "yuv420p" ||
    audio?.codec_name !== "aac"
  ) {
    throw new KinoError("The converted stream is not H.264 with AAC sound.");
  }
  return {
    codecs: `avc1.6400${Number(video.level).toString(16).padStart(2, "0")},mp4a.40.2`,
    pictureStartSec: Number(video.start_time),
  };
}

export type StreamFile = { remotePath: string; localPath: string };

export type PackageInput = {
  tools: FfmpegTools;
  film: FilmInfo;
  subtitles: SubtitleSource;
  workDir: string;
  /** Folder for the subtitle pieces and the master playlist of this version. */
  versionDir: string;
  picture: ConvertedPicture;
  say: (line: string) => void;
};

async function readSubtitleText(
  tools: FfmpegTools,
  film: FilmInfo,
  source: Exclude<SubtitleSource, { kind: "none" }>,
  workDir: string,
): Promise<string> {
  if (source.kind === "file") {
    return decodeSubtitleBytes(await readFile(source.path));
  }
  const extracted = path.join(workDir, `track-${source.streamIndex}.srt`);
  if (!existsSync(extracted)) {
    await run(tools.ffmpeg, [
      ...["-nostdin", "-v", "error", "-y", "-i", film.path],
      ...["-map", `0:${source.streamIndex}`, "-f", "srt", `${extracted}.tmp`],
    ]);
    await rename(`${extracted}.tmp`, extracted);
  }
  return decodeSubtitleBytes(await readFile(extracted));
}

/** Writes subtitles and master playlist, and lists every file to upload. */
export async function packageStream({
  tools,
  film,
  subtitles,
  workDir,
  versionDir,
  picture,
  say,
}: PackageInput): Promise<StreamFile[]> {
  const renditions = planRenditions(film);
  await rm(versionDir, { recursive: true, force: true });
  await mkdir(versionDir, { recursive: true });

  const files: StreamFile[] = [];
  const addFolder = async (localDir: string, remoteDir: string) => {
    for (const name of (await readdir(localDir)).sort()) {
      files.push({
        remotePath: `${remoteDir}/${name}`,
        localPath: path.join(localDir, name),
      });
    }
  };

  const master = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-INDEPENDENT-SEGMENTS"];
  const firstSegment = await probeSegment(
    tools,
    path.join(picture.mediaDir, "high", "seg_00000.ts"),
  );

  if (subtitles.kind !== "none") {
    const source = await readSubtitleText(tools, film, subtitles, workDir);
    const { text, repaired } =
      subtitles.language === "hr"
        ? repairCroatianLetters(source)
        : { text: source, repaired: 0 };
    const cues = parseSubtitles(text);
    const warning = describeSubtitleFit(cues, picture.durationSec);
    say(`Subtitles: ${subtitles.label}, ${cues.length} lines.`);
    if (repaired) {
      say(`Subtitles: ${repaired} broken letters repaired (such as æ to ć).`);
    }
    if (warning) {
      say(`NOTE: ${warning}`);
    }
    const windows = buildSegmentWindows(
      parseMediaPlaylistDurations(
        await readFile(path.join(picture.mediaDir, "high", "index.m3u8"), "utf8"),
      ),
      "sub_",
      firstSegment.pictureStartSec,
    );
    const subsDir = path.join(versionDir, "subs");
    await mkdir(subsDir);
    for (const segment of segmentWebVtt(cues, windows)) {
      await writeFile(path.join(subsDir, segment.window.fileName), segment.text);
    }
    await writeFile(
      path.join(subsDir, "index.m3u8"),
      buildSubtitlePlaylist(windows),
    );
    await addFolder(subsDir, "subs");
    master.push(
      `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="${subtitles.label}",LANGUAGE="${subtitles.language}",DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,URI="subs/index.m3u8"`,
    );
  }

  for (const { name, width, height } of renditions) {
    const dir = path.join(picture.mediaDir, name);
    await addFolder(dir, name);
    const durations = parseMediaPlaylistDurations(
      await readFile(path.join(dir, "index.m3u8"), "utf8"),
    );
    const sizes = await Promise.all(
      durations.map(
        async (_, index) =>
          (await stat(path.join(dir, `seg_${String(index).padStart(5, "0")}.ts`)))
            .size * 8,
      ),
    );
    const peak = Math.max(
      ...sizes.map((bits, index) => bits / Math.max(1, durations[index])),
    );
    const average =
      sizes.reduce((sum, bits) => sum + bits, 0) / picture.durationSec;
    const { codecs } = await probeSegment(tools, path.join(dir, "seg_00000.ts"));
    master.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${Math.ceil(peak)},AVERAGE-BANDWIDTH=${Math.ceil(average)},CODECS="${codecs}",RESOLUTION=${width}x${height},FRAME-RATE=${(film.fps.num / film.fps.den).toFixed(3)}` +
        (subtitles.kind === "none" ? "" : ',SUBTITLES="subs"'),
      `${name}/index.m3u8`,
    );
  }

  const masterPath = path.join(versionDir, "master.m3u8");
  await writeFile(masterPath, `${master.join("\n")}\n`);
  files.push({ remotePath: "master.m3u8", localPath: masterPath });
  return files;
}
