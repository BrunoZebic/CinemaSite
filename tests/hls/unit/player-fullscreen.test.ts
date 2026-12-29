import assert from "node:assert/strict";
import test from "node:test";
import type { PremierePhase } from "../../../lib/premiere/types";
import {
  canOfferFullscreen,
  detectPlayerFullscreenMode,
  isCurtainFullyOpen,
} from "../../../lib/video/playerFullscreen";

const fn = () => {};
const PHASES: PremierePhase[] = [
  "WAITING",
  "LIVE",
  "SILENCE",
  "DISCUSSION",
  "CLOSED",
];

test("a browser that can show any element full screen takes the whole player", () => {
  assert.equal(
    detectPlayerFullscreenMode({
      document: { fullscreenEnabled: true },
      element: { requestFullscreen: fn },
      video: {},
    }),
    "stage",
  );
  // iPad Safari has both; the whole player wins over the bare video.
  assert.equal(
    detectPlayerFullscreenMode({
      document: { webkitFullscreenEnabled: true },
      element: { webkitRequestFullscreen: fn },
      video: { webkitEnterFullscreen: fn },
    }),
    "stage",
  );
});

test("iPhone can only take the bare video", () => {
  assert.equal(
    detectPlayerFullscreenMode({
      document: {},
      element: {},
      video: { webkitEnterFullscreen: fn },
    }),
    "video-only",
  );
});

test("a browser that forbids full screen has none, even if the method exists", () => {
  assert.equal(
    detectPlayerFullscreenMode({
      document: { fullscreenEnabled: false },
      element: { requestFullscreen: fn },
      video: {},
    }),
    "none",
  );
});

test("the curtain is open only once it has come to rest during the film", () => {
  const open = PHASES.flatMap((stagePhase) =>
    [true, false]
      .filter((isStageMoving) => isCurtainFullyOpen({ stagePhase, isStageMoving }))
      .map((isStageMoving) => `${stagePhase}:${isStageMoving}`),
  );
  assert.deepEqual(open, ["LIVE:false"]);
});

test("the button exists only where it does what it says", () => {
  const offered = (["stage", "video-only", "none"] as const).flatMap((mode) =>
    [false, true].flatMap((isCurtainOpen) =>
      [false, true]
        .filter((hasVideoMetadata) =>
          canOfferFullscreen({ mode, isCurtainOpen, hasVideoMetadata }),
        )
        .map(
          (hasVideoMetadata) =>
            `${mode} ${isCurtainOpen ? "open" : "closed"} ${
              hasVideoMetadata ? "loaded" : "empty"
            }`,
        ),
    ),
  );
  assert.deepEqual(offered, [
    "stage closed empty",
    "stage closed loaded",
    "stage open empty",
    "stage open loaded",
    "video-only open loaded",
  ]);
});
