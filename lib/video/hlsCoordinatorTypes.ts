import type {
  HlsRecoveryErrorClass,
  HlsRecoveryState,
  PlaybackStartState,
  StartupAbortCause,
  StartupRunEndedReason,
  StartupSuppressedReason,
  VideoSyncDebugState,
} from "@/components/Video/types";
import type {
  PremierePhase,
  RoomBootstrap,
  ScreeningConfig,
} from "@/lib/premiere/types";
import type {
  HlsAdapterLifecycleDebug,
  HlsFatalError,
  HlsReadinessStage,
} from "@/lib/video/hlsAdapterCore";
import type { HlsPlaybackEngine } from "@/lib/video/hlsEngineSelection";

export type SyncOptions = {
  forceHardSeek?: boolean;
};

export type GestureOverlayPhase = "idle" | "accepting" | "exiting";

export type OperationOwner = "none" | "startup" | "token_refresh" | "recovery";

export type PendingReinitReason = "token_refresh" | "recovery" | null;

export type StartupSource =
  | "gesture"
  | "recovery_retry"
  | "reinit_token_refresh"
  | "resume"
  | "phase_auto_bootstrap";

export type LastPlayAttempt =
  | "attempted"
  | "video_play_ok"
  | `video_play_failed:${string}`;

export type FooterDisplayState =
  | "SILENCE"
  | "DEGRADED"
  | "PRIMING_REQUIRED"
  | "AUTOPLAY_BLOCKED"
  | "WAITING_PRIMED"
  | "STARTING"
  | "SYNCING"
  | "BUFFERING"
  | "PLAYING"
  | "LOADING";

export type StartupRunCounterSnapshot = {
  runId: number;
  hlsInstanceIdAtStart: number;
  attachCountAtStart: number;
  detachCountAtStart: number;
  srcSetCountAtStart: number;
  loadCalledCountAtStart: number;
  attachCountAtPlayAttempt: number | null;
  srcSetCountAtAttach: number | null;
  loadCalledCountAtPlayAttempt: number | null;
};

export type HlsE2EProbeState = {
  playbackEngine: HlsPlaybackEngine;
  manifestParsed: boolean;
  nativeMetadataLoaded: boolean;
  readinessStage: string;
  readyState: number;
  buffering: boolean;
  recoveryState: HlsRecoveryState;
  playbackStartState: PlaybackStartState;
  autoplayBlocked: boolean;
  playIntentActive: boolean;
  operationOwner: OperationOwner;
  reinitLocked: boolean;
  pendingReinitReason: PendingReinitReason;
  requiresPriming: boolean;
  isPrimed: boolean;
  primedForMountId: number | null;
  startupAttemptId: number;
  gestureTapCount: number;
  lastGestureAtMs: number | null;
  lastPlayAttempt: LastPlayAttempt | null;
  startupCalledFromGesture: boolean;
  hlsInstanceId: number;
  attachCount: number;
  detachCount: number;
  srcSetCount: number;
  loadCalledCount: number;
  videoElementMountId: number;
  videoRefAssignedAtMs: number | null;
  pauseCount: number;
  lastPauseReason: string | null;
  overlayTapHandledCount: number;
  startupRunStartedCount: number;
  startupRunAbortedCount: number;
  startupWindowRunId: number | null;
  startupWindowStartAtMs: number | null;
  startupWindowEndAtMs: number | null;
  runEndedReason: StartupRunEndedReason | null;
  lastAbortCause: StartupAbortCause | null;
  startupSuppressedReason: StartupSuppressedReason | null;
  playAttemptRunId: number | null;
  playAttemptStartAtMs: number | null;
  doubleStartSuspected: boolean;
  suppressedThenTappedSuspected: boolean;
  hasSubtitleTrack: boolean;
};

declare global {
  interface Window {
    __HLS_E2E_PROBE__?: HlsE2EProbeState;
  }
}

export interface HlsPlaybackAdapterLike {
  setFatalListener(listener: ((error: HlsFatalError) => void) | null): void;
  setSubtitleTrackListener(cb: (() => void) | null): void;
  hasSubtitleTrack(): boolean;
  setSubtitleEnabled(enabled: boolean): void;
  getReadinessStage(): HlsReadinessStage;
  isNativeHls(): boolean;
  isManifestParsed(): boolean;
  getPlaybackEngine(): HlsPlaybackEngine;
  isNativeMetadataLoaded(): boolean;
  isBuffering(): boolean;
  getReadyState(): number;
  getLifecycleDebug(): HlsAdapterLifecycleDebug;
  initialize(video: HTMLVideoElement, manifestUrl: string): Promise<void>;
  waitUntilReady(timeoutMs: number): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(seconds: number): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  getCurrentTime(): Promise<number>;
  destroy(): Promise<void>;
}

export type HlsCoordinatorInputs = {
  room: string;
  screening: ScreeningConfig | null;
  phase: PremierePhase;
  hasAccess: boolean;
  serverOffsetMs: number;
  channelStatus: string;
  finalManifestUrl: string | null;
  tokenExpiresAtUnixMs: number | null;
  requiresPriming: boolean;
  playbackConfigError: string | null;
  onBootstrapRefresh?: () => Promise<RoomBootstrap | null>;
  onDebugStateChange?: (state: VideoSyncDebugState) => void;
};

export type HlsCoordinatorUiSnapshot = {
  isPlayerReady: boolean;
  isPrimed: boolean;
  subtitlesEnabled: boolean;
  hasSubtitleTrack: boolean;
  statusText: string;
  isMuted: boolean;
  volume: number;
  isPlaying: boolean;
  readyState: number;
  buffering: boolean;
  playerTime: number;
  playerDuration: number;
  recoveryState: HlsRecoveryState;
  playbackStartState: PlaybackStartState;
  autoplayBlocked: boolean;
  lastErrorClass: HlsRecoveryErrorClass | null;
};

export const INITIAL_HLS_COORDINATOR_UI_SNAPSHOT: Readonly<HlsCoordinatorUiSnapshot> =
  Object.freeze({
    isPlayerReady: false,
    isPrimed: false,
    subtitlesEnabled: true,
    hasSubtitleTrack: false,
    statusText: "Loading stream...",
    isMuted: false,
    volume: 1,
    isPlaying: false,
    readyState: 0,
    buffering: false,
    playerTime: 0,
    playerDuration: 0,
    recoveryState: "IDLE",
    playbackStartState: "IDLE",
    autoplayBlocked: false,
    lastErrorClass: null,
  });

export type HlsCoordinatorTimerHandle = ReturnType<typeof setTimeout>;
export type HlsCoordinatorIntervalHandle = ReturnType<typeof setInterval>;

export type HlsCoordinatorOptions = {
  createAdapter?: () => HlsPlaybackAdapterLike;
  exposeE2EProbe?: boolean;
  now?: () => number;
  setTimeout?: (cb: () => void, ms: number) => HlsCoordinatorTimerHandle;
  clearTimeout?: (handle: HlsCoordinatorTimerHandle) => void;
  setInterval?: (cb: () => void, ms: number) => HlsCoordinatorIntervalHandle;
  clearInterval?: (handle: HlsCoordinatorIntervalHandle) => void;
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
};
