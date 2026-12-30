import type {
  HlsRecoveryErrorClass,
  HlsRecoveryState,
  PlaybackStartState,
  StartupAbortCause,
  StartupRunEndedReason,
  StartupSuppressedReason,
  VideoSyncDebugState,
} from "@/components/Video/types";
import { clampPlaybackTargetSec } from "@/lib/premiere/phase";
import { isPlaybackSurfacePhase } from "@/lib/premiere/presentation";
import type {
  PremierePhase,
  RoomBootstrap,
  ScreeningConfig,
} from "@/lib/premiere/types";
import {
  HlsPlaybackAdapter,
  isStallHarmless,
  type HlsAdapterLifecycleDebug,
  type HlsFatalError,
} from "@/lib/video/hlsAdapterCore";
import {
  INITIAL_HLS_COORDINATOR_UI_SNAPSHOT,
  type HlsCoordinatorInputs,
  type HlsCoordinatorIntervalHandle,
  type HlsCoordinatorOptions,
  type HlsCoordinatorTimerHandle,
  type HlsCoordinatorUiSnapshot,
  type HlsE2EProbeState,
  type HlsPlaybackAdapterLike,
  type LastPlayAttempt,
  type OperationOwner,
  type PendingReinitReason,
  type StartupRunCounterSnapshot,
  type StartupSource,
  type SyncOptions,
} from "@/lib/video/hlsCoordinatorTypes";
import {
  STARTUP_SOURCE_PRIORITY,
  classifyFatalError,
  getPlayAttemptRank,
  isAuthSuspectedError,
  isAutoplayBlockedError,
  isIosSafariBrowser,
  resolveOwnedStatusText,
  toFailedPlayAttempt,
} from "@/lib/video/hlsPresentationState";

const LOOP_INTERVAL_MS = 1500;
const READY_TIMEOUT_MS = 8000;
const RECOVERY_READY_TIMEOUT_MS = 10000;
const HARD_SEEK_THRESHOLD_SEC = 2;
const INITIAL_ALIGNMENT_THRESHOLD_SEC = 0.5;
const SOFT_CORRECTION_THRESHOLD_SEC = 0.5;
const MAX_REALIGNMENTS_AFTER_BUFFERING = 2;
const SOFT_CORRECTION_MAX_MS = 5000;
const NO_PROGRESS_WATCHDOG_MS = 12_000;
const PREEMPTIVE_REFRESH_THRESHOLD_MS = 180_000;
const TOKEN_REFRESH_COOLDOWN_MS = 60_000;
// Treat auth failures within this window as a reason to refresh before startup.
const AUTH_RECENT_WINDOW_MS = 180_000;
const STARTUP_ON_DEMAND_REFRESH_THRESHOLD_MS = 30_000;
const PENDING_REFRESH_MAX_AGE_MS = 60_000;
const AUTH_RECOVERY_WINDOW_MS = 30_000;
const AUTH_RECOVERY_MAX_ATTEMPTS = 2;
const SEEK_SETTLE_TIMEOUT_MS = 1500;
const SEEK_SETTLE_TIMEOUT_LOW_READY_MS = 3000;
const SEEK_SETTLE_EPSILON_SEC = 0.35;
const SEEK_SETTLE_POLL_INTERVAL_MS = 60;
const SHORT_PROGRESS_CHECK_MS = 2500;
const SHORT_PROGRESS_DELTA_MIN_SEC = 0.1;
const LIVE_PAUSE_RESUME_COOLDOWN_MS = 2000;
const WATCHDOG_INTERVAL_MS = 1000;
const PREEMPTIVE_REFRESH_POLL_INTERVAL_MS = 15_000;

function defaultShouldExposeHlsE2EProbe(): boolean {
  return (
    process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_E2E === "1"
  );
}

type VideoEventHandlers = {
  onTimeUpdate: () => void;
  onPlay: () => void;
  onPause: () => void;
  onVolumeChange: () => void;
  onReadyStateEvent: () => void;
  onWaiting: () => void;
  onStalled: () => void;
  onRecovered: () => void;
  onError: () => void;
};

export class HlsPlaybackCoordinator {
  private readonly createAdapter: () => HlsPlaybackAdapterLike;
  private readonly exposeE2EProbe: boolean;
  private readonly nowFn: () => number;
  private readonly setTimeoutFn: (
    cb: () => void,
    ms: number,
  ) => HlsCoordinatorTimerHandle;
  private readonly clearTimeoutFn: (handle: HlsCoordinatorTimerHandle) => void;
  private readonly setIntervalFn: (
    cb: () => void,
    ms: number,
  ) => HlsCoordinatorIntervalHandle;
  private readonly clearIntervalFn: (
    handle: HlsCoordinatorIntervalHandle,
  ) => void;
  private readonly requestAnimationFrameFn?: (cb: () => void) => number;
  private readonly cancelAnimationFrameFn?: (handle: number) => void;

  private readonly listeners = new Set<() => void>();
  private readonly transientTimers = new Set<HlsCoordinatorTimerHandle>();
  private readonly pendingRafHandles = new Set<number>();

  private destroyed = false;
  private hasReceivedInputs = false;
  private initGeneration = 0;
  private hasActiveAdapterInit = false;
  private activeInitKey: string | null = null;
  private pendingVideoElement: HTMLVideoElement | null = null;

  // External inputs
  private room = "";
  private screening: ScreeningConfig | null = null;
  private phase: PremierePhase = "WAITING";
  private hasAccess = false;
  private serverOffsetMs = 0;
  private channelStatus = "";
  private finalManifestUrl: string | null = null;
  private tokenExpiresAtUnixMs: number | null = null;
  private requiresPriming = false;
  private playbackConfigError: string | null = null;
  private onBootstrapRefresh?: () => Promise<RoomBootstrap | null>;
  private onDebugStateChange?: (state: VideoSyncDebugState) => void;

  // Adapter & DOM element state
  private adapter: HlsPlaybackAdapterLike | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private videoEventHandlers: VideoEventHandlers | null = null;
  private nextVideoElementMountId = 0;
  private videoElementMountId = 0;
  private videoRefAssignedAtMs: number | null = null;
  private primedForMountId: number | null = null;

  // Timers
  private driftLoopTimer: HlsCoordinatorIntervalHandle | null = null;
  private watchdogTimer: HlsCoordinatorIntervalHandle | null = null;
  private preemptiveRefreshTimer: HlsCoordinatorIntervalHandle | null = null;
  private shortProgressCheckTimer: HlsCoordinatorTimerHandle | null = null;
  private livePauseResumeTimer: HlsCoordinatorTimerHandle | null = null;
  private phaseTransitionTimer: HlsCoordinatorTimerHandle | null = null;

  // Internal lifecycle & sync state
  private isDriftLoopActive = false;
  private softCorrectionStartedAt: number | null = null;
  private supportsRateCorrection = true;
  private lastResyncAt: number | null = null;
  private recoveryInFlight = false;
  private liveAlignmentDone = false;
  private realignmentsAfterBuffering = 0;
  private playPrimed = false;
  private buffering = false;
  private lastDebugSignature = "";
  private recoveryState: HlsRecoveryState = "IDLE";
  private playbackStartState: PlaybackStartState = "IDLE";
  private autoplayBlocked = false;
  private lastErrorClass: HlsRecoveryErrorClass | null = null;
  private playIntent = false;

  // Startup attempt & E2E probe state
  private startupAttemptId = 0;
  private activeStartupAttempt = 0;
  private activeStartupSource: StartupSource | null = null;
  private activeStartupRoom: string | null = null;
  private runCounterSnapshot: StartupRunCounterSnapshot | null = null;
  private startupRunStartedCount = 0;
  private startupRunAbortedCount = 0;
  private startupWindowRunId: number | null = null;
  private startupWindowStartAtMs: number | null = null;
  private startupWindowEndAtMs: number | null = null;
  private runEndedReason: StartupRunEndedReason | null = null;
  private lastAbortCause: StartupAbortCause | null = null;
  private startupSuppressedReason: StartupSuppressedReason | null = null;
  private startupSuppressedAtMs: number | null = null;
  private playAttemptRunId: number | null = null;
  private playAttemptStartAtMs: number | null = null;
  private playingObservedInRun: number | null = null;
  private doubleStartSuspected = false;
  private startupPlayingSince: number | null = null;

  // Gesture / pause / recovery / reinit serialization state
  private gestureTapInFlight = false;
  private gestureTapCount = 0;
  private lastGestureAtMs: number | null = null;
  private lastPlayAttempt: LastPlayAttempt | null = null;
  private startupCalledFromGesture = false;
  private overlayTapHandledCount = 0;
  private lastOverlayTapHandledAtMs: number | null = null;
  private pauseCount = 0;
  private lastPauseReason: string | null = null;
  private lastPauseAtMs: number | null = null;
  private suppressedThenTappedSuspected = false;
  private livePauseCooldownUntil = 0;
  private authRecoveryAttempts: number[] = [];
  private networkRecoveryStep: 0 | 1 | 2 = 0;
  private lastProgressAt: number;
  private lastKnownCurrentTime = 0;
  private lastTokenRefreshAt = 0;
  private lastAuthErrorAtMs = 0;
  private reinitLock = false;
  private pendingReinitRequested = false;
  private pendingReinitReason: PendingReinitReason = null;
  private pendingReinitRequestedAt: number | null = null;
  private operationOwner: OperationOwner = "none";
  private skipEffectInitUrl: string | null = null;

  // UI-facing state mirrored into referentially cached snapshot
  private isPlayerReady = false;
  private isPrimed = false;
  private subtitlesEnabled = true;
  private hasSubtitleTrack = false;
  private statusText = "Loading stream...";
  private isMuted = false;
  private volume = 1;
  /** What the viewer chose. Only the viewer changes it, never a film start. */
  private viewerMuted = false;
  /**
   * Set while the film is muted for a reason that is not the viewer's choice:
   * "start" until a muted start is through, "blocked" if the browser refused
   * sound. Each new start tries again.
   */
  private forcedMute: "start" | "blocked" | null = null;
  /** The video element whose sound the viewer has unlocked with a tap. */
  private soundUnlockedForMountId: number | null = null;
  private isPlaying = false;
  private readyState = 0;
  private playerTime = 0;
  private playerDuration = 0;
  private driftDebug = {
    playerTime: 0,
    targetTime: 0,
    drift: 0,
  };

  private snapshot: HlsCoordinatorUiSnapshot = INITIAL_HLS_COORDINATOR_UI_SNAPSHOT;

  constructor(options?: HlsCoordinatorOptions) {
    this.createAdapter =
      options?.createAdapter ?? (() => new HlsPlaybackAdapter());
    this.exposeE2EProbe =
      options?.exposeE2EProbe ?? defaultShouldExposeHlsE2EProbe();
    this.nowFn = options?.now ?? (() => Date.now());
    this.setTimeoutFn =
      options?.setTimeout ??
      ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimeoutFn =
      options?.clearTimeout ??
      ((handle) => globalThis.clearTimeout(handle));
    this.setIntervalFn =
      options?.setInterval ??
      ((cb, ms) => globalThis.setInterval(cb, ms));
    this.clearIntervalFn =
      options?.clearInterval ??
      ((handle) => globalThis.clearInterval(handle));
    this.requestAnimationFrameFn = options?.requestAnimationFrame;
    this.cancelAnimationFrameFn = options?.cancelAnimationFrame;
    this.lastProgressAt = this.nowFn();
  }

