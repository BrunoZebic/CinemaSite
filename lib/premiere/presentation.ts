import type { PremierePhase } from "@/lib/premiere/types";

export const ROOM_PHASE_TRANSITION_DURATION_MS = 750;

export type PhaseVisualState = "steady" | "transitioning";
export type PhaseTransitionKind =
  | "none"
  | "to-live"
  | "to-silence"
  | "to-discussion"
  | "to-closed";

export type PlayerTransitionChoreography = {
  /** Total time until the player settles into the new phase. */
  durationMs: number;
  /** Time for the motor to take up slack before the curtain moves. */
  curtainDelayMs: number;
  /** Time the curtain is in motion, from brake release to end stop. */
  curtainTravelMs: number;
};

/**
 * Single source of truth for how long the cinema machinery takes. The player
 * hands these to CSS, and scripts/sound/buildCinemaFoley.ts places the recorded
 * sounds on the same marks. After changing a value, rebuild the sounds.
 *
 * Presentation only: nothing here may influence phase or playback timing.
 */
export const PLAYER_TRANSITION_CHOREOGRAPHY: Record<
  PhaseTransitionKind,
  PlayerTransitionChoreography
> = {
  none: { durationMs: 1400, curtainDelayMs: 0, curtainTravelMs: 2400 },
  "to-live": { durationMs: 5200, curtainDelayMs: 500, curtainTravelMs: 4200 },
  "to-silence": { durationMs: 5600, curtainDelayMs: 700, curtainTravelMs: 3900 },
  "to-discussion": {
    durationMs: 6000,
    curtainDelayMs: 700,
    curtainTravelMs: 3400,
  },
  "to-closed": { durationMs: 4600, curtainDelayMs: 300, curtainTravelMs: 2000 },
};

export const PLAYER_PHASE_TRANSITION_DURATIONS_MS: Record<
  PhaseTransitionKind,
  number
> = {
  none: PLAYER_TRANSITION_CHOREOGRAPHY.none.durationMs,
  "to-live": PLAYER_TRANSITION_CHOREOGRAPHY["to-live"].durationMs,
  "to-silence": PLAYER_TRANSITION_CHOREOGRAPHY["to-silence"].durationMs,
  "to-discussion": PLAYER_TRANSITION_CHOREOGRAPHY["to-discussion"].durationMs,
  "to-closed": PLAYER_TRANSITION_CHOREOGRAPHY["to-closed"].durationMs,
};

/** The projector is started this long before the film, while still WAITING. */
export const PROJECTOR_PREROLL_MS = 4200;

export type PlayerTransitionStyle = Record<`--${string}`, string>;

export function playerTransitionStyleForKind(
  kind: PhaseTransitionKind,
): PlayerTransitionStyle {
  const { durationMs, curtainDelayMs, curtainTravelMs } =
    PLAYER_TRANSITION_CHOREOGRAPHY[kind];
  return {
    "--ritual-player-transition-duration": `${durationMs}ms`,
    "--curtain-delay": `${curtainDelayMs}ms`,
    "--curtain-travel": `${curtainTravelMs}ms`,
  };
}

export type ScreenVisualState =
  | "waiting-static"
  | "live-motion"
  | "silence-black"
  | "discussion-poster"
  | "discussion-static"
  | "closed-poster"
  | "closed-static";
export type ChatVisualState = "dimmed" | "hidden" | "bright" | "muted";

export function badgeClassNameForPhase(phase: PremierePhase): string {
  if (phase === "WAITING") {
    return "state-waiting";
  }

  if (phase === "LIVE") {
    return "state-live";
  }

  if (phase === "DISCUSSION") {
    return "state-discussion";
  }

  return "state-ended";
}

export function transitionKindForPhases(
  previousPhase: PremierePhase,
  nextPhase: PremierePhase,
): PhaseTransitionKind {
  if (previousPhase === nextPhase) {
    return "none";
  }
  if (previousPhase === "WAITING" && nextPhase === "LIVE") {
    return "to-live";
  }
  if (previousPhase === "LIVE" && nextPhase === "SILENCE") {
    return "to-silence";
  }
  if (previousPhase === "SILENCE" && nextPhase === "DISCUSSION") {
    return "to-discussion";
  }
  if (previousPhase === "DISCUSSION" && nextPhase === "CLOSED") {
    return "to-closed";
  }
  return "none";
}

export function chatVisualStateForPhase(phase: PremierePhase): ChatVisualState {
  if (phase === "SILENCE") {
    return "hidden";
  }
  if (phase === "DISCUSSION") {
    return "bright";
  }
  if (phase === "CLOSED") {
    return "muted";
  }
  return "dimmed";
}

export function screenVisualStateForPhase(
  phase: PremierePhase,
  hasPoster: boolean,
): ScreenVisualState {
  if (phase === "LIVE") {
    return "live-motion";
  }
  if (phase === "SILENCE") {
    return "silence-black";
  }
  if (phase === "DISCUSSION") {
    return hasPoster ? "discussion-poster" : "discussion-static";
  }
  if (phase === "CLOSED") {
    return hasPoster ? "closed-poster" : "closed-static";
  }
  return "waiting-static";
}

export function isPlaybackSurfacePhase(phase: PremierePhase): boolean {
  return phase === "WAITING" || phase === "LIVE" || phase === "SILENCE";
}
