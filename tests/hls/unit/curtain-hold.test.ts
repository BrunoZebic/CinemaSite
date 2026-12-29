import assert from "node:assert/strict";
import test from "node:test";
import { createPictureWatch, startsCurtainHold } from "../../../lib/premiere/curtain";
import type { PremierePhase } from "../../../lib/premiere/types";

const FRAME = 1 / 24;

test("only WAITING to LIVE holds the curtain", () => {
  const phases: PremierePhase[] = [
    "WAITING",
    "LIVE",
    "SILENCE",
    "DISCUSSION",
    "CLOSED",
  ];
  const held = phases.flatMap((from) =>
    phases.filter((to) => startsCurtainHold(from, to)).map((to) => `${from}>${to}`),
  );
  assert.deepEqual(held, ["WAITING>LIVE"]);
});

test("running film counts as a moving picture after a fifth of a second", () => {
  const { onFrame } = createPictureWatch();
  let frames = 0;
  while (!onFrame(3 + frames * FRAME, true)) {
    frames += 1;
    assert.ok(frames < 24);
  }
  assert.equal(frames, 5);
});

test("a still frame, a paused film and seeks do not", () => {
  const { onFrame } = createPictureWatch();
  for (let i = 0; i < 48; i += 1) {
    assert.equal(onFrame(0, true), false, "still first frame");
  }
  for (let i = 0; i < 48; i += 1) {
    assert.equal(onFrame(i * FRAME, false), false, "paused");
  }
  for (const target of [1, 90, 40, 95]) {
    assert.equal(onFrame(target, true), false, `seek to ${target}`);
  }
});

test("a seek during start-up only restarts the measurement", () => {
  const { onFrame } = createPictureWatch();
  onFrame(0, true);
  onFrame(0.1, true);
  assert.equal(onFrame(6, true), false);
  assert.equal(onFrame(6.1, true), false);
  assert.equal(onFrame(6.21, true), true);
});

test("without frame reports, a second of advancing clock is enough", () => {
  const { onClock } = createPictureWatch();
  const answers = [0, 0.25, 0.5, 0.75, 1].map((time) => onClock(time, true));
  assert.deepEqual(answers, [false, false, false, false, true]);
});
