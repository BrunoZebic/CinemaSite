import assert from "node:assert/strict";
import test from "node:test";
import {
  FILM_LEADER_SECONDS,
  countdownAnnouncement,
  countdownDigits,
  secondsUntil,
  spokenCountdown,
} from "../../../lib/premiere/countdown";
import { PROJECTOR_PREROLL_MS } from "../../../lib/premiere/presentation";

const HOUR = 3600;
const DAY = 24 * HOUR;
const sign = (seconds: number) =>
  countdownDigits(seconds)
    .map(({ unit, digits }) => `${digits}${unit[0]}`)
    .join(" ");

test("the countdown reaches zero exactly at the start and stays there", () => {
  assert.equal(secondsUntil(10_000, 0), 10);
  assert.equal(secondsUntil(10_000, 1), 10);
  assert.equal(secondsUntil(10_000, 9_999), 1);
  assert.equal(secondsUntil(10_000, 10_000), 0);
  assert.equal(secondsUntil(10_000, 99_000), 0);
  assert.equal(secondsUntil(Number.NaN, 0), 0);
});

test("the sign shows every unit that is needed, and always minutes", () => {
  assert.equal(sign(45), "00m 45s");
  assert.equal(sign(HOUR - 1), "59m 59s");
  assert.equal(sign(HOUR), "01h 00m 00s");
  assert.equal(sign(DAY), "01d 00h 00m 00s");
  assert.equal(sign(120 * DAY + 2 * HOUR + 3 * 60 + 4), "120d 02h 03m 04s");
});

test("the spoken time is as fine as the wait is short", () => {
  assert.equal(spokenCountdown(3 * DAY + 4 * HOUR + 59), "3 days 4 hours");
  assert.equal(spokenCountdown(2 * DAY), "2 days");
  assert.equal(spokenCountdown(HOUR + 61), "1 hour 1 minute");
  assert.equal(spokenCountdown(125), "2 minutes");
  assert.equal(spokenCountdown(1), "1 second");
  assert.equal(spokenCountdown(0), "a moment");
});

test("screen readers hear two announcements in the whole wait", () => {
  const heard: string[] = [];
  for (let seconds = 2 * DAY; seconds >= 0; seconds -= 1) {
    const text = countdownAnnouncement(seconds);
    if (text && text !== heard.at(-1)) {
      heard.push(text);
    }
  }
  assert.deepEqual(heard, [
    "The film starts in one minute.",
    "The film starts in ten seconds.",
  ]);
});

test("the leader is already running when the projector lamp strikes", () => {
  assert.ok(FILM_LEADER_SECONDS * 1000 > PROJECTOR_PREROLL_MS);
});
