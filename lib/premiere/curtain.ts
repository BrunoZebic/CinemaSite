import type { PremierePhase } from "@/lib/premiere/types";

/**
 * Longest time the curtain waits for a picture after the room turned LIVE.
 * Past it the curtain opens regardless, so nobody is left behind it.
 */
export const CURTAIN_HOLD_MAX_MS = 10_000;

/** Film that must have been shown before the picture counts as moving. */
const MOVING_PICTURE_SEC = 0.2;
/** The same for browsers that only report the clock, which can run ahead. */
const MOVING_CLOCK_SEC = 1;
/** A larger step is a seek (first alignment, resync), not playback. */
const LONGEST_STEP_SEC = 1.5;

/** Only a viewer who was in the room before the film sees the curtain wait. */
export function startsCurtainHold(
  previousPhase: PremierePhase,
  nextPhase: PremierePhase,
): boolean {
  return previousPhase === "WAITING" && nextPhase === "LIVE";
}

/** Tells steady playback from a still first frame, a seek, or a stall. */
function createProgressWatch(requiredSec: number) {
  let startSec: number | null = null;
  let lastSec = 0;
  return (timeSec: number, isPlaying: boolean): boolean => {
    if (!isPlaying) {
      startSec = null;
      return false;
    }
    const stepSec = timeSec - lastSec;
    lastSec = timeSec;
    if (startSec === null || stepSec < 0 || stepSec > LONGEST_STEP_SEC) {
      startSec = timeSec;
      return false;
    }
    return timeSec - startSec >= requiredSec;
  };
}

/** Feed it shown frames and clock updates; true once the picture is moving. */
export function createPictureWatch() {
  return {
    onFrame: createProgressWatch(MOVING_PICTURE_SEC),
    onClock: createProgressWatch(MOVING_CLOCK_SEC),
  };
}
