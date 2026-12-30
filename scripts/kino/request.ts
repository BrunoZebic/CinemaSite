import path from "node:path";
import { readdirSync, statSync } from "node:fs";
import { KinoError } from "./errors";

const FILM_EXTENSIONS = new Set([
  ".mkv",
  ".mp4",
  ".m4v",
  ".avi",
  ".mov",
  ".webm",
  ".ts",
  ".m2ts",
  ".mpg",
  ".mpeg",
  ".wmv",
]);

function plain(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase();
}

/** Accepts a path, or part of the name of a film in the movies folder. */
export function findFilm(query: string, moviesDir: string): string {
  const asPath = path.resolve(query);
  if (statSync(asPath, { throwIfNoEntry: false })?.isFile()) {
    return asPath;
  }
  if (query.includes("/")) {
    throw new KinoError(`There is no file ${asPath}.`);
  }

  const films = statSync(moviesDir, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(moviesDir).filter((name) =>
        FILM_EXTENSIONS.has(path.extname(name).toLowerCase()),
      )
    : [];
  const matches = films.filter((name) => plain(name).includes(plain(query)));
  if (matches.length === 1) {
    return path.join(moviesDir, matches[0]);
  }
  throw new KinoError(
    matches.length
      ? `"${query}" fits several films: ${matches.join(", ")}. Give more of the name.`
      : `No film in ${moviesDir} fits "${query}".`,
  );
}

export function titleFromFile(filmPath: string): string {
  return path.basename(filmPath, path.extname(filmPath)).trim();
}

export function slugify(title: string): string {
  const slug = plain(title)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "film";
}

export function parseRoom(input: string): string {
  const room = input.trim().toLowerCase();
  if (!/^[a-z0-9_-]+$/.test(room)) {
    throw new KinoError("A room name may only have letters, digits, - and _.");
  }
  return room;
}

/**
 * Accepts "2027-01-02 20:30", "today 20:30", "tomorrow 20:30" and "20:30" (the
 * next time it is 20:30) in this computer's time zone, or an ISO time with an
 * explicit offset.
 */
export function parseShowtime(input: string, now: Date = new Date()): Date {
  const text = input.trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}t.*(z|[+-]\d{2}:\d{2})$/.test(text)) {
    const exact = new Date(text.toUpperCase());
    if (!Number.isNaN(exact.getTime())) {
      return exact;
    }
  }

  const match = text.match(
    /^(?:(\d{4})-(\d{2})-(\d{2})[ t]+|(today|tomorrow) +)?(\d{1,2}):(\d{2})$/,
  );
  if (!match) {
    throw new KinoError(
      `I can't read the showtime "${input}". Write it like "2027-01-02 20:30" or "tomorrow 20:30".`,
    );
  }

  const hour = Number(match[5]);
  const minute = Number(match[6]);
  const year = match[1] ? Number(match[1]) : now.getFullYear();
  const month = match[1] ? Number(match[2]) - 1 : now.getMonth();
  let day = match[1] ? Number(match[3]) : now.getDate();
  if (match[4] === "tomorrow") {
    day += 1;
  }
  let result = new Date(year, month, day, hour, minute);
  if (!match[1] && !match[4] && result <= now) {
    day += 1;
    result = new Date(year, month, day, hour, minute);
  }

  // Rejects 31 February, 25:00 and the hour that daylight saving skips.
  const expected = new Date(Date.UTC(year, month, day));
  const isRealDate =
    !match[1] ||
    (expected.getUTCMonth() === month && expected.getUTCDate() === day);
  if (
    !isRealDate ||
    result.getHours() !== hour ||
    result.getMinutes() !== minute
  ) {
    throw new KinoError(`The showtime "${input}" does not exist.`);
  }
  return result;
}

export function formatShowtime(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

export function formatDuration(seconds: number): string {
  if (seconds < 90) {
    return `${Math.round(seconds)} s`;
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

export function formatBytes(bytes: number): string {
  return bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : `${(bytes / 1e6).toFixed(1)} MB`;
}
