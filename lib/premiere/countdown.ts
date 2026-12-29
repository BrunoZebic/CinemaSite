/** The last seconds before the film, counted down by the film leader. */
export const FILM_LEADER_SECONDS = 10;

const MINUTE_SEC = 60;
const HOUR_SEC = 60 * MINUTE_SEC;
const DAY_SEC = 24 * HOUR_SEC;

export type CountdownUnit = "days" | "hours" | "minutes" | "seconds";

function split(seconds: number): Record<CountdownUnit, number> {
  const total = Math.max(0, Math.floor(seconds));
  return {
    days: Math.floor(total / DAY_SEC),
    hours: Math.floor((total % DAY_SEC) / HOUR_SEC),
    minutes: Math.floor((total % HOUR_SEC) / MINUTE_SEC),
    seconds: total % MINUTE_SEC,
  };
}

/** Whole seconds left, rounded up: it reaches 0 exactly at the target. */
export function secondsUntil(targetUnixMs: number, nowUnixMs: number): number {
  const remainingMs = targetUnixMs - nowUnixMs;
  return Number.isFinite(remainingMs)
    ? Math.max(0, Math.ceil(remainingMs / 1000))
    : 0;
}

/** Digits for the sign. Leading zero units are left out, minutes always stay. */
export function countdownDigits(
  seconds: number,
): Array<{ unit: CountdownUnit; digits: string }> {
  const parts = split(seconds);
  const units: CountdownUnit[] =
    parts.days > 0
      ? ["days", "hours", "minutes", "seconds"]
      : parts.hours > 0
        ? ["hours", "minutes", "seconds"]
        : ["minutes", "seconds"];
  return units.map((unit) => ({
    unit,
    digits: String(parts[unit]).padStart(2, "0"),
  }));
}

/** The time left in words, no finer than a listener needs. */
export function spokenCountdown(seconds: number): string {
  const { days, hours, minutes, seconds: rest } = split(seconds);
  const say = (value: number, unit: string) =>
    value > 0 ? `${value} ${unit}${value === 1 ? "" : "s"}` : "";
  const words =
    days > 0
      ? [say(days, "day"), say(hours, "hour")]
      : hours > 0 || minutes > 0
        ? [say(hours, "hour"), say(minutes, "minute")]
        : [say(rest, "second")];
  return words.filter(Boolean).join(" ") || "a moment";
}

/** Said aloud by screen readers. It changes twice, not every second. */
export function countdownAnnouncement(seconds: number): string {
  if (seconds <= 0 || seconds > MINUTE_SEC) {
    return "";
  }
  return seconds <= FILM_LEADER_SECONDS
    ? "The film starts in ten seconds."
    : "The film starts in one minute.";
}
