import { existsSync } from "node:fs";
import path from "node:path";
import type { WebVttCue } from "@/lib/subtitles/hlsVtt";
import { KinoError } from "./errors";
import type { FilmInfo } from "./film";

export type SubtitleSource =
  | { kind: "file"; path: string; language: string; label: string }
  | { kind: "track"; streamIndex: number; language: string; label: string }
  | { kind: "none" };

const LABELS: Record<string, string> = { hr: "Hrvatski", en: "English" };
const TEXT_CODECS = new Set(["subrip", "ass", "ssa", "webvtt", "mov_text", "text"]);

function fromFile(filePath: string): SubtitleSource {
  const suffix = path
    .basename(filePath, path.extname(filePath))
    .match(/\.(hr|hrv|en|eng)$/i)?.[1]
    .toLowerCase();
  const language = suffix?.startsWith("en") ? "en" : "hr";
  return { kind: "file", path: filePath, language, label: LABELS[language] };
}

export function chooseSubtitles(
  film: FilmInfo,
  requested: string | undefined,
): SubtitleSource {
  if (requested === "none") {
    return { kind: "none" };
  }
  if (requested) {
    const filePath = path.resolve(requested);
    if (!/\.(srt|vtt)$/i.test(filePath) || !existsSync(filePath)) {
      throw new KinoError(`There is no .srt or .vtt file at ${filePath}.`);
    }
    return fromFile(filePath);
  }

  const stem = film.path.slice(0, -path.extname(film.path).length);
  for (const suffix of [".hr.srt", ".hrv.srt", ".hr.vtt"]) {
    if (existsSync(stem + suffix)) {
      return fromFile(stem + suffix);
    }
  }

  const track = film.subtitles.find(
    ({ language, codec }) =>
      /^(hr|hrv|scr)$/.test(language) && TEXT_CODECS.has(codec),
  );
  if (track) {
    return {
      kind: "track",
      streamIndex: track.index,
      language: "hr",
      label: LABELS.hr,
    };
  }
  throw new KinoError(
    `No Croatian subtitles found. Put "${path.basename(stem)}.hr.srt" next to the film, or add --subtitles <file> or --subtitles none.`,
  );
}

/** Older Croatian subtitle files are often Windows-1250 instead of UTF-8. */
export function decodeSubtitleBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1250").decode(bytes);
  }
}

const MISREAD: Record<string, string> = {
  æ: "ć",
  è: "č",
  ð: "đ",
  Æ: "Ć",
  È: "Č",
  Ð: "Đ",
};

/**
 * Croatian that was once read as Western European has æ, è and ð instead of ć, č
 * and đ. Left alone if any of the right letters occur: then è may be a name.
 */
export function repairCroatianLetters(text: string): {
  text: string;
  repaired: number;
} {
  const misread = text.match(/[æèðÆÈÐ]/g)?.length ?? 0;
  if (misread < 3 || /[ćčđĆČĐ]/.test(text)) {
    return { text, repaired: 0 };
  }
  return {
    text: text.replace(/[æèðÆÈÐ]/g, (letter) => MISREAD[letter]),
    repaired: misread,
  };
}

function toSeconds(timestamp: string): number {
  return timestamp
    .replace(",", ".")
    .split(":")
    .reduce((total, part) => total * 60 + Number(part), 0);
}

function cleanLine(line: string): string {
  return line
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<(?!\/?[ibu]>)\/?[a-z][^>]*>/gi, "")
    .replace(/&(?!(amp|lt|gt|nbsp|lrm|rlm);)/g, "&amp;")
    .replace(/<(?!\/?[ibu]>)/gi, "&lt;")
    .trim();
}

/** Reads SRT, and WebVTT without styles. */
export function parseSubtitles(text: string): WebVttCue[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const timing =
    /^\s*((?:\d+:)?\d+:\d+[,.]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[,.]\d+)/;
  const starts = lines.flatMap((line, index) => (timing.test(line) ? [index] : []));

  return starts
    .map((lineIndex, position): WebVttCue => {
      const [, start, end] = lines[lineIndex].match(timing)!;
      const next = starts[position + 1];
      let bodyEnd = next ?? lines.length;
      // The line before a timing line is the number of that cue.
      if (next !== undefined && /^\s*\d+\s*$/.test(lines[next - 1])) {
        bodyEnd = next - 1;
      }
      const body = lines.slice(lineIndex + 1, bodyEnd);
      const atTop = body.some((line) => /\{\\an[789]\}/.test(line));
      return {
        identifier: null,
        startSec: toSeconds(start),
        endSec: toSeconds(end),
        settings: atTop ? "line:5%" : "",
        payload: body.map(cleanLine).filter(Boolean),
      };
    })
    .filter((cue) => cue.payload.length > 0 && cue.endSec > cue.startSec)
    .sort((a, b) => a.startSec - b.startSec);
}

export function describeSubtitleFit(
  cues: WebVttCue[],
  filmDurationSec: number,
): string | null {
  if (!cues.length) {
    throw new KinoError("The subtitles are empty.");
  }
  const lastEnd = Math.max(...cues.map((cue) => cue.endSec));
  if (lastEnd > filmDurationSec + 5) {
    return "The subtitles run longer than the film. They may belong to another version; check a few scenes.";
  }
  if (lastEnd < filmDurationSec * 0.6) {
    return "The subtitles end long before the film does. They may be incomplete; check a few scenes.";
  }
  return null;
}
