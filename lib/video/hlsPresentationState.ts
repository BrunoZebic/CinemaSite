import type {
  HlsRecoveryErrorClass,
  HlsRecoveryState,
  PlaybackStartState,
} from "@/components/Video/types";
import type { PremierePhase } from "@/lib/premiere/types";
import type { HlsFatalError } from "@/lib/video/hlsAdapterCore";
import type {
  FooterDisplayState,
  LastPlayAttempt,
  OperationOwner,
  StartupSource,
} from "@/lib/video/hlsCoordinatorTypes";

export const STARTUP_SOURCE_PRIORITY: Record<StartupSource, number> = {
  phase_auto_bootstrap: 1,
  resume: 2,
  reinit_token_refresh: 3,
  recovery_retry: 4,
  gesture: 5,
};

export function classifyFatalError(error: HlsFatalError): HlsRecoveryErrorClass {
  if (error.isForbidden || error.statusCode === 401 || error.statusCode === 403) {
    return "AUTH_SUSPECTED";
  }
  return "NETWORK_OR_PARSE";
}

export function isAuthSuspectedError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : error ? String(error) : "";
  return /401|403|forbidden|token|unauthori[sz]ed/i.test(message);
}

export function isAutoplayBlockedError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  if (error.name === "NotAllowedError") {
    return true;
  }

  if (error.name === "AbortError") {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes("user didn't interact") ||
    message.includes("user did not interact") ||
    message.includes("interaction") ||
    message.includes("notallowederror")
  );
}

export function isIosSafariBrowser(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }

  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
  return isIOS && isSafari;
}

export function phasePresentationMessage(
  phase: PremierePhase,
  playbackConfigError: string | null,
): string {
  if (playbackConfigError) {
    return playbackConfigError;
  }
  if (phase === "DISCUSSION") {
    return "Discussion is open.";
  }
  if (phase === "CLOSED") {
    return "Screening concluded.";
  }
  if (phase === "SILENCE") {
    return "Silence interval in progress.";
  }
  if (phase === "WAITING") {
    return "Premiere is waiting to begin.";
  }
  return "Screen is preparing.";
}

export function statusTextForPlaybackStartState(
  state: PlaybackStartState,
): string {
  if (state === "PRIMING_REQUIRED") {
    return "Tap to enable playback.";
  }
  if (state === "STARTING") {
    return "Starting...";
  }
  if (state === "CANONICAL_SEEKED") {
    return "Syncing...";
  }
  if (state === "BUFFERING") {
    return "Buffering stream...";
  }
  if (state === "BLOCKED_AUTOPLAY") {
    return "Tap to play.";
  }
  if (state === "DEGRADED") {
    return "Playback issue - Retry";
  }
  if (state === "PLAYING") {
    return "Live playback synchronized.";
  }
  return "Loading stream...";
}

export function resolveOwnedStatusText(
  state: PlaybackStartState,
  owner: OperationOwner,
  currentPhase: PremierePhase,
): string {
  if (
    state === "PRIMING_REQUIRED" ||
    state === "BLOCKED_AUTOPLAY" ||
    state === "DEGRADED"
  ) {
    return statusTextForPlaybackStartState(state);
  }

  if (currentPhase === "SILENCE") {
    return "Silence interval in progress.";
  }

  if (owner === "token_refresh") {
    return "Refreshing stream token...";
  }
  if (owner === "recovery") {
    return "Reconnecting stream...";
  }
  if (owner === "startup") {
    return statusTextForPlaybackStartState("STARTING");
  }
  return statusTextForPlaybackStartState(state);
}

export function deriveFooterDisplayState(params: {
  phase: PremierePhase;
  recoveryState: HlsRecoveryState;
  playbackStartState: PlaybackStartState;
  isPrimed: boolean;
}): FooterDisplayState {
  const { phase, recoveryState, playbackStartState, isPrimed } = params;
  if (phase === "SILENCE") {
    return "SILENCE";
  }
  if (recoveryState === "DEGRADED") {
    return "DEGRADED";
  }
  if (playbackStartState === "PRIMING_REQUIRED") {
    return "PRIMING_REQUIRED";
  }
  if (playbackStartState === "BLOCKED_AUTOPLAY") {
    return "AUTOPLAY_BLOCKED";
  }
  if (phase === "WAITING" && isPrimed && playbackStartState === "IDLE") {
    return "WAITING_PRIMED";
  }
  if (playbackStartState === "STARTING") {
    return "STARTING";
  }
  if (playbackStartState === "CANONICAL_SEEKED") {
    return "SYNCING";
  }
  if (playbackStartState === "BUFFERING") {
    return "BUFFERING";
  }
  if (playbackStartState === "PLAYING") {
    return "PLAYING";
  }
  return "LOADING";
}

export function footerDisplayStateToText(state: FooterDisplayState): string {
  if (state === "SILENCE") {
    return "Silence interval in progress.";
  }
  if (state === "DEGRADED") {
    return "Playback issue - Retry";
  }
  if (state === "PRIMING_REQUIRED") {
    return "Tap to enable playback.";
  }
  if (state === "AUTOPLAY_BLOCKED") {
    return "Tap to play.";
  }
  if (state === "WAITING_PRIMED") {
    return "Playback primed. Waiting for start.";
  }
  if (state === "STARTING") {
    return "Starting...";
  }
  if (state === "SYNCING") {
    return "Syncing...";
  }
  if (state === "BUFFERING") {
    return "Buffering stream...";
  }
  if (state === "PLAYING") {
    return "Live playback synchronized.";
  }
  return "Loading stream...";
}

export function getPlayAttemptRank(value: LastPlayAttempt | null): number {
  if (value === null) {
    return 0;
  }
  if (value === "attempted") {
    return 1;
  }
  return 2;
}

export function toFailedPlayAttempt(error: unknown): LastPlayAttempt {
  const errorName =
    error instanceof Error && error.name.trim().length > 0
      ? error.name.trim()
      : "UnknownError";
  return `video_play_failed:${errorName}`;
}