  // ---------------------------------------------------------------------------
  // Public external-store & lifecycle API
  // ---------------------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): HlsCoordinatorUiSnapshot => {
    return this.snapshot;
  };

  getServerSnapshot = (): HlsCoordinatorUiSnapshot => {
    return INITIAL_HLS_COORDINATOR_UI_SNAPSHOT;
  };

  getVideoElement = (): HTMLVideoElement | null => {
    return this.videoElement;
  };

  getDebugState = (): VideoSyncDebugState => {
    return this.buildDebugState();
  };

  getE2EProbeState = (): HlsE2EProbeState => {
    return this.buildE2EProbeState(this.buildDebugState());
  };

  activate(): void {
    if (!this.destroyed) {
      return;
    }
    this.destroyed = false;
    if (this.pendingVideoElement) {
      const node = this.pendingVideoElement;
      this.pendingVideoElement = null;
      this.attachVideoElement(node);
    }
  }

  attachVideoElement = (node: HTMLVideoElement | null): void => {
    if (this.destroyed) {
      this.pendingVideoElement = node;
      return;
    }

    if (this.videoElement === node) {
      return;
    }

    this.detachVideoEventListeners();
    this.teardownActiveAdapterInit();

    this.videoElement = node;
    if (!node) {
      this.videoRefAssignedAtMs = null;
      this.videoElementMountId = 0;
      this.primedForMountId = null;
      this.playPrimed = false;
      this.isPrimed = false;
      this.emitUiChange();
      this.publishDebugState({
        videoElementMountId: 0,
        videoRefAssignedAtMs: null,
        isPrimed: false,
        primedForMountId: null,
      });
      return;
    }

    this.nextVideoElementMountId += 1;
    const mountId = this.nextVideoElementMountId;
    this.videoElementMountId = mountId;
    this.videoRefAssignedAtMs = this.now();
    const primed = this.primedForMountId === mountId;
    this.playPrimed = primed;
    this.isPrimed = primed;
    this.forcedMute = null;
    node.muted = this.viewerMuted;
    this.syncMutedState(node);
    this.attachVideoEventListeners(node);
    this.emitUiChange();
    this.publishDebugState({
      videoElementMountId: mountId,
      videoRefAssignedAtMs: this.videoRefAssignedAtMs,
      isPrimed: primed,
      primedForMountId: this.primedForMountId,
    });
    this.reconcileAdapterInitialization();
  };

  updateInputs(inputs: HlsCoordinatorInputs): void {
    if (this.destroyed) {
      return;
    }

    const isFirstSync = !this.hasReceivedInputs;
    const prevRoom = this.room;
    const prevPhase = this.phase;
    const prevRequiresPriming = this.requiresPriming;

    this.hasReceivedInputs = true;
    this.room = inputs.room;
    this.screening = inputs.screening;
    this.phase = inputs.phase;
    this.hasAccess = inputs.hasAccess;
    this.serverOffsetMs = inputs.serverOffsetMs;
    this.channelStatus = inputs.channelStatus;
    this.finalManifestUrl = inputs.finalManifestUrl;
    this.tokenExpiresAtUnixMs = inputs.tokenExpiresAtUnixMs;
    this.requiresPriming = inputs.requiresPriming;
    this.playbackConfigError = inputs.playbackConfigError;
    this.onBootstrapRefresh = inputs.onBootstrapRefresh;
    this.onDebugStateChange = inputs.onDebugStateChange;

    const roomChanged = !isFirstSync && prevRoom !== this.room;
    const phaseChanged = !isFirstSync && prevPhase !== this.phase;
    const requiresPrimingChanged =
      !isFirstSync && prevRequiresPriming !== this.requiresPriming;

    if (isFirstSync || roomChanged) {
      this.resetForRoomChange();
    }

    if (this.phase !== "LIVE") {
      this.liveAlignmentDone = false;
    }

    this.syncSubtitleSuppression();
    this.reconcileAdapterInitialization();

    if (phaseChanged || requiresPrimingChanged) {
      this.schedulePhaseSync();
    }

    this.reconcilePrimingNormalization();
    this.checkPendingReinitDrain();
    this.reconcileDriftLoop();
    this.reconcileWatchdog();
    this.reconcilePreemptiveRefreshTimer();
    this.publishDebugState();
  }

  handleOverlayPlaybackTap = (onDismissGestureOverlay?: () => void): void => {
    const video = this.videoElement;
    const adapter = this.adapter;
    if (!video || !adapter) {
      this.setStatusIfChanged("Player is not ready for playback.");
      return;
    }
    if (this.gestureTapInFlight) {
      return;
    }
    this.gestureTapInFlight = true;
    this.markOverlayTapHandled();
    this.markGestureTap();
    this.updateLastPlayAttempt("attempted");

    this.soundUnlockedForMountId = this.videoElementMountId;
    this.muteForStart(video);
    this.setPrimed(true);

    void (async () => {
      try {
        try {
          await video.play();
          this.updateLastPlayAttempt("video_play_ok");
        } catch (error) {
          this.markGesturePlayFailure(error);
          if (isAutoplayBlockedError(error)) {
            throw error;
          }
          if (!(error instanceof Error) || error.name !== "AbortError") {
            throw error;
          }
        }

        if (this.destroyed) {
          return;
        }

        if (this.phase === "WAITING") {
          this.playIntent = false;
          this.setBufferingState(false);
          this.clearShortProgressCheck();
          this.updatePlaybackStartState("IDLE", {
            keepStatus: true,
          });
          this.setStatusIfChanged("Playback primed. Waiting for start.");
          this.scheduleAnimationFrame(() => {
            if (this.destroyed) {
              return;
            }
            this.pauseVideoWithReason("gesture_waiting_prime");
            this.restoreViewerSound();
          });
          onDismissGestureOverlay?.();
          return;
        }

        onDismissGestureOverlay?.();
        await this.startPlaybackFromCanonical({
          forceHardSeek: true,
          source: "gesture",
        });
      } catch (error) {
        if (this.destroyed) {
          return;
        }
        console.error(error);
        if (isAutoplayBlockedError(error)) {
          this.setPrimed(false);
          this.enterAutoplayBlockedState();
          return;
        }
        if (isAuthSuspectedError(error)) {
          this.lastAuthErrorAtMs = this.now();
        }
        this.setStatusIfChanged("Playback start failed. Tap again.");
      } finally {
        this.gestureTapInFlight = false;
        if (!this.destroyed) {
          this.reconcilePrimingNormalization();
          this.checkPendingReinitDrain();
        }
      }
    })();
  };

  resyncToCanonicalTime = async (): Promise<void> => {
    if (this.destroyed) {
      return;
    }
    this.lastResyncAt = this.now();
    await this.syncToCanonicalTime({
      forceHardSeek: true,
    });
    if (this.destroyed) {
      return;
    }
    this.publishDebugState({
      lastResyncAt: this.lastResyncAt,
    });
  };

  toggleMute = (): void => {
    const video = this.videoElement;
    if (!video) {
      return;
    }
    this.viewerMuted = !this.isMuted;
    this.forcedMute = null;
    this.soundUnlockedForMountId = this.videoElementMountId;
    video.muted = this.viewerMuted;
    this.syncMutedState(video);
    this.emitUiChange();
  };

  setVolume = (nextVolume: number): void => {
    const video = this.videoElement;
    if (!video) {
      return;
    }
    video.volume = nextVolume;
    this.soundUnlockedForMountId = this.videoElementMountId;
    if (nextVolume > 0) {
      this.viewerMuted = false;
      this.forcedMute = null;
      video.muted = false;
    }
    this.volume = nextVolume;
    this.syncMutedState(video);
    this.emitUiChange();
  };

  toggleSubtitles = (): void => {
    if (this.phase === "SILENCE") {
      return;
    }
    this.subtitlesEnabled = !this.subtitlesEnabled;
    this.syncSubtitleSuppression();
    this.emitUiChange();
  };

  scrubTo = async (nextTime: number): Promise<void> => {
    const adapter = this.adapter;
    if (!adapter || this.destroyed) {
      return;
    }

    await adapter.seekTo(nextTime);
    if (this.destroyed) {
      return;
    }
    await this.syncToCanonicalTime({
      forceHardSeek: true,
    });
  };

  retryFromDegraded = async (): Promise<void> => {
    if (this.destroyed) {
      return;
    }

    this.authRecoveryAttempts = [];
    this.networkRecoveryStep = 0;
    this.updateLastErrorClass(null);
    this.updateRecoveryState("IDLE");
    this.updatePlaybackStartState("STARTING");
    this.setAutoplayBlockedState(false);
    this.playIntent = true;
    this.clearShortProgressCheck();
    this.lastProgressAt = this.now();
    this.lastKnownCurrentTime = 0;
    this.clearPendingReinit();

    try {
      const didRun = await this.runSerializedReinit("recovery", async () => {
        const refreshed = (await this.onBootstrapRefresh?.()) ?? null;
        if (this.destroyed) {
          return;
        }
        const nextUrl = refreshed?.finalManifestUrl ?? this.finalManifestUrl;
        if (refreshed?.tokenExpiresAtUnixMs) {
          this.tokenExpiresAtUnixMs = refreshed.tokenExpiresAtUnixMs;
          this.reconcilePreemptiveRefreshTimer();
        }
        if (!nextUrl) {
          throw new Error("Missing refreshed manifest URL.");
        }

        await this.reinitializeWithUrl(nextUrl, {
          readyTimeoutMs: RECOVERY_READY_TIMEOUT_MS,
          startupSource: "recovery_retry",
        });
      });
      if (!didRun || this.destroyed) {
        return;
      }
      this.setStatusIfChanged("Stream recovered.");
      this.updateRecoveryState("IDLE");
    } catch (error) {
      if (this.destroyed) {
        return;
      }
      if (isAuthSuspectedError(error)) {
        this.lastAuthErrorAtMs = this.now();
      }
      console.error(error);
      this.enterDegradedState(
        "NETWORK_OR_PARSE",
        "Playback issue - Retry to reconnect stream.",
      );
    }
  };

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.initGeneration += 1;
    this.hasActiveAdapterInit = false;
    this.activeInitKey = null;
    this.pendingVideoElement = null;

    this.clearPhaseTransitionTimer();
    this.clearShortProgressCheck();
    this.clearLivePauseResumeTimer();
    this.stopDriftLoop(false);
    this.stopWatchdog();
    this.stopPreemptiveRefreshTimer();
    this.clearTransientTimers();
    this.clearPendingAnimationFrames();

    if (this.activeStartupAttempt !== 0) {
      this.endStartupAttempt(
        this.activeStartupAttempt,
        "aborted_other",
        null,
        false,
      );
    }
    this.clearPlayAttemptMarkers();

    this.detachVideoEventListeners();
    this.videoElement = null;

    const adapter = this.adapter;
    if (adapter) {
      adapter.setSubtitleTrackListener(null);
      adapter.setFatalListener(null);
      void adapter.destroy();
    }

    if (typeof window !== "undefined" && this.exposeE2EProbe) {
      delete window.__HLS_E2E_PROBE__;
    }

    this.listeners.clear();
  }

  // ---------------------------------------------------------------------------
  // Internal timer & clock helpers
  // ---------------------------------------------------------------------------

  private now(): number {
    return this.nowFn();
  }

  private scheduleTransientTimeout(
    cb: () => void,
    ms: number,
  ): HlsCoordinatorTimerHandle {
    const handle = this.setTimeoutFn(() => {
      this.transientTimers.delete(handle);
      cb();
    }, ms);
    this.transientTimers.add(handle);
    return handle;
  }

  private clearTransientTimeout(handle: HlsCoordinatorTimerHandle): void {
    if (this.transientTimers.delete(handle)) {
      this.clearTimeoutFn(handle);
    }
  }

  private clearTransientTimers(): void {
    for (const handle of this.transientTimers) {
      this.clearTimeoutFn(handle);
    }
    this.transientTimers.clear();
  }

  private scheduleAnimationFrame(cb: () => void): void {
    if (this.requestAnimationFrameFn) {
      const handle = this.requestAnimationFrameFn(() => {
        this.pendingRafHandles.delete(handle);
        cb();
      });
      this.pendingRafHandles.add(handle);
      return;
    }

    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      const handle = window.requestAnimationFrame(() => {
        this.pendingRafHandles.delete(handle);
        cb();
      });
      this.pendingRafHandles.add(handle);
      return;
    }

    this.scheduleTransientTimeout(cb, 0);
  }

  private clearPendingAnimationFrames(): void {
    const cancel =
      this.cancelAnimationFrameFn ??
      (typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
        ? (handle: number) => window.cancelAnimationFrame(handle)
        : null);
    if (cancel) {
      for (const handle of this.pendingRafHandles) {
        cancel(handle);
      }
    }
    this.pendingRafHandles.clear();
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.scheduleTransientTimeout(resolve, ms);
    });
  }

  private clearShortProgressCheck(): void {
    if (this.shortProgressCheckTimer !== null) {
      this.clearTimeoutFn(this.shortProgressCheckTimer);
      this.shortProgressCheckTimer = null;
    }
  }

  private clearLivePauseResumeTimer(): void {
    if (this.livePauseResumeTimer !== null) {
      this.clearTimeoutFn(this.livePauseResumeTimer);
      this.livePauseResumeTimer = null;
    }
  }

  private clearPhaseTransitionTimer(): void {
    if (this.phaseTransitionTimer !== null) {
      this.clearTimeoutFn(this.phaseTransitionTimer);
      this.phaseTransitionTimer = null;
    }
  }

  // ---------------------------------------------------------------------------
  // UI snapshot & debug/probe publishing
  // ---------------------------------------------------------------------------

  private emitUiChange(): void {
    const prev = this.snapshot;
    if (
      prev.isPlayerReady === this.isPlayerReady &&
      prev.isPrimed === this.isPrimed &&
      prev.subtitlesEnabled === this.subtitlesEnabled &&
      prev.hasSubtitleTrack === this.hasSubtitleTrack &&
      prev.statusText === this.statusText &&
      prev.isMuted === this.isMuted &&
      prev.volume === this.volume &&
      prev.isPlaying === this.isPlaying &&
      prev.readyState === this.readyState &&
      prev.buffering === this.buffering &&
      prev.playerTime === this.playerTime &&
      prev.playerDuration === this.playerDuration &&
      prev.recoveryState === this.recoveryState &&
      prev.playbackStartState === this.playbackStartState &&
      prev.autoplayBlocked === this.autoplayBlocked &&
      prev.lastErrorClass === this.lastErrorClass
    ) {
      return;
    }

    this.snapshot = {
      isPlayerReady: this.isPlayerReady,
      isPrimed: this.isPrimed,
      subtitlesEnabled: this.subtitlesEnabled,
      hasSubtitleTrack: this.hasSubtitleTrack,
      statusText: this.statusText,
      isMuted: this.isMuted,
      volume: this.volume,
      isPlaying: this.isPlaying,
      readyState: this.readyState,
      buffering: this.buffering,
      playerTime: this.playerTime,
      playerDuration: this.playerDuration,
      recoveryState: this.recoveryState,
      playbackStartState: this.playbackStartState,
      autoplayBlocked: this.autoplayBlocked,
      lastErrorClass: this.lastErrorClass,
    };

    for (const listener of this.listeners) {
      listener();
    }
  }

  private buildDebugState(
    patch?: Partial<VideoSyncDebugState>,
  ): VideoSyncDebugState {
    const currentDriftDebug = this.driftDebug;
    const adapter = this.adapter;
    const playbackEngine = adapter?.getPlaybackEngine() ?? "unsupported";
    const manifestParsed = adapter?.isManifestParsed() ?? false;
    const nativeMetadataLoaded = adapter?.isNativeMetadataLoaded() ?? false;
    const lifecycleDebug: HlsAdapterLifecycleDebug | null =
      adapter?.getLifecycleDebug() ?? null;

    const runSnapshot = this.runCounterSnapshot;
    if (
      lifecycleDebug &&
      runSnapshot &&
      this.activeStartupAttempt !== 0 &&
      runSnapshot.runId === this.activeStartupAttempt
    ) {
      const inRecoveryHandoff = this.runEndedReason === "handoff_to_recovery";
      const hlsInstanceChanged =
        lifecycleDebug.hlsInstanceId !== runSnapshot.hlsInstanceIdAtStart &&
        runSnapshot.hlsInstanceIdAtStart !== 0;
      const attachDelta =
        lifecycleDebug.attachCount - runSnapshot.attachCountAtStart;
      const attachMoreThanOnce = attachDelta > 1;
      const attachAfterPlayAttempt =
        runSnapshot.attachCountAtPlayAttempt !== null &&
        lifecycleDebug.attachCount > runSnapshot.attachCountAtPlayAttempt;
      const detachDelta =
        lifecycleDebug.detachCount - runSnapshot.detachCountAtStart;
      const srcSetAfterAttach =
        runSnapshot.srcSetCountAtAttach !== null &&
        lifecycleDebug.srcSetCount > runSnapshot.srcSetCountAtAttach;
      const loadAfterPlayAttempt =
        runSnapshot.loadCalledCountAtPlayAttempt !== null &&
        lifecycleDebug.loadCalledCount >
          runSnapshot.loadCalledCountAtPlayAttempt;

      const churnDetected =
        hlsInstanceChanged ||
        attachMoreThanOnce ||
        attachAfterPlayAttempt ||
        (!inRecoveryHandoff && detachDelta > 0) ||
        (!inRecoveryHandoff && srcSetAfterAttach) ||
        (!inRecoveryHandoff && loadAfterPlayAttempt);

      if (churnDetected && !inRecoveryHandoff) {
        this.doubleStartSuspected = true;
      }
    }

    return {
      phase: this.phase,
      playerTime: currentDriftDebug.playerTime,
      targetTime: currentDriftDebug.targetTime,
      drift: currentDriftDebug.drift,
      isDriftLoopActive: this.isDriftLoopActive,
      serverOffsetMs: this.serverOffsetMs,
      lastResyncAt: this.lastResyncAt,
      channelStatus: this.channelStatus,
      readyState: this.readyState,
      buffering: this.buffering,
      readinessStage: adapter?.getReadinessStage() ?? "INIT",
      playbackEngine,
      manifestParsed,
      nativeMetadataLoaded,
      recoveryState: this.recoveryState,
      recoveryAttemptsWindow: `auth:${this.authRecoveryAttempts.length}/${AUTH_RECOVERY_MAX_ATTEMPTS} net:${this.networkRecoveryStep}/2`,
      lastErrorClass: this.lastErrorClass,
      playbackStartState: this.playbackStartState,
      autoplayBlocked: this.autoplayBlocked,
      playIntentActive: this.playIntent,
      operationOwner: this.operationOwner,
      reinitLocked: this.reinitLock,
      pendingReinitReason: this.pendingReinitRequested
        ? this.pendingReinitReason
        : null,
      requiresPriming: this.requiresPriming,
      isPrimed: this.playPrimed,
      primedForMountId: this.primedForMountId,
      startupAttemptId: this.startupAttemptId,
      gestureTapCount: this.gestureTapCount,
      lastGestureAtMs: this.lastGestureAtMs,
      lastPlayAttempt: this.lastPlayAttempt,
      startupCalledFromGesture: this.startupCalledFromGesture,
      hlsInstanceId: lifecycleDebug?.hlsInstanceId ?? 0,
      attachCount: lifecycleDebug?.attachCount ?? 0,
      detachCount: lifecycleDebug?.detachCount ?? 0,
      srcSetCount: lifecycleDebug?.srcSetCount ?? 0,
      loadCalledCount: lifecycleDebug?.loadCalledCount ?? 0,
      videoElementMountId: this.videoElementMountId,
      videoRefAssignedAtMs: this.videoRefAssignedAtMs,
      pauseCount: this.pauseCount,
      lastPauseReason: this.lastPauseReason,
      overlayTapHandledCount: this.overlayTapHandledCount,
      startupRunStartedCount: this.startupRunStartedCount,
      startupRunAbortedCount: this.startupRunAbortedCount,
      startupWindowRunId: this.startupWindowRunId,
      startupWindowStartAtMs: this.startupWindowStartAtMs,
      startupWindowEndAtMs: this.startupWindowEndAtMs,
      runEndedReason: this.runEndedReason,
      lastAbortCause: this.lastAbortCause,
      startupSuppressedReason: this.startupSuppressedReason,
      playAttemptRunId: this.playAttemptRunId,
      playAttemptStartAtMs: this.playAttemptStartAtMs,
      doubleStartSuspected: this.doubleStartSuspected,
      suppressedThenTappedSuspected: this.suppressedThenTappedSuspected,
      ...patch,
    };
  }

  private buildE2EProbeState(
    debugState: VideoSyncDebugState,
  ): HlsE2EProbeState {
    return {
      playbackEngine: debugState.playbackEngine ?? "unsupported",
      manifestParsed: Boolean(debugState.manifestParsed),
      nativeMetadataLoaded: Boolean(debugState.nativeMetadataLoaded),
      readinessStage: debugState.readinessStage ?? "INIT",
      readyState: debugState.readyState ?? 0,
      buffering: Boolean(debugState.buffering),
      recoveryState: debugState.recoveryState ?? "IDLE",
      playbackStartState: debugState.playbackStartState ?? "IDLE",
      autoplayBlocked: Boolean(debugState.autoplayBlocked),
      playIntentActive: Boolean(debugState.playIntentActive),
      operationOwner: debugState.operationOwner ?? "none",
      reinitLocked: Boolean(debugState.reinitLocked),
      pendingReinitReason: debugState.pendingReinitReason ?? null,
      requiresPriming: Boolean(debugState.requiresPriming),
      isPrimed: Boolean(debugState.isPrimed),
      primedForMountId: debugState.primedForMountId ?? null,
      startupAttemptId: debugState.startupAttemptId ?? 0,
      gestureTapCount: debugState.gestureTapCount ?? 0,
      lastGestureAtMs: debugState.lastGestureAtMs ?? null,
      lastPlayAttempt:
        (debugState.lastPlayAttempt as LastPlayAttempt | null) ?? null,
      startupCalledFromGesture: Boolean(debugState.startupCalledFromGesture),
      hlsInstanceId: debugState.hlsInstanceId ?? 0,
      attachCount: debugState.attachCount ?? 0,
      detachCount: debugState.detachCount ?? 0,
      srcSetCount: debugState.srcSetCount ?? 0,
      loadCalledCount: debugState.loadCalledCount ?? 0,
      videoElementMountId: debugState.videoElementMountId ?? 0,
      videoRefAssignedAtMs: debugState.videoRefAssignedAtMs ?? null,
      pauseCount: debugState.pauseCount ?? 0,
      lastPauseReason: debugState.lastPauseReason ?? null,
      overlayTapHandledCount: debugState.overlayTapHandledCount ?? 0,
      startupRunStartedCount: debugState.startupRunStartedCount ?? 0,
      startupRunAbortedCount: debugState.startupRunAbortedCount ?? 0,
      startupWindowRunId: debugState.startupWindowRunId ?? null,
      startupWindowStartAtMs: debugState.startupWindowStartAtMs ?? null,
      startupWindowEndAtMs: debugState.startupWindowEndAtMs ?? null,
      runEndedReason: debugState.runEndedReason ?? null,
      lastAbortCause: debugState.lastAbortCause ?? null,
      startupSuppressedReason: debugState.startupSuppressedReason ?? null,
      playAttemptRunId: debugState.playAttemptRunId ?? null,
      playAttemptStartAtMs: debugState.playAttemptStartAtMs ?? null,
      doubleStartSuspected: Boolean(debugState.doubleStartSuspected),
      suppressedThenTappedSuspected: Boolean(
        debugState.suppressedThenTappedSuspected,
      ),
      hasSubtitleTrack: this.hasSubtitleTrack,
    };
  }

  private publishDebugState(patch?: Partial<VideoSyncDebugState>): void {
    if (this.destroyed) {
      return;
    }

    const nextDebugState = this.buildDebugState(patch);

    if (typeof window !== "undefined" && this.exposeE2EProbe) {
      window.__HLS_E2E_PROBE__ = this.buildE2EProbeState(nextDebugState);
    }

    const onDebugStateChangeCurrent = this.onDebugStateChange;
    if (!onDebugStateChangeCurrent) {
      return;
    }

    const nextSignature = JSON.stringify(nextDebugState);
    if (nextSignature === this.lastDebugSignature) {
      return;
    }
    this.lastDebugSignature = nextSignature;
    onDebugStateChangeCurrent(nextDebugState);
  }

  // ---------------------------------------------------------------------------
  // State mutation helpers
  // ---------------------------------------------------------------------------

  private setStatusIfChanged(nextStatus: string): void {
    if (this.statusText === nextStatus) {
      return;
    }
    this.statusText = nextStatus;
    this.emitUiChange();
  }

  private setStatusForOwner(owner: OperationOwner): void {
    this.setStatusIfChanged(
      resolveOwnedStatusText(this.playbackStartState, owner, this.phase),
    );
  }

  private setIsPlayerReady(next: boolean): void {
    if (this.isPlayerReady === next) {
      return;
    }
    this.isPlayerReady = next;
    this.emitUiChange();
    this.checkPendingReinitDrain();
    this.reconcileDriftLoop();
    this.reconcileWatchdog();
    this.reconcilePreemptiveRefreshTimer();
  }

  private setReadyState(next: number): void {
    if (this.readyState === next) {
      return;
    }
    this.readyState = next;
    this.emitUiChange();
    this.reconcileDriftLoop();
  }

  private setBufferingState(next: boolean): void {
    if (this.buffering === next) {
      return;
    }
    this.buffering = next;
    this.emitUiChange();
    this.reconcileDriftLoop();
  }

  private updateRecoveryState(next: HlsRecoveryState): void {
    if (this.recoveryState === next) {
      return;
    }
    this.recoveryState = next;
    this.emitUiChange();
    this.reconcilePrimingNormalization();
    this.reconcileWatchdog();
    this.reconcilePreemptiveRefreshTimer();
  }

  private updatePlaybackStartState(
    next: PlaybackStartState,
    options?: { keepStatus?: boolean },
  ): void {
    this.playbackStartState = next;
    if (!options?.keepStatus) {
      this.statusText = resolveOwnedStatusText(
        next,
        this.operationOwner,
        this.phase,
      );
    }
    this.emitUiChange();
    this.reconcilePrimingNormalization();
    this.checkPendingReinitDrain();
    this.reconcileDriftLoop();
    this.reconcileWatchdog();
    this.reconcilePreemptiveRefreshTimer();
  }

  private setAutoplayBlockedState(next: boolean): void {
    if (this.autoplayBlocked === next) {
      return;
    }
    this.autoplayBlocked = next;
    this.emitUiChange();
  }

  /**
   * The browser refused to play, so only a tap helps. PRIMING_REQUIRED stands
   * for a viewer who has not walked in yet; for everyone else it would show no
   * doors and leave nothing to tap.
   */
  private enterAutoplayBlockedState(): void {
    this.playIntent = false;
    this.setAutoplayBlockedState(true);
    this.setBufferingState(false);
    this.clearShortProgressCheck();
    if (this.activeStartupAttempt !== 0) {
      this.endStartupAttempt(this.activeStartupAttempt, "play_failed");
    }
    this.updatePlaybackStartState(
      this.requiresPriming && !this.playPrimed
        ? "PRIMING_REQUIRED"
        : "BLOCKED_AUTOPLAY",
    );
    this.stopDriftLoop();
  }

  private updateLastErrorClass(next: HlsRecoveryErrorClass | null): void {
    if (this.lastErrorClass === next) {
      return;
    }
    this.lastErrorClass = next;
    this.emitUiChange();
  }

  private setPrimed(value: boolean): void {
    const mountId = this.videoElementMountId;
    this.primedForMountId = value && mountId !== 0 ? mountId : null;
    const primed = this.primedForMountId === mountId && mountId !== 0;
    this.playPrimed = primed;
    this.isPrimed = primed;
    this.emitUiChange();
    this.publishDebugState({
      isPrimed: primed,
      primedForMountId: this.primedForMountId,
    });
  }

  private syncMutedState(video: HTMLVideoElement): void {
    this.isMuted =
      this.forcedMute === "start" ? this.viewerMuted : Boolean(video.muted);
  }

  /** Browsers always allow a muted start, so every start begins muted. */
  private muteForStart(video: HTMLVideoElement): void {
    this.forcedMute =
      this.soundUnlockedForMountId === this.videoElementMountId
        ? "start"
        : "blocked";
    video.muted = true;
    this.syncMutedState(video);
    this.emitUiChange();
  }

  /** Puts the sound back to what the viewer had before a muted start. */
  private restoreViewerSound(): void {
    const video = this.videoElement;
    if (!video || this.forcedMute !== "start") {
      return;
    }
    const wasPlaying = !video.paused;
    this.forcedMute = null;
    video.muted = this.viewerMuted;
    if (wasPlaying && video.paused) {
      // The browser stops a film it does not allow to sound. A silent film in
      // sync is better than none; the button then honestly shows "Muted".
      this.forcedMute = "blocked";
      video.muted = true;
      void video.play().catch((error) => {
        if (
          isAutoplayBlockedError(error) &&
          !this.destroyed &&
          this.phase === "LIVE" &&
          this.videoElement === video &&
          video.paused
        ) {
          this.enterAutoplayBlockedState();
        }
      });
    }
    this.syncMutedState(video);
    this.emitUiChange();
  }

  private syncSubtitleSuppression(): void {
    const adapter = this.adapter;
    if (!adapter) {
      return;
    }
    adapter.setSubtitleEnabled(
      this.phase === "SILENCE" ? false : this.subtitlesEnabled,
    );
  }

  private reconcilePrimingNormalization(): void {
    const hasPresentationShell = Boolean(this.screening && this.hasAccess);
    const showPlaybackSurface =
      hasPresentationShell &&
      this.screening?.videoProvider === "hls" &&
      isPlaybackSurfacePhase(this.phase) &&
      !this.playbackConfigError;

    if (!showPlaybackSurface || this.recoveryState === "DEGRADED") {
      return;
    }
    if (this.phase !== "WAITING" && this.phase !== "LIVE") {
      return;
    }
    if (!this.requiresPriming || this.playPrimed) {
      return;
    }
    if (this.playbackStartState !== "IDLE") {
      return;
    }
    if (this.operationOwner !== "none") {
      return;
    }
    if (this.reinitLock || this.gestureTapInFlight) {
      return;
    }
    if (this.playIntent) {
      return;
    }
    this.updatePlaybackStartState("PRIMING_REQUIRED");
  }

  private resetForRoomChange(): void {
    this.primedForMountId = null;
    this.playPrimed = false;
    this.isPrimed = false;
    this.setAutoplayBlockedState(false);
    this.markStartupSuppressedReason(null);
    this.resetGestureProbeState();
    this.updatePlaybackStartState("IDLE", {
      keepStatus: true,
    });
    this.invalidateStartupAttempt({
      runEndedReason: "aborted_other",
      abortCause: "unknown_abort",
    });
    this.emitUiChange();
    this.publishDebugState({
      isPrimed: false,
      primedForMountId: null,
    });
  }

  // ---------------------------------------------------------------------------
  // Startup attempt & gesture probe tracking
  // ---------------------------------------------------------------------------

  private clearPlayAttemptMarkers(): void {
    this.playAttemptRunId = null;
    this.playAttemptStartAtMs = null;
    const runSnapshot = this.runCounterSnapshot;
    if (runSnapshot) {
      runSnapshot.attachCountAtPlayAttempt = null;
      runSnapshot.loadCalledCountAtPlayAttempt = null;
    }
  }

  private markStartupSuppressedReason(
    reason: StartupSuppressedReason | null,
  ): void {
    this.startupSuppressedReason = reason;
    this.startupSuppressedAtMs = reason ? this.now() : null;

    this.publishDebugState({
      startupSuppressedReason: reason,
      suppressedThenTappedSuspected: this.suppressedThenTappedSuspected,
    });
  }

  private endStartupAttempt(
    runId: number,
    reason: StartupRunEndedReason,
    abortCause?: StartupAbortCause | null,
    shouldPublish = true,
  ): void {
    if (runId === 0 || this.startupWindowRunId !== runId) {
      return;
    }

    this.runEndedReason = reason;
    this.lastAbortCause =
      reason === "aborted_other" ? (abortCause ?? "unknown_abort") : null;
    this.startupWindowEndAtMs = this.now();
    if (reason === "aborted_by_supersession" || reason === "aborted_other") {
      this.startupRunAbortedCount += 1;
    }

    if (this.playAttemptRunId === runId) {
      this.clearPlayAttemptMarkers();
    }

    if (this.activeStartupAttempt === runId) {
      this.activeStartupAttempt = 0;
      this.activeStartupSource = null;
      this.activeStartupRoom = null;
    }

    this.startupWindowRunId = null;
    this.startupWindowStartAtMs = null;
    this.runCounterSnapshot = null;
    this.playingObservedInRun = null;
    this.startupSuppressedReason = null;
    this.startupSuppressedAtMs = null;

    if (shouldPublish) {
      this.publishDebugState({
        startupWindowRunId: null,
        startupWindowStartAtMs: null,
        startupWindowEndAtMs: this.startupWindowEndAtMs,
        runEndedReason: this.runEndedReason,
        lastAbortCause: this.lastAbortCause,
        startupSuppressedReason: null,
        startupRunAbortedCount: this.startupRunAbortedCount,
        playAttemptRunId: null,
        playAttemptStartAtMs: null,
      });
    }
  }

  private beginStartupAttempt(source: StartupSource): number {
    const activeRunId = this.activeStartupAttempt;
    if (activeRunId !== 0) {
      this.endStartupAttempt(activeRunId, "aborted_by_supersession");
    }

    const nextAttempt = this.startupAttemptId + 1;
    this.startupAttemptId = nextAttempt;
    this.activeStartupAttempt = nextAttempt;
    this.activeStartupSource = source;
    this.activeStartupRoom = this.room;
    this.startupWindowRunId = nextAttempt;
    this.startupWindowStartAtMs = this.now();
    this.startupWindowEndAtMs = null;
    this.runEndedReason = null;
    this.lastAbortCause = null;
    this.startupRunStartedCount += 1;
    this.clearPlayAttemptMarkers();
    this.markStartupSuppressedReason(null);
    if (source === "gesture" && !this.startupCalledFromGesture) {
      this.startupCalledFromGesture = true;
    }

    const lifecycle = this.adapter?.getLifecycleDebug();
    if (lifecycle) {
      this.runCounterSnapshot = {
        runId: nextAttempt,
        hlsInstanceIdAtStart: lifecycle.hlsInstanceId,
        attachCountAtStart: lifecycle.attachCount,
        detachCountAtStart: lifecycle.detachCount,
        srcSetCountAtStart: lifecycle.srcSetCount,
        loadCalledCountAtStart: lifecycle.loadCalledCount,
        attachCountAtPlayAttempt: null,
        srcSetCountAtAttach: lifecycle.srcSetCount,
        loadCalledCountAtPlayAttempt: null,
      };
    } else {
      this.runCounterSnapshot = null;
    }
    this.doubleStartSuspected = false;

    this.publishDebugState({
      startupAttemptId: nextAttempt,
      startupWindowRunId: nextAttempt,
      startupWindowStartAtMs: this.startupWindowStartAtMs,
      startupWindowEndAtMs: null,
      runEndedReason: null,
      lastAbortCause: null,
      startupRunStartedCount: this.startupRunStartedCount,
      startupRunAbortedCount: this.startupRunAbortedCount,
      startupCalledFromGesture: this.startupCalledFromGesture,
    });

    return nextAttempt;
  }

  private invalidateStartupAttempt(options?: {
    runEndedReason?: StartupRunEndedReason;
    abortCause?: StartupAbortCause | null;
  }): void {
    const activeRunId = this.activeStartupAttempt;
    if (activeRunId !== 0) {
      this.endStartupAttempt(
        activeRunId,
        options?.runEndedReason ?? "aborted_other",
        options?.abortCause ?? null,
      );
    }
    this.clearPlayAttemptMarkers();
    this.clearShortProgressCheck();
  }

  private isStartupAttemptActive(attemptId: number): boolean {
    return (
      !this.destroyed &&
      attemptId !== 0 &&
      attemptId === this.activeStartupAttempt &&
      this.startupWindowRunId === attemptId &&
      this.runEndedReason === null
    );
  }

  private markOverlayTapHandled(): void {
    this.overlayTapHandledCount += 1;
    this.lastOverlayTapHandledAtMs = this.now();
    this.publishDebugState({
      overlayTapHandledCount: this.overlayTapHandledCount,
      suppressedThenTappedSuspected: this.suppressedThenTappedSuspected,
    });
  }

  private markPauseReason(reason: string): void {
    this.pauseCount += 1;
    this.lastPauseReason = reason;
    this.lastPauseAtMs = this.now();
    this.publishDebugState({
      pauseCount: this.pauseCount,
      lastPauseReason: reason,
    });
  }

  private async pauseAdapterWithReason(reason: string): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) {
      return;
    }
    this.markPauseReason(reason);
    await adapter.pause();
  }

  private pauseVideoWithReason(reason: string): void {
    const video = this.videoElement;
    if (!video) {
      return;
    }
    this.markPauseReason(reason);
    video.pause();
  }

  private markGestureTap(): void {
    this.gestureTapCount += 1;
    this.lastGestureAtMs = this.now();
    this.publishDebugState({
      gestureTapCount: this.gestureTapCount,
      lastGestureAtMs: this.lastGestureAtMs,
    });
  }

  private updateLastPlayAttempt(next: LastPlayAttempt): void {
    const current = this.lastPlayAttempt;
    const currentRank = getPlayAttemptRank(current);
    const nextRank = getPlayAttemptRank(next);
    if (nextRank < currentRank) {
      return;
    }
    if (currentRank === 2) {
      return;
    }
    if (current === next) {
      return;
    }
    this.lastPlayAttempt = next;
    this.publishDebugState({
      lastPlayAttempt: next,
    });
  }

  private resetGestureProbeState(): void {
    this.gestureTapCount = 0;
    this.lastGestureAtMs = null;
    this.lastPlayAttempt = null;
    this.startupCalledFromGesture = false;
    this.overlayTapHandledCount = 0;
    this.suppressedThenTappedSuspected = false;
    this.publishDebugState({
      gestureTapCount: 0,
      lastGestureAtMs: null,
      lastPlayAttempt: null,
      startupCalledFromGesture: false,
      overlayTapHandledCount: 0,
      suppressedThenTappedSuspected: false,
    });
  }

  private markGesturePlayFailure(error: unknown): void {
    this.updateLastPlayAttempt(toFailedPlayAttempt(error));
  }

  private markPlayAttemptStart(runId: number): void {
    const snapshot = this.runCounterSnapshot;
    const lifecycle = this.adapter?.getLifecycleDebug();
    this.playAttemptRunId = runId;
    this.playAttemptStartAtMs = this.now();
    if (snapshot && snapshot.runId === runId && lifecycle) {
      snapshot.attachCountAtPlayAttempt = lifecycle.attachCount;
      snapshot.loadCalledCountAtPlayAttempt = lifecycle.loadCalledCount;
    }
    this.publishDebugState({
      playAttemptRunId: runId,
      playAttemptStartAtMs: this.playAttemptStartAtMs,
    });
  }

  private maybeMarkStartupProgressReached(
    runId: number,
    currentTime: number,
    paused: boolean,
  ): void {
    if (!this.isStartupAttemptActive(runId)) {
      return;
    }
    // The film can move before play() reports back. Ending the attempt then
    // would leave the start unfinished, without sync correction.
    if (this.playbackStartState !== "PLAYING") {
      return;
    }
    if (currentTime <= 0.25) {
      return;
    }
    const playingObserved = this.playingObservedInRun === runId;
    if (paused && !playingObserved) {
      return;
    }
    this.endStartupAttempt(runId, "progress_reached");
  }

  // ---------------------------------------------------------------------------
  // Reinit serialization & pending queue
  // ---------------------------------------------------------------------------

  private isRefreshEligibleForLivePlayback(): boolean {
    return (
      this.phase === "LIVE" &&
      this.playbackStartState === "PLAYING" &&
      this.isPlayerReady &&
      this.playIntent
    );
  }

  private markPendingReinit(reason: "token_refresh" | "recovery"): void {
    this.pendingReinitRequested = true;
    if (!this.pendingReinitRequestedAt) {
      this.pendingReinitRequestedAt = this.now();
    }
    if (this.pendingReinitReason === null || reason === "recovery") {
      this.pendingReinitReason = reason;
    }
  }

  private clearPendingReinit(): void {
    this.pendingReinitRequested = false;
    this.pendingReinitReason = null;
    this.pendingReinitRequestedAt = null;
  }

  private async runSerializedReinit(
    owner: "token_refresh" | "recovery",
    operation: () => Promise<void>,
  ): Promise<boolean> {
    if (this.reinitLock) {
      this.markPendingReinit(owner);
      this.publishDebugState();
      return false;
    }

    this.reinitLock = true;
    this.operationOwner = owner;
    if (this.phase === "LIVE" && this.activeStartupAttempt !== 0) {
      this.endStartupAttempt(this.activeStartupAttempt, "handoff_to_recovery");
    }
    this.invalidateStartupAttempt({
      runEndedReason: "handoff_to_recovery",
    });
    this.setStatusForOwner(owner);
    this.publishDebugState({
      operationOwner: owner,
      reinitLocked: true,
    });

    try {
      await operation();
      return true;
    } finally {
      this.reinitLock = false;
      this.operationOwner = "none";
      if (!this.destroyed) {
        this.publishDebugState({
          operationOwner: "none",
          reinitLocked: false,
        });
        this.reconcilePrimingNormalization();

        const schedule =
          typeof queueMicrotask === "function"
            ? queueMicrotask
            : (cb: () => void) => {
                this.scheduleTransientTimeout(cb, 0);
              };

        schedule(() => {
          if (!this.destroyed) {
            this.drainPendingReinit();
          }
        });
      }
    }
  }

  private checkPendingReinitDrain(): void {
    if (!this.pendingReinitRequested) {
      return;
    }

    if (this.pendingReinitReason === "token_refresh") {
      const isRefreshEligible =
        this.phase === "LIVE" &&
        this.playbackStartState === "PLAYING" &&
        this.isPlayerReady &&
        this.playIntent;

      if (!isRefreshEligible) {
        this.clearPendingReinit();
        this.publishDebugState();
        return;
      }

      const pendingAgeMs = this.pendingReinitRequestedAt
        ? this.now() - this.pendingReinitRequestedAt
        : 0;
      if (pendingAgeMs > PENDING_REFRESH_MAX_AGE_MS) {
        this.clearPendingReinit();
        this.publishDebugState();
        return;
      }
    }

    this.drainPendingReinit();
  }

  private drainPendingReinit(): void {
    if (!this.pendingReinitRequested || this.destroyed) {
      return;
    }

    const pendingReason = this.pendingReinitReason;
    if (!pendingReason) {
      this.clearPendingReinit();
      this.publishDebugState();
      return;
    }

    if (pendingReason === "token_refresh") {
      const isEligible = this.isRefreshEligibleForLivePlayback();
      if (!isEligible) {
        this.clearPendingReinit();
        this.publishDebugState();
        return;
      }

      const pendingAgeMs = this.pendingReinitRequestedAt
        ? this.now() - this.pendingReinitRequestedAt
        : 0;
      if (pendingAgeMs > PENDING_REFRESH_MAX_AGE_MS) {
        this.clearPendingReinit();
        this.publishDebugState();
        return;
      }

      if (
        this.reinitLock ||
        this.recoveryInFlight ||
        this.gestureTapInFlight
      ) {
        return;
      }

      this.clearPendingReinit();
      this.publishDebugState();
      void this.runPreemptiveRefresh();
      return;
    }

    if (this.recoveryState === "DEGRADED") {
      this.clearPendingReinit();
      this.publishDebugState();
      return;
    }

    if (this.reinitLock || this.recoveryInFlight) {
      return;
    }

    this.clearPendingReinit();
    this.publishDebugState();
    void this.attemptRecovery(this.lastErrorClass ?? "NETWORK_OR_PARSE");
  }

  // ---------------------------------------------------------------------------
  // Canonical time, seek settling, drift loop, watchdog, preemptive refresh
  // ---------------------------------------------------------------------------

  private computeTargetTimeSec(): number {
    const activeScreening = this.screening;
    if (!activeScreening) {
      return 0;
    }

    const rawTargetSec =
      (this.now() + this.serverOffsetMs - activeScreening.premiereStartUnixMs) /
      1000;
    return clampPlaybackTargetSec(
      rawTargetSec,
      activeScreening.filmDurationSec,
    );
  }

  private getSeekSettleTimeoutMs(): number {
    const video = this.videoElement;
    if (!video) {
      return SEEK_SETTLE_TIMEOUT_LOW_READY_MS;
    }

    const lowReadiness = video.readyState < 2 || video.seekable.length === 0;
    if (lowReadiness || isIosSafariBrowser()) {
      return SEEK_SETTLE_TIMEOUT_LOW_READY_MS;
    }

    return SEEK_SETTLE_TIMEOUT_MS;
  }

  private async waitForSeekSettled(
    attemptId: number,
    targetTime: number,
  ): Promise<void> {
    const video = this.videoElement;
    if (!video) {
      return;
    }

    const timeoutMs = this.getSeekSettleTimeoutMs();
    const startedAt = this.now();

    await new Promise<void>((resolve) => {
      let settled = false;
      let pollHandle: HlsCoordinatorTimerHandle | null = null;

      const settle = () => {
        if (settled) {
          return;
        }
        settled = true;
        if (pollHandle !== null) {
          this.clearTransientTimeout(pollHandle);
          pollHandle = null;
        }
        video.removeEventListener("seeked", onSeeked);
        resolve();
      };

      const onSeeked = () => {
        if (!this.isStartupAttemptActive(attemptId)) {
          settle();
          return;
        }
        if (
          Math.abs(video.currentTime - targetTime) <= SEEK_SETTLE_EPSILON_SEC
        ) {
          settle();
        }
      };

      video.addEventListener("seeked", onSeeked);

      const poll = () => {
        if (!this.isStartupAttemptActive(attemptId)) {
          settle();
          return;
        }

        if (
          Math.abs(video.currentTime - targetTime) <= SEEK_SETTLE_EPSILON_SEC
        ) {
          settle();
          return;
        }

        if (this.now() - startedAt >= timeoutMs) {
          settle();
          return;
        }

        pollHandle = this.scheduleTransientTimeout(
          poll,
          SEEK_SETTLE_POLL_INTERVAL_MS,
        );
      };

      poll();
    });
  }

  private shouldAllowBufferingState(): boolean {
    if (this.phase !== "LIVE" || !this.playIntent) {
      return false;
    }

    const state = this.playbackStartState;
    return state === "STARTING" || state === "PLAYING";
  }

  private scheduleShortProgressCheck(attemptId: number, fromTime: number): void {
    this.clearShortProgressCheck();
    this.shortProgressCheckTimer = this.setTimeoutFn(() => {
      this.shortProgressCheckTimer = null;
      if (!this.isStartupAttemptActive(attemptId)) {
        return;
      }
      if (this.phase !== "LIVE" || !this.playIntent) {
        return;
      }

      const video = this.videoElement;
      if (!video) {
        return;
      }

      if (this.playbackStartState !== "PLAYING") {
        return;
      }

      if (video.currentTime - fromTime >= SHORT_PROGRESS_DELTA_MIN_SEC) {
        return;
      }

      this.setBufferingState(true);
      this.updatePlaybackStartState("BUFFERING");
      this.stopDriftLoop();
      this.publishDebugState({
        buffering: true,
      });
    }, SHORT_PROGRESS_CHECK_MS);
  }

  private stopDriftLoop(shouldPublish = true): void {
    if (this.driftLoopTimer !== null) {
      this.clearIntervalFn(this.driftLoopTimer);
      this.driftLoopTimer = null;
    }
    this.isDriftLoopActive = false;
    if (shouldPublish) {
      this.publishDebugState({
        isDriftLoopActive: false,
      });
    }
  }

  private reconcileDriftLoop(): void {
    const adapter = this.adapter;
    const canRunLoop =
      !this.destroyed &&
      Boolean(adapter) &&
      this.isPlayerReady &&
      this.hasAccess &&
      this.phase === "LIVE" &&
      this.playIntent &&
      this.playbackStartState === "PLAYING" &&
      !this.buffering &&
      (adapter?.getReadyState() ?? 0) >= 2 &&
      Boolean(adapter?.isNativeHls() || adapter?.isManifestParsed());

    if (!canRunLoop) {
      if (this.driftLoopTimer !== null || this.isDriftLoopActive) {
        this.stopDriftLoop();
      }
      return;
    }

    if (this.driftLoopTimer !== null) {
      return;
    }

    this.driftLoopTimer = this.setIntervalFn(() => {
      if (this.destroyed) {
        return;
      }
      // Buffering stops this loop, so the film has been running since its start.
      this.realignmentsAfterBuffering = 0;
      void this.syncToCanonicalTime();
    }, LOOP_INTERVAL_MS);
    this.isDriftLoopActive = true;
    this.publishDebugState({
      isDriftLoopActive: true,
    });
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      this.clearIntervalFn(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private reconcileWatchdog(): void {
    const canRunWatchdog =
      !this.destroyed &&
      this.isPlayerReady &&
      this.hasAccess &&
      this.phase === "LIVE" &&
      this.recoveryState !== "DEGRADED" &&
      this.playIntent;

    if (!canRunWatchdog) {
      this.stopWatchdog();
      return;
    }

    if (this.watchdogTimer !== null) {
      return;
    }

    this.watchdogTimer = this.setIntervalFn(() => {
      if (this.destroyed) {
        return;
      }
      const adapter = this.adapter;
      if (!adapter || !this.isPlaying || this.buffering) {
        return;
      }

      const idleMs = this.now() - this.lastProgressAt;
      if (idleMs < NO_PROGRESS_WATCHDOG_MS) {
        return;
      }

      if (adapter.getReadyState() >= 3 && !adapter.isBuffering()) {
        return;
      }

      void this.attemptRecovery("MEDIA_STALL");
    }, WATCHDOG_INTERVAL_MS);
  }

  private stopPreemptiveRefreshTimer(): void {
    if (this.preemptiveRefreshTimer !== null) {
      this.clearIntervalFn(this.preemptiveRefreshTimer);
      this.preemptiveRefreshTimer = null;
    }
  }

  private reconcilePreemptiveRefreshTimer(): void {
    const canRunPreemptiveRefresh =
      !this.destroyed &&
      this.isPlayerReady &&
      this.hasAccess &&
      this.phase === "LIVE" &&
      Boolean(this.tokenExpiresAtUnixMs) &&
      this.recoveryState !== "DEGRADED" &&
      this.playIntent &&
      this.playbackStartState === "PLAYING";

    if (!canRunPreemptiveRefresh) {
      this.stopPreemptiveRefreshTimer();
      return;
    }

    if (this.preemptiveRefreshTimer !== null) {
      return;
    }

    this.preemptiveRefreshTimer = this.setIntervalFn(() => {
      if (this.destroyed) {
        return;
      }
      if (
        this.recoveryInFlight ||
        this.reinitLock ||
        this.gestureTapInFlight ||
        !this.tokenExpiresAtUnixMs
      ) {
        return;
      }

      const nowWithServerOffset = this.now() + this.serverOffsetMs;
      const msUntilExpiry = this.tokenExpiresAtUnixMs - nowWithServerOffset;
      if (msUntilExpiry > PREEMPTIVE_REFRESH_THRESHOLD_MS) {
        return;
      }
      if (this.now() - this.lastTokenRefreshAt < TOKEN_REFRESH_COOLDOWN_MS) {
        return;
      }

      void this.runPreemptiveRefresh();
    }, PREEMPTIVE_REFRESH_POLL_INTERVAL_MS);
  }

  private schedulePhaseSync(): void {
    this.clearPhaseTransitionTimer();
    if (!this.isPlayerReady || this.destroyed) {
      return;
    }

    this.phaseTransitionTimer = this.setTimeoutFn(() => {
      this.phaseTransitionTimer = null;
      if (this.destroyed || !this.isPlayerReady) {
        return;
      }
      if (this.phase === "LIVE") {
        if (this.requiresPriming && !this.playPrimed) {
          this.updatePlaybackStartState("PRIMING_REQUIRED");
          return;
        }
        void this.startPlaybackFromCanonical({
          forceHardSeek: false,
          source: "phase_auto_bootstrap",
        });
        return;
      }
      void this.syncToCanonicalTime();
    }, 0);
  }

  // ---------------------------------------------------------------------------
  // Core sync, startup, reinit, refresh, and recovery state machines
  // ---------------------------------------------------------------------------

  private async syncToCanonicalTime(options?: SyncOptions): Promise<void> {
    const adapter = this.adapter;
    if (!adapter || !this.screening || this.destroyed) {
      return;
    }

    try {
      await adapter.waitUntilReady(READY_TIMEOUT_MS);
    } catch {
      if (!this.destroyed) {
        this.setStatusIfChanged("Player is not ready yet.");
      }
      return;
    }

    if (this.destroyed) {
      return;
    }

    const targetTime = this.computeTargetTimeSec();
    const currentPhase = this.phase;

    if (currentPhase === "WAITING") {
      this.playIntent = false;
      this.softCorrectionStartedAt = null;
      this.liveAlignmentDone = false;
      await this.pauseAdapterWithReason("phase_waiting");
      if (this.destroyed) {
        return;
      }
      await adapter.seekTo(0);
      if (this.destroyed) {
        return;
      }
      this.setBufferingState(false);
      this.setAutoplayBlockedState(false);
      this.clearShortProgressCheck();
      this.updatePlaybackStartState("IDLE", {
        keepStatus: true,
      });
      this.setStatusIfChanged("Waiting for stream to begin.");
      this.driftDebug = {
        ...this.driftDebug,
        targetTime,
        drift: 0,
      };
      this.publishDebugState({
        targetTime,
        drift: 0,
      });
      return;
    }

    if (currentPhase === "SILENCE") {
      this.playIntent = false;
      this.softCorrectionStartedAt = null;
      await this.pauseAdapterWithReason("phase_silence");
      if (this.destroyed) {
        return;
      }
      this.setBufferingState(false);
      this.clearShortProgressCheck();
      this.updatePlaybackStartState("IDLE", {
        keepStatus: true,
      });
      this.setStatusIfChanged("Silence interval in progress.");
      this.publishDebugState({
        targetTime,
      });
      return;
    }

    if (currentPhase === "DISCUSSION" || currentPhase === "CLOSED") {
      this.playIntent = false;
      this.softCorrectionStartedAt = null;
      await this.pauseAdapterWithReason(
        currentPhase === "DISCUSSION" ? "phase_discussion" : "phase_closed",
      );
      if (this.destroyed) {
        return;
      }
      this.setBufferingState(false);
      this.clearShortProgressCheck();
      this.updatePlaybackStartState("IDLE", {
        keepStatus: true,
      });
      this.setStatusIfChanged(
        currentPhase === "DISCUSSION"
          ? "Discussion room is open."
          : "Screening has ended.",
      );
      this.publishDebugState({
        targetTime,
      });
      return;
    }

    if (this.requiresPriming && !this.playPrimed) {
      this.playIntent = false;
      await this.pauseAdapterWithReason("priming_required");
      if (this.destroyed) {
        return;
      }
      this.setAutoplayBlockedState(false);
      this.setBufferingState(false);
      this.clearShortProgressCheck();
      this.updatePlaybackStartState("PRIMING_REQUIRED");
      this.publishDebugState({
        targetTime,
      });
      return;
    }

    if (
      this.playbackStartState === "PRIMING_REQUIRED" ||
      this.playbackStartState === "BLOCKED_AUTOPLAY" ||
      this.playbackStartState === "DEGRADED"
    ) {
      this.publishDebugState({
        targetTime,
      });
      return;
    }

    if (
      adapter.getReadyState() < 2 ||
      adapter.isBuffering() ||
      (!adapter.isNativeHls() && !adapter.isManifestParsed())
    ) {
      if (this.shouldAllowBufferingState()) {
        this.setBufferingState(true);
        this.updatePlaybackStartState("BUFFERING");
      }
      this.publishDebugState({
        targetTime,
        readyState: adapter.getReadyState(),
        buffering: adapter.isBuffering(),
      });
      return;
    }

    const currentTime = await adapter.getCurrentTime();
    if (this.destroyed) {
      return;
    }
    const drift = currentTime - targetTime;
    const absDrift = Math.abs(drift);
    const shouldHardSeekFirstLive =
      !this.liveAlignmentDone &&
      (absDrift > INITIAL_ALIGNMENT_THRESHOLD_SEC || options?.forceHardSeek);

    if (shouldHardSeekFirstLive) {
      await adapter.seekTo(targetTime);
      this.liveAlignmentDone = true;
      this.softCorrectionStartedAt = null;
      if (this.supportsRateCorrection) {
        await adapter.setPlaybackRate(1);
      }
    } else if (!this.liveAlignmentDone) {
      this.liveAlignmentDone = true;
    } else if (absDrift > HARD_SEEK_THRESHOLD_SEC || options?.forceHardSeek) {
      this.softCorrectionStartedAt = null;
      await adapter.seekTo(targetTime);
      if (this.supportsRateCorrection) {
        await adapter.setPlaybackRate(1);
      }
    } else if (
      this.supportsRateCorrection &&
      absDrift > SOFT_CORRECTION_THRESHOLD_SEC
    ) {
      const nowMs = this.now();
      if (this.softCorrectionStartedAt === null) {
        this.softCorrectionStartedAt = nowMs;
      }

      const elapsed = nowMs - this.softCorrectionStartedAt;
      if (elapsed <= SOFT_CORRECTION_MAX_MS) {
        try {
          await adapter.setPlaybackRate(drift > 0 ? 0.97 : 1.03);
        } catch {
          this.supportsRateCorrection = false;
          this.softCorrectionStartedAt = null;
        }
      } else {
        this.softCorrectionStartedAt = null;
        await adapter.setPlaybackRate(1);
      }
    } else if (
      !this.supportsRateCorrection &&
      absDrift >= SOFT_CORRECTION_THRESHOLD_SEC
    ) {
      this.softCorrectionStartedAt = null;
      await adapter.seekTo(targetTime);
    } else if (this.supportsRateCorrection) {
      this.softCorrectionStartedAt = null;
      await adapter.setPlaybackRate(1);
    }

    if (this.destroyed) {
      return;
    }

    if (this.now() < this.livePauseCooldownUntil) {
      this.publishDebugState({
        playerTime: currentTime,
        targetTime,
        drift,
      });
      return;
    }

    if (this.playIntent) {
      try {
        await adapter.play();
      } catch (error) {
        if (this.destroyed) {
          return;
        }
        if (isAutoplayBlockedError(error)) {
          this.enterAutoplayBlockedState();
          return;
        }
        throw error;
      }
      if (this.destroyed) {
        return;
      }
      this.restoreViewerSound();
    }

    if (this.destroyed) {
      return;
    }

    this.setAutoplayBlockedState(false);
    this.setBufferingState(false);
    if (
      this.playbackStartState === "STARTING" ||
      this.playbackStartState === "CANONICAL_SEEKED" ||
      this.playbackStartState === "BUFFERING"
    ) {
      this.updatePlaybackStartState("PLAYING");
    } else {
      this.setStatusIfChanged("Live playback synchronized.");
    }
    if (this.networkRecoveryStep > 0) {
      this.networkRecoveryStep = 0;
    }
    if (this.recoveryState !== "DEGRADED") {
      this.updateRecoveryState("IDLE");
    }
    this.driftDebug = {
      playerTime: currentTime,
      targetTime,
      drift,
    };
    this.publishDebugState({
      playerTime: currentTime,
      targetTime,
      drift,
      readyState: adapter.getReadyState(),
      buffering: adapter.isBuffering(),
    });
  }

  private async startPlaybackFromCanonical(options?: {
    forceHardSeek?: boolean;
    skipOnDemandRefresh?: boolean;
    source?: StartupSource;
    materialInfoChanged?: boolean;
  }): Promise<void> {
    const adapter = this.adapter;
    const activeScreening = this.screening;
    const video = this.videoElement;
    if (!adapter || !activeScreening || !video || this.destroyed) {
      return;
    }
    if (this.phase !== "LIVE") {
      return;
    }
    const source = options?.source ?? "phase_auto_bootstrap";

    const ownsStartupStatus = this.operationOwner === "none";
    if (ownsStartupStatus) {
      this.operationOwner = "startup";
      this.setStatusForOwner("startup");
      this.publishDebugState({
        operationOwner: "startup",
      });
    }

    let attemptId = 0;
    try {
      if (source !== "gesture" && this.requiresPriming && !this.playPrimed) {
        this.markStartupSuppressedReason("priming_required");
        this.playIntent = false;
        this.updatePlaybackStartState("PRIMING_REQUIRED");
        this.stopDriftLoop();
        await this.pauseAdapterWithReason("startup_suppressed_priming_required");
        this.publishDebugState({
          playbackStartState: "PRIMING_REQUIRED",
          playIntentActive: false,
        });
        return;
      }

      const activeRunId = this.activeStartupAttempt;
      if (
        source !== "gesture" &&
        activeRunId !== 0 &&
        this.runEndedReason === null
      ) {
        const activeSource = this.activeStartupSource ?? "phase_auto_bootstrap";
        const incomingPriority = STARTUP_SOURCE_PRIORITY[source];
        const activePriority = STARTUP_SOURCE_PRIORITY[activeSource];
        const equivalentRunAlreadyActive =
          this.activeStartupRoom === this.room &&
          incomingPriority <= activePriority &&
          !options?.materialInfoChanged;
        if (equivalentRunAlreadyActive) {
          this.markStartupSuppressedReason("already_active_run");
          return;
        }
      }

      this.markStartupSuppressedReason(null);
      this.playIntent = true;
      this.setAutoplayBlockedState(false);
      this.setBufferingState(false);
      this.clearShortProgressCheck();

      const startupNow = this.now();
      const startupAuthRecentlyFailed =
        this.lastAuthErrorAtMs > 0 &&
        startupNow - this.lastAuthErrorAtMs <= AUTH_RECENT_WINDOW_MS;
      const startupTokenExpiry = this.tokenExpiresAtUnixMs;
      const startupMsUntilExpiry =
        startupTokenExpiry === null
          ? Number.POSITIVE_INFINITY
          : startupTokenExpiry - (startupNow + this.serverOffsetMs);
      const shouldRunStartupRefresh =
        startupAuthRecentlyFailed ||
        startupMsUntilExpiry <= STARTUP_ON_DEMAND_REFRESH_THRESHOLD_MS;
      const startupFromGesture = source === "gesture";
      const startupTokenExpired = startupMsUntilExpiry <= 0;

      if (
        this.phase === "LIVE" &&
        !options?.skipOnDemandRefresh &&
        shouldRunStartupRefresh
      ) {
        if (startupFromGesture && !startupTokenExpired) {
          this.markPendingReinit("token_refresh");
          this.publishDebugState();
        } else {
          const didRefresh = await this.runSerializedReinit(
            "token_refresh",
            async () => {
              this.updateRecoveryState("RECOVERING");
              const refreshed = (await this.onBootstrapRefresh?.()) ?? null;
              if (this.destroyed) {
                return;
              }
              const refreshedUrl =
                refreshed?.finalManifestUrl ?? this.finalManifestUrl;
              if (refreshed?.tokenExpiresAtUnixMs) {
                this.tokenExpiresAtUnixMs = refreshed.tokenExpiresAtUnixMs;
                this.reconcilePreemptiveRefreshTimer();
              }
              if (!refreshedUrl) {
                throw new Error("Missing refreshed manifest URL.");
              }
              await this.reinitializeWithUrl(refreshedUrl, {
                readyTimeoutMs: RECOVERY_READY_TIMEOUT_MS,
                startupSource: "reinit_token_refresh",
              });
            },
          );
          if (!didRefresh || this.destroyed) {
            return;
          }
          this.updateRecoveryState("IDLE");
          return;
        }
      }

      attemptId = this.beginStartupAttempt(source);
      this.updatePlaybackStartState("STARTING");

      await adapter.waitUntilReady(READY_TIMEOUT_MS);
      if (!this.isStartupAttemptActive(attemptId)) {
        return;
      }

      const targetTime = this.computeTargetTimeSec();
      await adapter.seekTo(targetTime);
      await this.waitForSeekSettled(attemptId, targetTime);
      if (!this.isStartupAttemptActive(attemptId)) {
        return;
      }

      this.liveAlignmentDone = true;
      this.updatePlaybackStartState("CANONICAL_SEEKED");

      this.muteForStart(video);

      this.markPlayAttemptStart(attemptId);
      this.updateLastPlayAttempt("attempted");
      try {
        await adapter.play();
        this.updateLastPlayAttempt("video_play_ok");
        // Not tied to the attempt: a film that is already moving can end its
        // attempt as "progress_reached" before play() reports back.
        if (!this.destroyed) {
          this.restoreViewerSound();
        }
      } catch (playError) {
        if (!this.isStartupAttemptActive(attemptId)) {
          return;
        }
        this.updateLastPlayAttempt(toFailedPlayAttempt(playError));
        if (
          playError instanceof Error &&
          playError.name === "AbortError" &&
          attemptId !== 0
        ) {
          const wasPausedByKnownReason =
            this.playAttemptStartAtMs !== null &&
            this.lastPauseAtMs !== null &&
            this.lastPauseAtMs >= this.playAttemptStartAtMs;
          if (wasPausedByKnownReason) {
            const pauseReason = this.lastPauseReason ?? "unknown";
            this.endStartupAttempt(
              attemptId,
              "aborted_other",
              `aborted_by_pause_reason:${pauseReason}`,
            );
          } else {
            this.endStartupAttempt(
              attemptId,
              "aborted_other",
              "unknown_abort",
            );
          }
          return;
        }
        throw playError;
      }

      if (!this.isStartupAttemptActive(attemptId)) {
        return;
      }

      this.setAutoplayBlockedState(false);
      this.updatePlaybackStartState("PLAYING");
      this.lastResyncAt = this.now();
      this.startupPlayingSince = this.now();
      this.realignmentsAfterBuffering = 0;
      const playerNow = await adapter.getCurrentTime();
      if (!this.isStartupAttemptActive(attemptId)) {
        return;
      }
      this.scheduleShortProgressCheck(attemptId, playerNow);
      this.publishDebugState({
        playerTime: playerNow,
        targetTime,
        drift: playerNow - targetTime,
        lastResyncAt: this.lastResyncAt,
        playbackStartState: "PLAYING",
        autoplayBlocked: false,
        playIntentActive: true,
      });
      this.maybeMarkStartupProgressReached(attemptId, playerNow, video.paused);

      await this.syncToCanonicalTime({
        forceHardSeek: options?.forceHardSeek,
      });
    } catch (error) {
      if (attemptId !== 0 && !this.isStartupAttemptActive(attemptId)) {
        return;
      }

      if (isAutoplayBlockedError(error)) {
        this.enterAutoplayBlockedState();
        return;
      }

      if (isAuthSuspectedError(error)) {
        this.lastAuthErrorAtMs = this.now();
      }

      if (
        attemptId !== 0 &&
        error instanceof Error &&
        error.name === "AbortError"
      ) {
        const wasPausedByKnownReason =
          this.playAttemptStartAtMs !== null &&
          this.lastPauseAtMs !== null &&
          this.lastPauseAtMs >= this.playAttemptStartAtMs;
        if (wasPausedByKnownReason) {
          const pauseReason = this.lastPauseReason ?? "unknown";
          this.endStartupAttempt(
            attemptId,
            "aborted_other",
            `aborted_by_pause_reason:${pauseReason}`,
          );
        } else {
          this.endStartupAttempt(attemptId, "aborted_other", "unknown_abort");
        }
        return;
      }

      if (attemptId !== 0) {
        this.endStartupAttempt(attemptId, "play_failed");
      }
      throw error;
    } finally {
      if (ownsStartupStatus && this.operationOwner === "startup") {
        this.operationOwner = "none";
        if (!this.destroyed) {
          this.publishDebugState({
            operationOwner: "none",
          });
          this.reconcilePrimingNormalization();
        }
      }
    }
  }

  private async reinitializeWithUrl(
    nextManifestUrl: string,
    options?: {
      readyTimeoutMs?: number;
      startupSource?: StartupSource;
    },
  ): Promise<void> {
    const adapter = this.adapter;
    const videoElement = this.videoElement;
    if (!adapter || !videoElement) {
      throw new Error("Playback adapter is unavailable.");
    }

    this.invalidateStartupAttempt({
      runEndedReason: "handoff_to_recovery",
    });
    this.stopDriftLoop();
    this.setIsPlayerReady(false);
    this.clearShortProgressCheck();
    this.finalManifestUrl = nextManifestUrl;
    this.skipEffectInitUrl = nextManifestUrl;
    this.activeInitKey = this.computeInitKey(nextManifestUrl);
    await adapter.initialize(videoElement, nextManifestUrl);
    if (this.destroyed) {
      return;
    }
    await adapter.waitUntilReady(
      options?.readyTimeoutMs ?? RECOVERY_READY_TIMEOUT_MS,
    );
    if (this.destroyed) {
      return;
    }
    this.setIsPlayerReady(true);
    this.setReadyState(adapter.getReadyState());
    this.syncSubtitleSuppression();
    this.liveAlignmentDone = false;
    this.lastResyncAt = this.now();
    if (this.phase === "LIVE") {
      if (this.requiresPriming && !this.playPrimed) {
        this.updatePlaybackStartState("PRIMING_REQUIRED");
        this.publishDebugState({
          playbackStartState: "PRIMING_REQUIRED",
          playIntentActive: false,
        });
        return;
      }
      await this.startPlaybackFromCanonical({
        forceHardSeek: true,
        skipOnDemandRefresh: true,
        source: options?.startupSource ?? "reinit_token_refresh",
        materialInfoChanged: true,
      });
    } else {
      await this.syncToCanonicalTime({
        forceHardSeek: true,
      });
    }
    if (!this.destroyed) {
      this.publishDebugState({
        lastResyncAt: this.lastResyncAt,
      });
    }
  }

  private async runPreemptiveRefresh(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    if (!this.isRefreshEligibleForLivePlayback()) {
      this.markPendingReinit("token_refresh");
      this.publishDebugState();
      return;
    }
    if (this.recoveryState === "DEGRADED") {
      this.clearPendingReinit();
      this.publishDebugState();
      return;
    }
    if (this.reinitLock || this.gestureTapInFlight) {
      this.markPendingReinit("token_refresh");
      this.publishDebugState();
      return;
    }

    const now = this.now();
    if (now - this.lastTokenRefreshAt < TOKEN_REFRESH_COOLDOWN_MS) {
      return;
    }
    this.lastTokenRefreshAt = now;

    try {
      const didRun = await this.runSerializedReinit(
        "token_refresh",
        async () => {
          this.updateRecoveryState("RECOVERING");
          const refreshed = (await this.onBootstrapRefresh?.()) ?? null;
          if (this.destroyed) {
            return;
          }
          const refreshedUrl =
            refreshed?.finalManifestUrl ?? this.finalManifestUrl;
          if (refreshed?.tokenExpiresAtUnixMs) {
            this.tokenExpiresAtUnixMs = refreshed.tokenExpiresAtUnixMs;
            this.reconcilePreemptiveRefreshTimer();
          }
          if (!refreshedUrl) {
            throw new Error("Missing refreshed manifest URL.");
          }
          await this.reinitializeWithUrl(refreshedUrl, {
            readyTimeoutMs: RECOVERY_READY_TIMEOUT_MS,
            startupSource: "reinit_token_refresh",
          });
        },
      );

      if (!didRun || this.destroyed) {
        return;
      }

      this.updateRecoveryState("IDLE");
      this.setStatusIfChanged("Live playback synchronized.");
    } catch (error) {
      if (this.destroyed) {
        return;
      }
      if (isAuthSuspectedError(error)) {
        this.lastAuthErrorAtMs = this.now();
      }
      console.error(error);
      void this.attemptRecovery("AUTH_SUSPECTED");
    }
  }

  private enterDegradedState(
    errorClass: HlsRecoveryErrorClass,
    message: string,
  ): void {
    this.playIntent = false;
    this.setAutoplayBlockedState(false);
    this.updateLastErrorClass(errorClass);
    this.updateRecoveryState("DEGRADED");
    this.updatePlaybackStartState("DEGRADED", {
      keepStatus: true,
    });
    this.setStatusIfChanged(message);
    this.clearShortProgressCheck();
    this.stopDriftLoop();
  }

  private async recoverNetworkOrParse(): Promise<boolean> {
    const currentUrl = this.finalManifestUrl;
    if (!currentUrl) {
      this.enterDegradedState(
        "NETWORK_OR_PARSE",
        "Playback issue - Retry to reconnect stream.",
      );
      return false;
    }

    if (this.networkRecoveryStep === 0) {
      this.networkRecoveryStep = 1;
      const didRun = await this.runSerializedReinit("recovery", async () => {
        await this.reinitializeWithUrl(currentUrl, {
          readyTimeoutMs: RECOVERY_READY_TIMEOUT_MS,
          startupSource: "recovery_retry",
        });
      });
      if (!didRun) {
        return true;
      }
      return true;
    }

    if (this.networkRecoveryStep === 1) {
      this.networkRecoveryStep = 2;
      const didRun = await this.runSerializedReinit("recovery", async () => {
        const refreshed = (await this.onBootstrapRefresh?.()) ?? null;
        if (this.destroyed) {
          return;
        }
        const refreshedUrl = refreshed?.finalManifestUrl ?? currentUrl;
        if (refreshed?.tokenExpiresAtUnixMs) {
          this.tokenExpiresAtUnixMs = refreshed.tokenExpiresAtUnixMs;
          this.reconcilePreemptiveRefreshTimer();
        }
        if (!refreshedUrl) {
          throw new Error("Missing refreshed manifest URL.");
        }
        await this.reinitializeWithUrl(refreshedUrl, {
          readyTimeoutMs: RECOVERY_READY_TIMEOUT_MS,
          startupSource: "recovery_retry",
        });
      });
      if (!didRun) {
        return true;
      }
      return true;
    }

    this.enterDegradedState(
      "NETWORK_OR_PARSE",
      "Playback issue - Retry to reconnect stream.",
    );
    return false;
  }

  private async attemptRecovery(
    errorClass: HlsRecoveryErrorClass,
  ): Promise<void> {
    if (
      this.destroyed ||
      this.recoveryInFlight ||
      this.recoveryState === "DEGRADED"
    ) {
      return;
    }

    this.recoveryInFlight = true;
    this.updateRecoveryState("RECOVERING");
    this.updateLastErrorClass(errorClass);

    try {
      if (errorClass === "AUTH_SUSPECTED") {
        const now = this.now();
        this.authRecoveryAttempts = this.authRecoveryAttempts.filter(
          (ts) => now - ts <= AUTH_RECOVERY_WINDOW_MS,
        );
        if (this.authRecoveryAttempts.length >= AUTH_RECOVERY_MAX_ATTEMPTS) {
          this.enterDegradedState(
            "AUTH_SUSPECTED",
            "Playback issue - Retry to refresh access.",
          );
          return;
        }

        const attemptIndex = this.authRecoveryAttempts.length;
        this.authRecoveryAttempts.push(now);
        const backoffMs = attemptIndex === 0 ? 1000 : 2000;
        await this.delay(backoffMs);
        if (this.destroyed) {
          return;
        }

        const didRun = await this.runSerializedReinit("recovery", async () => {
          const refreshed = (await this.onBootstrapRefresh?.()) ?? null;
          if (this.destroyed) {
            return;
          }
          const nextUrl = refreshed?.finalManifestUrl ?? this.finalManifestUrl;
          if (refreshed?.tokenExpiresAtUnixMs) {
            this.tokenExpiresAtUnixMs = refreshed.tokenExpiresAtUnixMs;
            this.reconcilePreemptiveRefreshTimer();
          }
          if (!nextUrl) {
            throw new Error("Missing refreshed manifest URL.");
          }

          await this.reinitializeWithUrl(nextUrl, {
            readyTimeoutMs: RECOVERY_READY_TIMEOUT_MS,
            startupSource: "recovery_retry",
          });
        });
        if (!didRun || this.destroyed) {
          return;
        }
        this.networkRecoveryStep = 0;
        this.setStatusIfChanged("Stream recovered.");
        this.updateRecoveryState("IDLE");
        return;
      }

      if (errorClass === "MEDIA_STALL") {
        const adapter = this.adapter;
        if (adapter) {
          try {
            await this.pauseAdapterWithReason("media_stall_recovery");
            if (this.destroyed) {
              return;
            }
            await adapter.play();
            if (this.destroyed) {
              return;
            }
            await this.syncToCanonicalTime({
              forceHardSeek: true,
            });
          } catch {
            // Escalate to network recovery path below.
          }
        }

        if (this.destroyed) {
          return;
        }

        if (this.now() - this.lastProgressAt < NO_PROGRESS_WATCHDOG_MS / 2) {
          this.setStatusIfChanged("Stream recovered.");
          this.updateRecoveryState("IDLE");
          return;
        }
      }

      const recovered = await this.recoverNetworkOrParse();
      if (recovered && !this.destroyed) {
        this.setStatusIfChanged("Stream recovered.");
        this.updateRecoveryState("IDLE");
      }
    } catch (error) {
      if (this.destroyed) {
        return;
      }
      if (isAuthSuspectedError(error)) {
        this.lastAuthErrorAtMs = this.now();
      }
      console.error(error);
      const nextClass =
        errorClass === "AUTH_SUSPECTED" || isAuthSuspectedError(error)
          ? "AUTH_SUSPECTED"
          : "NETWORK_OR_PARSE";
      this.updateLastErrorClass(nextClass);
      const recovered = await this.recoverNetworkOrParse();
      if (recovered && !this.destroyed) {
        this.updateRecoveryState("IDLE");
        this.setStatusIfChanged("Stream recovered.");
      }
    } finally {
      this.recoveryInFlight = false;
      if (!this.destroyed) {
        this.publishDebugState();
        this.drainPendingReinit();
      }
    }
  }

  private async recoverFromPlaybackFailure(
    error: HlsFatalError,
  ): Promise<void> {
    if (this.destroyed) {
      return;
    }

    const currentPhase = this.phase;
    if (currentPhase !== "LIVE") {
      this.playIntent = false;
      this.setAutoplayBlockedState(false);
      this.updatePlaybackStartState("IDLE", {
        keepStatus: true,
      });
      if (currentPhase === "WAITING") {
        this.setStatusIfChanged("Waiting for stream to begin.");
      } else if (currentPhase === "SILENCE") {
        this.setStatusIfChanged("Silence interval in progress.");
      } else if (currentPhase === "DISCUSSION") {
        this.setStatusIfChanged("Discussion room is open.");
      } else {
        this.setStatusIfChanged("Screening has ended.");
      }
      return;
    }

    const errorClass = classifyFatalError(error);
    if (errorClass === "AUTH_SUSPECTED") {
      this.lastAuthErrorAtMs = this.now();
    }
    await this.attemptRecovery(errorClass);
  }

  // ---------------------------------------------------------------------------
  // Adapter initialization & video DOM event bindings
  // ---------------------------------------------------------------------------

  private computeInitKey(manifestUrl: string | null): string {
    return [
      this.room,
      this.screening?.roomSlug ?? "",
      this.screening?.videoProvider ?? "",
      this.hasAccess ? "1" : "0",
      manifestUrl ?? "",
      String(this.videoElementMountId),
    ].join("|");
  }

  private teardownActiveAdapterInit(): void {
    if (!this.hasActiveAdapterInit) {
      return;
    }
    this.initGeneration += 1;
    this.hasActiveAdapterInit = false;
    this.activeInitKey = null;
    this.invalidateStartupAttempt();
    this.clearShortProgressCheck();
    this.stopDriftLoop();
    this.setIsPlayerReady(false);
    if (this.adapter) {
      void this.adapter.destroy();
    }
  }

  private reconcileAdapterInitialization(): void {
    if (this.destroyed) {
      return;
    }

    if (
      !this.hasAccess ||
      !this.screening ||
      this.screening.videoProvider !== "hls"
    ) {
      this.teardownActiveAdapterInit();
      this.stopDriftLoop();
      return;
    }

    if (!this.finalManifestUrl) {
      this.teardownActiveAdapterInit();
      this.setStatusIfChanged(
        this.playbackConfigError ?? "Signed HLS stream is unavailable.",
      );
      this.stopDriftLoop();
      return;
    }

    const videoElement = this.videoElement;
    if (!videoElement) {
      this.teardownActiveAdapterInit();
      return;
    }

    if (
      this.skipEffectInitUrl &&
      this.finalManifestUrl === this.skipEffectInitUrl
    ) {
      this.skipEffectInitUrl = null;
      this.activeInitKey = this.computeInitKey(this.finalManifestUrl);
      return;
    }

    const nextKey = this.computeInitKey(this.finalManifestUrl);
    if (this.hasActiveAdapterInit && this.activeInitKey === nextKey) {
      return;
    }

    this.teardownActiveAdapterInit();

    const manifestUrl = this.finalManifestUrl;
    const generation = ++this.initGeneration;
    this.hasActiveAdapterInit = true;
    this.activeInitKey = nextKey;

    const adapter = this.adapter ?? this.createAdapter();
    this.adapter = adapter;
    adapter.setFatalListener((error) => {
      void this.recoverFromPlaybackFailure(error);
    });
    adapter.setSubtitleTrackListener(() => {
      if (this.destroyed) {
        return;
      }
      const nextHasTrack = adapter.hasSubtitleTrack();
      if (this.hasSubtitleTrack !== nextHasTrack) {
        this.hasSubtitleTrack = nextHasTrack;
        this.emitUiChange();
      }
      if (
        typeof window !== "undefined" &&
        this.exposeE2EProbe &&
        window.__HLS_E2E_PROBE__
      ) {
        window.__HLS_E2E_PROBE__.hasSubtitleTrack = nextHasTrack;
      }
    });

    const isCancelled = () =>
      this.destroyed || this.initGeneration !== generation;

    const initialize = async () => {
      try {
        this.updateRecoveryState("IDLE");
        this.setAutoplayBlockedState(false);
        this.updatePlaybackStartState("IDLE");
        this.clearShortProgressCheck();
        this.invalidateStartupAttempt();
        this.playIntent = false;
        this.setIsPlayerReady(false);
        this.setStatusIfChanged("Loading stream...");
        await adapter.initialize(videoElement, manifestUrl);
        if (isCancelled()) {
          return;
        }
        await adapter.waitUntilReady(READY_TIMEOUT_MS);
        if (isCancelled()) {
          return;
        }
        this.setIsPlayerReady(true);
        this.setReadyState(adapter.getReadyState());
        this.syncSubtitleSuppression();
        this.setStatusIfChanged("HLS stream ready.");
        this.networkRecoveryStep = 0;
        if (this.phase === "LIVE") {
          this.authRecoveryAttempts = [];
          if (this.requiresPriming && !this.playPrimed) {
            this.updatePlaybackStartState("PRIMING_REQUIRED");
            return;
          }
          await this.startPlaybackFromCanonical({
            forceHardSeek: true,
            source: "phase_auto_bootstrap",
          });
          return;
        }
        await this.syncToCanonicalTime({
          forceHardSeek: true,
        });
      } catch (error) {
        console.error(error);
        if (!isCancelled()) {
          const message =
            error instanceof Error ? error.message.toLowerCase() : "";
          const unsupportedPlayback = /not supported on this browser/i.test(
            message,
          );
          const errorClass: HlsRecoveryErrorClass =
            message.includes("403") || message.includes("401")
              ? "AUTH_SUSPECTED"
              : "NETWORK_OR_PARSE";
          if (errorClass === "AUTH_SUSPECTED") {
            this.lastAuthErrorAtMs = this.now();
          }
          this.updateLastErrorClass(errorClass);
          if (unsupportedPlayback) {
            this.updateRecoveryState("DEGRADED");
            this.updatePlaybackStartState("DEGRADED");
            this.setStatusIfChanged(
              "HLS playback is not supported on this browser.",
            );
            this.publishDebugState();
            return;
          }
          this.updatePlaybackStartState("IDLE", {
            keepStatus: true,
          });
          if (this.phase === "LIVE") {
            void this.attemptRecovery(errorClass);
          } else {
            this.setStatusIfChanged("Unable to initialize HLS stream.");
          }
        }
      }
    };

    void initialize();
  }

  private attachVideoEventListeners(video: HTMLVideoElement): void {
    if (typeof video.setAttribute === "function") {
      video.setAttribute("playsinline", "true");
      video.setAttribute("webkit-playsinline", "true");
    }

    const onTimeUpdate = () => {
      if (this.destroyed) {
        return;
      }
      const nextTime = video.currentTime || 0;
      if (nextTime > this.lastKnownCurrentTime + 0.05) {
        this.lastProgressAt = this.now();
        this.lastKnownCurrentTime = nextTime;
      }
      const activeRunId = this.activeStartupAttempt;
      if (activeRunId !== 0 && this.startupWindowRunId === activeRunId) {
        this.maybeMarkStartupProgressReached(
          activeRunId,
          nextTime,
          video.paused,
        );
      }
      let uiChanged = false;
      if (Math.abs(this.playerTime - nextTime) >= 0.05) {
        this.playerTime = nextTime;
        uiChanged = true;
      }
      const nextDuration = video.duration || 0;
      if (Math.abs(this.playerDuration - nextDuration) >= 0.1) {
        this.playerDuration = nextDuration;
        uiChanged = true;
      }
      if (uiChanged) {
        this.emitUiChange();
      }
    };

    const onPlay = () => {
      if (this.destroyed) {
        return;
      }
      this.isPlaying = true;
      this.emitUiChange();
      this.lastProgressAt = this.now();
      const activeRunId = this.activeStartupAttempt;
      if (activeRunId !== 0 && this.startupWindowRunId === activeRunId) {
        this.playingObservedInRun = activeRunId;
        this.maybeMarkStartupProgressReached(
          activeRunId,
          video.currentTime || 0,
          false,
        );
      }
      if (
        this.playbackStartState === "BLOCKED_AUTOPLAY" &&
        this.phase === "LIVE" &&
        !this.gestureTapInFlight &&
        !video.paused
      ) {
        // Started without the doors, e.g. with the play button of the phone's
        // own full-screen player. It still has to catch up with the room.
        void this.startPlaybackFromCanonical({
          forceHardSeek: true,
          source: "resume",
        });
      }
    };

    const onPause = () => {
      if (this.destroyed) {
        return;
      }
      this.isPlaying = false;
      this.emitUiChange();
      if (this.phase !== "LIVE" || !this.playIntent) {
        return;
      }

      if (this.now() < this.livePauseCooldownUntil) {
        return;
      }

      this.livePauseCooldownUntil = this.now() + LIVE_PAUSE_RESUME_COOLDOWN_MS;
      this.setStatusIfChanged("Live playback resumes automatically.");
      this.clearLivePauseResumeTimer();
      this.livePauseResumeTimer = this.setTimeoutFn(() => {
        this.livePauseResumeTimer = null;
        if (
          this.destroyed ||
          this.phase !== "LIVE" ||
          !this.playIntent ||
          !video.paused
        ) {
          return;
        }
        if (this.requiresPriming && !this.playPrimed) {
          return;
        }
        void this.startPlaybackFromCanonical({
          forceHardSeek: false,
          source: "resume",
        });
      }, LIVE_PAUSE_RESUME_COOLDOWN_MS);
    };

    const onVolumeChange = () => {
      if (this.destroyed) {
        return;
      }
      if (!video.muted) {
        this.forcedMute = null;
      }
      if (this.forcedMute === null) {
        // Also covers the phone's own full-screen player and its mute button.
        this.viewerMuted = Boolean(video.muted);
      }
      this.syncMutedState(video);
      this.volume = typeof video.volume === "number" ? video.volume : 1;
      this.emitUiChange();
    };

    const onReadyStateEvent = () => {
      if (this.destroyed) {
        return;
      }
      this.setReadyState(video.readyState);
    };

    const onWaiting = () => {
      if (this.destroyed || !this.shouldAllowBufferingState()) {
        return;
      }
      this.setBufferingState(true);
      this.updatePlaybackStartState("BUFFERING");
      this.stopDriftLoop();
    };

    const onStalled = () => {
      if (!isStallHarmless(video)) {
        onWaiting();
      }
    };

    const onRecovered = () => {
      if (this.destroyed || !this.buffering) {
        return;
      }
      this.setBufferingState(false);
      if (this.phase === "LIVE") {
        if (this.playIntent) {
          this.updatePlaybackStartState("PLAYING");
        }
        // Align as closely as at the start, but only a few times in a row: a
        // seek makes the browser report "waiting" and then "playing" again, so
        // seeking here every time would repeat without end.
        if (
          this.realignmentsAfterBuffering < MAX_REALIGNMENTS_AFTER_BUFFERING
        ) {
          this.realignmentsAfterBuffering += 1;
          this.liveAlignmentDone = false;
        }
        void this.syncToCanonicalTime();
        return;
      }
      if (this.phase === "WAITING") {
        this.setStatusIfChanged("Waiting for stream to begin.");
      }
    };

    const onError = () => {
      if (this.destroyed) {
        return;
      }
      void this.recoverFromPlaybackFailure({
        isForbidden: false,
      });
    };

    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("volumechange", onVolumeChange);
    video.addEventListener("loadedmetadata", onReadyStateEvent);
    video.addEventListener("canplay", onReadyStateEvent);
    video.addEventListener("playing", onReadyStateEvent);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("stalled", onStalled);
    video.addEventListener("canplay", onRecovered);
    video.addEventListener("playing", onRecovered);
    video.addEventListener("error", onError);

    this.videoEventHandlers = {
      onTimeUpdate,
      onPlay,
      onPause,
      onVolumeChange,
      onReadyStateEvent,
      onWaiting,
      onStalled,
      onRecovered,
      onError,
    };
  }

  private detachVideoEventListeners(): void {
    this.clearLivePauseResumeTimer();
    const video = this.videoElement;
    const handlers = this.videoEventHandlers;
    if (!video || !handlers) {
      this.videoEventHandlers = null;
      return;
    }

    video.removeEventListener("timeupdate", handlers.onTimeUpdate);
    video.removeEventListener("play", handlers.onPlay);
    video.removeEventListener("pause", handlers.onPause);
    video.removeEventListener("volumechange", handlers.onVolumeChange);
    video.removeEventListener("loadedmetadata", handlers.onReadyStateEvent);
    video.removeEventListener("canplay", handlers.onReadyStateEvent);
    video.removeEventListener("playing", handlers.onReadyStateEvent);
    video.removeEventListener("waiting", handlers.onWaiting);
    video.removeEventListener("stalled", handlers.onStalled);
    video.removeEventListener("canplay", handlers.onRecovered);
    video.removeEventListener("playing", handlers.onRecovered);
    video.removeEventListener("error", handlers.onError);

    this.videoEventHandlers = null;
  }
}
