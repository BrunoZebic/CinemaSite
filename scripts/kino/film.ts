import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import path from "node:path";
import { KinoError } from "./errors";
import { run, type FfmpegTools } from "./tools";

export type AudioTrack = {
  index: number;
  language: string;
  title: string;
  channels: number;
  isDefault: boolean;
  isCommentary: boolean;
};

export type SubtitleTrack = { index: number; language: string; codec: string };

export type FilmInfo = {
  path: string;
  sizeBytes: number;
  durationSec: number;
  videoIndex: number;
  videoCodec: string;
  width: number;
  height: number;
  /** Width after correcting for non-square pixels. */
  displayWidth: number;
  interlaced: boolean;
  fps: { num: number; den: number };
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
};

type ProbeStream = {
  index: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  field_order?: string;
  avg_frame_rate?: string;
  color_transfer?: string;
  channels?: number;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
};

export type ProbeOutput = {
  streams?: ProbeStream[];
  format?: { duration?: string };
};

const STANDARD_FPS = [
  { num: 24000, den: 1001 },
  { num: 24, den: 1 },
  { num: 25, den: 1 },
  { num: 30000, den: 1001 },
  { num: 30, den: 1 },
  { num: 50, den: 1 },
  { num: 60000, den: 1001 },
  { num: 60, den: 1 },
];

function parseRatio(text: string | undefined, separator: string): number {
  const [a, b] = (text ?? "").split(separator).map(Number);
  return a > 0 && b > 0 ? a / b : Number.NaN;
}

export function nearestFps(rate: number): { num: number; den: number } {
  if (!(rate > 0)) {
    throw new KinoError("The film has no readable frame rate.");
  }
  return STANDARD_FPS.reduce((best, candidate) =>
    Math.abs(candidate.num / candidate.den - rate) <
    Math.abs(best.num / best.den - rate)
      ? candidate
      : best,
  );
}

export function readProbe(
  filmPath: string,
  sizeBytes: number,
  probe: ProbeOutput,
): FilmInfo {
  const streams = probe.streams ?? [];
  const video = streams.find(
    (stream) =>
      stream.codec_type === "video" && !stream.disposition?.attached_pic &&
      parseRatio(stream.avg_frame_rate, "/") > 0,
  );
  if (!video?.width || !video.height) {
    throw new KinoError("This file has no picture track.");
  }
  if (["smpte2084", "arib-std-b67"].includes(video.color_transfer ?? "")) {
    throw new KinoError(
      "This is an HDR film. Its colours would come out wrong, so please use an SDR version.",
    );
  }
  const audio = streams
    .filter((stream) => stream.codec_type === "audio")
    .map((stream): AudioTrack => {
      const title = stream.tags?.title ?? "";
      return {
        index: stream.index,
        language: stream.tags?.language ?? "und",
        title,
        channels: stream.channels ?? 2,
        isDefault: Boolean(stream.disposition?.default),
        isCommentary:
          Boolean(stream.disposition?.comment) || /comment/i.test(title),
      };
    });
  if (!audio.length) {
    throw new KinoError("This file has no sound track.");
  }
  const durationSec = Number(probe.format?.duration);
  if (!(durationSec > 0)) {
    throw new KinoError("The length of this film can't be read.");
  }

  const pixelRatio = parseRatio(video.sample_aspect_ratio, ":") || 1;
  return {
    path: filmPath,
    sizeBytes,
    durationSec,
    videoIndex: video.index,
    videoCodec: video.codec_name ?? "unknown",
    width: video.width,
    height: video.height,
    displayWidth: Math.round(video.width * pixelRatio),
    interlaced: ["tt", "bb", "tb", "bt"].includes(video.field_order ?? ""),
    fps: nearestFps(parseRatio(video.avg_frame_rate, "/")),
    audio,
    subtitles: streams
      .filter((stream) => stream.codec_type === "subtitle")
      .map((stream) => ({
        index: stream.index,
        language: (stream.tags?.language ?? "und").toLowerCase(),
        codec: stream.codec_name ?? "unknown",
      })),
  };
}

export async function probeFilm(
  tools: FfmpegTools,
  filmPath: string,
): Promise<FilmInfo> {
  const output = await run(tools.ffprobe, [
    "-v",
    "error",
    "-show_streams",
    "-show_format",
    "-of",
    "json",
    filmPath,
  ]);
  const { size } = await stat(filmPath);
  return readProbe(filmPath, size, JSON.parse(output) as ProbeOutput);
}

export function chooseAudio(film: FilmInfo, requested?: string): AudioTrack {
  if (requested !== undefined) {
    const track = film.audio[Number(requested) - 1];
    if (!track) {
      throw new KinoError(
        `This film has ${film.audio.length} sound track(s); --audio takes 1 to ${film.audio.length}.`,
      );
    }
    return track;
  }
  const films = film.audio.filter((track) => !track.isCommentary);
  return films.find((track) => track.isDefault) ?? films[0] ?? film.audio[0];
}

const SAMPLE_BYTES = 1024 * 1024;

/** Recognises the same film again without reading all of it. */
export async function fingerprintFilm(filmPath: string): Promise<string> {
  const { size } = await stat(filmPath);
  const hash = createHash("sha256").update(String(size));
  const file = await open(filmPath, "r");
  try {
    for (let step = 0; step <= 8; step += 1) {
      const position = Math.floor((Math.max(0, size - SAMPLE_BYTES) * step) / 8);
      const { buffer, bytesRead } = await file.read(
        Buffer.alloc(SAMPLE_BYTES),
        0,
        SAMPLE_BYTES,
        position,
      );
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
  return hash.digest("hex");
}

export function fileName(film: FilmInfo): string {
  return path.basename(film.path);
}
