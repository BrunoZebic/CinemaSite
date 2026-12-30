import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { VideoSyncDebugState } from "../../../components/Video/types";
import type {
  RoomBootstrap,
  ScreeningConfig,
} from "../../../lib/premiere/types";
import {
  HlsPlaybackAdapter,
  type HlsAdapterLifecycleDebug,
  type HlsFatalError,
  type HlsReadinessStage,
} from "../../../lib/video/hlsAdapterCore";
import type {
  HlsCoordinatorInputs,
  HlsE2EProbeState,
  HlsPlaybackAdapterLike,
} from "../../../lib/video/hlsCoordinatorTypes";
import type { HlsPlaybackEngine } from "../../../lib/video/hlsEngineSelection";
import { HlsPlaybackCoordinator } from "../../../lib/video/hlsPlaybackCoordinator";
import {
  deriveFooterDisplayState,
  footerDisplayStateToText,
} from "../../../lib/video/hlsPresentationState";
import {
  FAKE_HLS_EVENTS,
  FakeVideoElement,
  createFakeHlsRuntime,
} from "./support/hlsAdapterFakes";

class TestVideoElement extends FakeVideoElement {
  muted = false;
  volume = 1;
  duration = 600;
  readonly attributes = new Map<string, string>();

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
}

class ControllableFakeAdapter implements HlsPlaybackAdapterLike {
  fatalListener: ((error: HlsFatalError) => void) | null = null;
  subtitleTrackListener: (() => void) | null = null;

  hasSubtitle = false;
  subtitleEnabled = true;
  subtitleEnabledCalls: boolean[] = [];
  readinessStage: HlsReadinessStage = "INIT";
  nativeHls = false;
  manifestParsed = true;
  engine: HlsPlaybackEngine = "hls.js";
  nativeMetadataLoaded = false;
  buffering = false;
  readyState = 4;

  initializeCalls: string[] = [];
  playCalls = 0;
  pauseCalls = 0;
  seekCalls: number[] = [];
  destroyCalls = 0;
  currentTime = 0;
  video: TestVideoElement | null = null;

  concurrentInitializes = 0;
  maxConcurrentInitializes = 0;
  initializeGate: (() => Promise<void>) | null = null;
  waitUntilReadyGate: (() => Promise<void>) | null = null;
  playGate: (() => Promise<void>) | null = null;

  private hlsInstanceId = 0;
  private attachCount = 0;
  private detachCount = 0;
  private srcSetCount = 0;
  private loadCalledCount = 0;
  private adapterGenerationId = 0;

  setFatalListener(listener: ((error: HlsFatalError) => void) | null): void {
    this.fatalListener = listener;
  }

  setSubtitleTrackListener(cb: (() => void) | null): void {
    this.subtitleTrackListener = cb;
  }

  hasSubtitleTrack(): boolean {
    return this.hasSubtitle;
  }

  setSubtitleEnabled(enabled: boolean): void {
    this.subtitleEnabled = enabled;
    this.subtitleEnabledCalls.push(enabled);
  }

  getReadinessStage(): HlsReadinessStage {
    return this.readinessStage;
  }

  isNativeHls(): boolean {
    return this.nativeHls;
  }

  isManifestParsed(): boolean {
    return this.manifestParsed;
  }

  getPlaybackEngine(): HlsPlaybackEngine {
    return this.engine;
  }

  isNativeMetadataLoaded(): boolean {
    return this.nativeMetadataLoaded;
  }

  isBuffering(): boolean {
    return this.buffering;
  }

  getReadyState(): number {
    return this.readyState;
  }

  getLifecycleDebug(): HlsAdapterLifecycleDebug {
    return {
      hlsInstanceId: this.hlsInstanceId,
      attachCount: this.attachCount,
      detachCount: this.detachCount,
      srcSetCount: this.srcSetCount,
      loadCalledCount: this.loadCalledCount,
      adapterGenerationId: this.adapterGenerationId,
    };
  }

  async initialize(
    video: HTMLVideoElement,
    manifestUrl: string,
  ): Promise<void> {
    this.concurrentInitializes += 1;
    if (this.concurrentInitializes > this.maxConcurrentInitializes) {
      this.maxConcurrentInitializes = this.concurrentInitializes;
    }
    this.video = video as unknown as TestVideoElement;
    this.initializeCalls.push(manifestUrl);
    this.adapterGenerationId += 1;
    this.hlsInstanceId += 1;
    this.attachCount += 1;
    this.readinessStage = "MANIFEST_LOADING";

    try {
      if (this.initializeGate) {
        await this.initializeGate();
      }
      this.readinessStage = "READY";
      this.video.readyState = this.readyState;
      this.video.setSeekableLength(1);
    } finally {
      this.concurrentInitializes -= 1;
    }
  }

  async waitUntilReady(): Promise<void> {
    if (this.waitUntilReadyGate) {
      await this.waitUntilReadyGate();
    }
    this.readinessStage = "READY";
  }

  async play(): Promise<void> {
    this.playCalls += 1;
    if (this.playGate) {
      await this.playGate();
    }
    if (this.video) {
      this.video.paused = false;
    }
  }

  async pause(): Promise<void> {
    this.pauseCalls += 1;
    if (this.video) {
      this.video.paused = true;
    }
  }

  async seekTo(seconds: number): Promise<void> {
    this.seekCalls.push(seconds);
    this.currentTime = seconds;
    if (this.video) {
      this.video.currentTime = seconds;
      this.video.emit("seeked", { currentTime: seconds });
    }
  }

  async setPlaybackRate(rate: number): Promise<void> {
    if (this.video) {
      this.video.playbackRate = rate;
    }
  }

  async getCurrentTime(): Promise<number> {
    return this.video ? this.video.currentTime : this.currentTime;
  }

  async destroy(): Promise<void> {
    this.destroyCalls += 1;
    this.detachCount += 1;
    this.readinessStage = "INIT";
  }

  triggerSubtitleTrackAvailable(available: boolean): void {
    this.hasSubtitle = available;
    this.subtitleTrackListener?.();
  }

  triggerFatalError(error: HlsFatalError): void {
    this.fatalListener?.(error);
  }
}

function makeScreening(
  premiereStartUnixMs: number,
  overrides?: Partial<ScreeningConfig>,
): ScreeningConfig {
  return {
    roomSlug: "demo",
    title: "Demo Premiere",
    premiereStartUnixMs,
    filmDurationSec: 600,
    silenceDurationSec: 120,
    discussionDurationMin: 15,
    slowModeSeconds: 0,
    maxMessageChars: 300,
    videoProvider: "hls",
    videoAssetId: "demo-asset",
    videoManifestUrl: "https://cdn.example.com/master.m3u8?token=v1",
    ...overrides,
  };
}

function makeInputs(
  nowMs: number,
  overrides?: Partial<HlsCoordinatorInputs>,
): HlsCoordinatorInputs {
  const screening =
    overrides?.screening !== undefined
      ? overrides.screening
      : makeScreening(nowMs - 30_000);
  return {
    room: "demo",
    screening,
    phase: "LIVE",
    hasAccess: true,
    serverOffsetMs: 0,
    channelStatus: "SUBSCRIBED",
    finalManifestUrl: "https://cdn.example.com/master.m3u8?token=v1",
    tokenExpiresAtUnixMs: nowMs + 600_000,
    requiresPriming: false,
    playbackConfigError: null,
    ...overrides,
  };
}

async function flushMicrotasks(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("useSyncExternalStore snapshot is referentially cached until UI state changes", () => {
  const adapter = new ControllableFakeAdapter();
  const video = new TestVideoElement();
  const coordinator = new HlsPlaybackCoordinator({
    createAdapter: () => adapter,
    exposeE2EProbe: false,
  });

  const snap1 = coordinator.getSnapshot();
  const snap2 = coordinator.getSnapshot();
  assert.strictEqual(snap1, snap2);

  let notifications = 0;
  const unsubscribe = coordinator.subscribe(() => {
    notifications += 1;
  });

  coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
  const snapAfterAttach = coordinator.getSnapshot();
  assert.strictEqual(snapAfterAttach, snap1);
  assert.equal(notifications, 0);

  coordinator.toggleMute();
  const snapAfterMute = coordinator.getSnapshot();
  assert.notStrictEqual(snapAfterMute, snap1);
  assert.equal(snapAfterMute.isMuted, true);
  assert.equal(notifications, 1);

  assert.strictEqual(coordinator.getSnapshot(), snapAfterMute);

  unsubscribe();
  coordinator.destroy();
});

test(
  "startup attempt supersession and single-owner flow avoid doubleStartSuspected churn",
  { concurrency: false },
  async (t) => {
    const baseNow = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
    t.after(() => {
      t.mock.timers.reset();
    });

    const controls = createFakeHlsRuntime({ supported: true });
    const video = new TestVideoElement();
    const debugEvents: VideoSyncDebugState[] = [];

    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => new HlsPlaybackAdapter(controls.runtime),
      exposeE2EProbe: false,
    });
    t.after(() => {
      coordinator.destroy();
    });

    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(
      makeInputs(baseNow, {
        phase: "LIVE",
        requiresPriming: false,
        onDebugStateChange: (state) => debugEvents.push(state),
      }),
    );

    await flushMicrotasks();
    assert.equal(controls.instances.length, 1);
    const hls = controls.instances[0];
    hls.emit(FAKE_HLS_EVENTS.MEDIA_ATTACHED);
    video.emit("loadedmetadata", { readyState: 2, seekableLength: 1 });
    hls.emit(FAKE_HLS_EVENTS.MANIFEST_PARSED);

    await flushMicrotasks(12);
    // Wait for seek settle poll
    t.mock.timers.tick(60);
    await flushMicrotasks(12);

    const playingDebug = coordinator.getDebugState();
    assert.equal(playingDebug.playbackStartState, "PLAYING");
    assert.equal(playingDebug.startupAttemptId, 1);
    assert.equal(playingDebug.startupRunStartedCount, 1);
    assert.equal(playingDebug.doubleStartSuspected, false);
    assert.equal(playingDebug.attachCount, 1);

    // Progress beyond 0.25s while playing closes startup window cleanly.
    video.emit("play", { paused: false, currentTime: 30.5 });
    video.emit("timeupdate", { currentTime: 30.8, paused: false });
    await flushMicrotasks();

    const completedDebug = coordinator.getDebugState();
    assert.equal(completedDebug.runEndedReason, "progress_reached");
    assert.equal(completedDebug.doubleStartSuspected, false);
    assert.equal(completedDebug.isDriftLoopActive, true);
    assert.ok(debugEvents.length > 0);

    coordinator.destroy();
  },
);

test(
  "gesture tap supersedes an in-flight lower-priority startup attempt cleanly",
  { concurrency: false },
  async (t) => {
    const baseNow = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
    t.after(() => {
      t.mock.timers.reset();
    });

    const adapter = new ControllableFakeAdapter();
    const video = new TestVideoElement();
    const waitGate = createDeferred<void>();
    let firstWait = true;
    adapter.waitUntilReadyGate = async () => {
      if (firstWait) {
        firstWait = false;
        return;
      }
      await waitGate.promise;
    };

    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => adapter,
      exposeE2EProbe: false,
    });
    t.after(() => {
      coordinator.destroy();
    });

    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(
      makeInputs(baseNow, {
        phase: "LIVE",
        requiresPriming: false,
      }),
    );

    await flushMicrotasks();
    // Run 1 (phase_auto_bootstrap) is now awaiting waitGate inside startPlaybackFromCanonical.
    assert.equal(coordinator.getDebugState().startupAttemptId, 1);
    assert.equal(coordinator.getDebugState().startupWindowRunId, 1);

    // Higher-priority gesture tap supersedes Run 1.
    let dismissed = false;
    coordinator.handleOverlayPlaybackTap(() => {
      dismissed = true;
    });
    await flushMicrotasks();

    assert.equal(dismissed, true);
    assert.equal(coordinator.getDebugState().startupAttemptId, 2);
    assert.equal(coordinator.getDebugState().startupRunAbortedCount, 1);
    assert.equal(coordinator.getDebugState().startupCalledFromGesture, true);
    assert.equal(coordinator.getDebugState().overlayTapHandledCount, 1);

    // Unblock waitGate; Run 1 sees it was superseded and bails out while Run 2 finishes.
    waitGate.resolve();
    await flushMicrotasks(12);

    const debug = coordinator.getDebugState();
    assert.equal(debug.playbackStartState, "PLAYING");
    assert.equal(debug.doubleStartSuspected, false);
    assert.equal(adapter.initializeCalls.length, 1);

    coordinator.destroy();
  },
);

test(
  "gesture priming in WAITING transitions to WAITING_PRIMED and auto-starts on LIVE",
  { concurrency: false },
  async (t) => {
    const baseNow = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
    t.after(() => {
      t.mock.timers.reset();
    });

    const adapter = new ControllableFakeAdapter();
    const video = new TestVideoElement();
    const screening = makeScreening(baseNow + 60_000);

    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => adapter,
      exposeE2EProbe: false,
    });
    t.after(() => {
      coordinator.destroy();
    });

    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(
      makeInputs(baseNow, {
        screening,
        phase: "WAITING",
        requiresPriming: true,
      }),
    );

    await flushMicrotasks(12);

    const beforeTap = coordinator.getSnapshot();
    assert.equal(beforeTap.isPrimed, false);
    assert.equal(beforeTap.playbackStartState, "PRIMING_REQUIRED");
    assert.equal(
      deriveFooterDisplayState({
        phase: "WAITING",
        recoveryState: beforeTap.recoveryState,
        playbackStartState: beforeTap.playbackStartState,
        isPrimed: beforeTap.isPrimed,
      }),
      "PRIMING_REQUIRED",
    );

    let dismissed = false;
    coordinator.handleOverlayPlaybackTap(() => {
      dismissed = true;
    });
    await flushMicrotasks(8);
    // Flush rAF fallback timer that pauses video after priming in WAITING.
    t.mock.timers.tick(0);
    await flushMicrotasks(8);

    assert.equal(dismissed, true);
    // The start was muted; once paused again the viewer's sound is back.
    assert.equal(video.muted, false);
    assert.equal(coordinator.getSnapshot().isMuted, false);
    assert.equal(video.paused, true);
    const primedSnap = coordinator.getSnapshot();
    const primedDebug = coordinator.getDebugState();
    assert.equal(primedSnap.isPrimed, true);
    assert.equal(primedSnap.playbackStartState, "IDLE");
    assert.equal(primedDebug.primedForMountId, primedDebug.videoElementMountId);
    assert.equal(primedDebug.lastPauseReason, "gesture_waiting_prime");
    assert.equal(
      deriveFooterDisplayState({
        phase: "WAITING",
        recoveryState: primedSnap.recoveryState,
        playbackStartState: primedSnap.playbackStartState,
        isPrimed: primedSnap.isPrimed,
      }),
      "WAITING_PRIMED",
    );

    // Advance time past premiere start and transition to LIVE.
    t.mock.timers.tick(65_000);
    coordinator.updateInputs(
      makeInputs(baseNow + 65_000, {
        screening,
        phase: "LIVE",
        requiresPriming: true,
      }),
    );
    t.mock.timers.tick(0);
    await flushMicrotasks(12);

    const liveSnap = coordinator.getSnapshot();
    const liveDebug = coordinator.getDebugState();
    assert.equal(liveSnap.playbackStartState, "PLAYING");
    assert.equal(liveDebug.playIntentActive, true);
    assert.equal(liveDebug.isDriftLoopActive, true);
    assert.equal(liveDebug.doubleStartSuspected, false);

    coordinator.destroy();
  },
);

test(
  "SILENCE enforces absolute precedence: pauses playback, stops drift loop, suppresses subtitles",
  { concurrency: false },
  async (t) => {
    const baseNow = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
    t.after(() => {
      t.mock.timers.reset();
    });

    const adapter = new ControllableFakeAdapter();
    const video = new TestVideoElement();
    const screening = makeScreening(baseNow - 30_000);

    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => adapter,
      exposeE2EProbe: false,
    });
    t.after(() => {
      coordinator.destroy();
    });

    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(
      makeInputs(baseNow, {
        screening,
        phase: "LIVE",
        requiresPriming: false,
      }),
    );
    await flushMicrotasks(12);

    adapter.triggerSubtitleTrackAvailable(true);
    assert.equal(coordinator.getSnapshot().hasSubtitleTrack, true);
    assert.equal(coordinator.getSnapshot().subtitlesEnabled, true);
    assert.equal(adapter.subtitleEnabled, true);
    assert.equal(coordinator.getDebugState().isDriftLoopActive, true);
    assert.equal(coordinator.getSnapshot().playbackStartState, "PLAYING");

    // Transition to SILENCE
    coordinator.updateInputs(
      makeInputs(baseNow + 600_000, {
        screening,
        phase: "SILENCE",
        requiresPriming: false,
      }),
    );

    // Synchronously stops drift loop and suppresses subtitles.
    assert.equal(coordinator.getDebugState().isDriftLoopActive, false);
    assert.equal(adapter.subtitleEnabled, false);

    // Subtitle toggles must be ignored during SILENCE.
    coordinator.toggleSubtitles();
    assert.equal(coordinator.getSnapshot().subtitlesEnabled, true);
    assert.equal(adapter.subtitleEnabled, false);

    // Phase sync pauses playback with phase_silence reason.
    t.mock.timers.tick(0);
    await flushMicrotasks(12);

    const silenceSnap = coordinator.getSnapshot();
    const silenceDebug = coordinator.getDebugState();
    assert.equal(video.paused, true);
    assert.equal(silenceDebug.lastPauseReason, "phase_silence");
    assert.equal(silenceDebug.playIntentActive, false);
    assert.equal(silenceDebug.isDriftLoopActive, false);
    assert.equal(silenceSnap.playbackStartState, "IDLE");

    const footerState = deriveFooterDisplayState({
      phase: "SILENCE",
      recoveryState: silenceSnap.recoveryState,
      playbackStartState: silenceSnap.playbackStartState,
      isPrimed: silenceSnap.isPrimed,
    });
    assert.equal(footerState, "SILENCE");
    assert.equal(
      footerDisplayStateToText(footerState),
      "Hush — letting the film linger.",
    );

    // Exiting SILENCE restores subtitle preference on the adapter.
    coordinator.updateInputs(
      makeInputs(baseNow + 720_000, {
        screening,
        phase: "DISCUSSION",
        requiresPriming: false,
      }),
    );
    assert.equal(adapter.subtitleEnabled, true);

    coordinator.destroy();
  },
);

test(
  "serialized token refresh and pending reinit draining prevent overlapping adapter attaches",
  { concurrency: false },
  async (t) => {
    const baseNow = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
    t.after(() => {
      t.mock.timers.reset();
    });

    const adapter = new ControllableFakeAdapter();
    const video = new TestVideoElement();
    const screening = makeScreening(baseNow - 30_000);

    let refreshCount = 0;
    const refreshDeferred = createDeferred<RoomBootstrap | null>();

    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => adapter,
      exposeE2EProbe: false,
    });
    t.after(() => {
      coordinator.destroy();
    });

    const makeBootstrap = (url: string, expiresAt: number): RoomBootstrap => ({
      room: "demo",
      serverNowUnixMs: baseNow,
      screening,
      phase: "LIVE",
      chatOpen: true,
      hasAccess: true,
      isHost: false,
      finalManifestUrl: url,
      tokenExpiresAtUnixMs: expiresAt,
      requiresPriming: false,
      playbackConfigError: null,
      rehearsalScrubEnabled: false,
    });

    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(
      makeInputs(baseNow, {
        screening,
        phase: "LIVE",
        requiresPriming: false,
        // Within 180s preemptive refresh window, but > 30s startup threshold.
        tokenExpiresAtUnixMs: baseNow + 120_000,
        onBootstrapRefresh: async () => {
          refreshCount += 1;
          if (refreshCount === 1) {
            return refreshDeferred.promise;
          }
          return makeBootstrap(
            `https://cdn.example.com/master.m3u8?token=v${refreshCount + 1}`,
            baseNow + 900_000,
          );
        },
      }),
    );

    await flushMicrotasks(12);
    assert.equal(coordinator.getSnapshot().playbackStartState, "PLAYING");
    assert.equal(adapter.initializeCalls.length, 1);

    // Advance 15s to trigger preemptive token refresh timer.
    t.mock.timers.tick(15_000);
    await flushMicrotasks(6);

    assert.equal(refreshCount, 1);
    assert.equal(coordinator.getDebugState().reinitLocked, true);
    assert.equal(coordinator.getDebugState().operationOwner, "token_refresh");

    // While token_refresh holds reinitLock, a fatal network error requests recovery.
    adapter.triggerFatalError({ isForbidden: false, statusCode: 503 });
    await flushMicrotasks(6);

    assert.equal(coordinator.getDebugState().pendingReinitReason, "recovery");
    assert.equal(adapter.maxConcurrentInitializes, 1);

    // Complete first refresh -> lock releases and queued recovery drains sequentially.
    refreshDeferred.resolve(
      makeBootstrap(
        "https://cdn.example.com/master.m3u8?token=v2",
        baseNow + 900_000,
      ),
    );
    await flushMicrotasks(40);

    assert.equal(adapter.maxConcurrentInitializes, 1);
    assert.equal(coordinator.getDebugState().reinitLocked, false);
    assert.equal(coordinator.getDebugState().operationOwner, "none");
    assert.equal(coordinator.getDebugState().pendingReinitReason, null);
    assert.equal(coordinator.getSnapshot().playbackStartState, "PLAYING");
    assert.equal(coordinator.getDebugState().doubleStartSuspected, false);
    assert.ok(
      adapter.initializeCalls.includes(
        "https://cdn.example.com/master.m3u8?token=v2",
      ),
    );

    coordinator.destroy();
  },
);

test(
  "AUTH_SUSPECTED recovery escalates to DEGRADED after max attempts and manual retry resets state",
  { concurrency: false },
  async (t) => {
    const baseNow = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
    t.after(() => {
      t.mock.timers.reset();
    });

    const adapter = new ControllableFakeAdapter();
    const video = new TestVideoElement();
    const screening = makeScreening(baseNow - 30_000);
    let allowRefreshSuccess = false;

    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => adapter,
      exposeE2EProbe: false,
    });
    t.after(() => {
      coordinator.destroy();
    });

    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(
      makeInputs(baseNow, {
        screening,
        phase: "LIVE",
        requiresPriming: false,
        onBootstrapRefresh: async () => {
          if (!allowRefreshSuccess) {
            return {
              room: "demo",
              serverNowUnixMs: baseNow,
              screening,
              phase: "LIVE",
              chatOpen: true,
              hasAccess: true,
              isHost: false,
              finalManifestUrl: "https://cdn.example.com/master.m3u8?token=expired",
              tokenExpiresAtUnixMs: baseNow + 600_000,
              requiresPriming: false,
              playbackConfigError: null,
              rehearsalScrubEnabled: false,
            };
          }
          return {
            room: "demo",
            serverNowUnixMs: baseNow,
            screening,
            phase: "LIVE",
            chatOpen: true,
            hasAccess: true,
            isHost: false,
            finalManifestUrl: "https://cdn.example.com/master.m3u8?token=fresh",
            tokenExpiresAtUnixMs: baseNow + 600_000,
            requiresPriming: false,
            playbackConfigError: null,
            rehearsalScrubEnabled: false,
          };
        },
      }),
    );

    await flushMicrotasks(12);
    assert.equal(coordinator.getSnapshot().playbackStartState, "PLAYING");

    // Attempt 1 (1000ms backoff)
    adapter.triggerFatalError({ isForbidden: true, statusCode: 403 });
    await flushMicrotasks(8);
    t.mock.timers.tick(1000);
    await flushMicrotasks(40);
    assert.equal(coordinator.getSnapshot().recoveryState, "IDLE");

    // Attempt 2 (2000ms backoff)
    adapter.triggerFatalError({ isForbidden: true, statusCode: 403 });
    await flushMicrotasks(8);
    t.mock.timers.tick(2000);
    await flushMicrotasks(40);
    assert.equal(coordinator.getSnapshot().recoveryState, "IDLE");

    // Attempt 3 within 30s window exceeds AUTH_RECOVERY_MAX_ATTEMPTS (2) -> DEGRADED
    adapter.triggerFatalError({ isForbidden: true, statusCode: 403 });
    await flushMicrotasks(40);

    const degradedSnap = coordinator.getSnapshot();
    const degradedDebug = coordinator.getDebugState();
    assert.equal(degradedSnap.recoveryState, "DEGRADED");
    assert.equal(degradedSnap.playbackStartState, "DEGRADED");
    assert.equal(degradedSnap.lastErrorClass, "AUTH_SUSPECTED");
    assert.equal(degradedDebug.playIntentActive, false);
    assert.equal(degradedDebug.isDriftLoopActive, false);

    // Priming normalization must NOT overwrite DEGRADED recovery state (AGENTS.md §5.3).
    coordinator.updateInputs(
      makeInputs(baseNow + 5000, {
        screening,
        phase: "LIVE",
        finalManifestUrl: "https://cdn.example.com/master.m3u8?token=expired",
        requiresPriming: true,
        onBootstrapRefresh: async () => ({
          room: "demo",
          serverNowUnixMs: baseNow + 5000,
          screening,
          phase: "LIVE",
          chatOpen: true,
          hasAccess: true,
          isHost: false,
          finalManifestUrl: "https://cdn.example.com/master.m3u8?token=fresh",
          tokenExpiresAtUnixMs: baseNow + 600_000,
          requiresPriming: false,
          playbackConfigError: null,
          rehearsalScrubEnabled: false,
        }),
      }),
    );
    assert.equal(coordinator.getSnapshot().recoveryState, "DEGRADED");
    assert.equal(coordinator.getSnapshot().playbackStartState, "DEGRADED");

    // Restore non-priming input and trigger manual recovery retry.
    allowRefreshSuccess = true;
    coordinator.updateInputs(
      makeInputs(baseNow + 6000, {
        screening,
        phase: "LIVE",
        finalManifestUrl: "https://cdn.example.com/master.m3u8?token=expired",
        requiresPriming: false,
        onBootstrapRefresh: async () => ({
          room: "demo",
          serverNowUnixMs: baseNow + 6000,
          screening,
          phase: "LIVE",
          chatOpen: true,
          hasAccess: true,
          isHost: false,
          finalManifestUrl: "https://cdn.example.com/master.m3u8?token=fresh",
          tokenExpiresAtUnixMs: baseNow + 600_000,
          requiresPriming: false,
          playbackConfigError: null,
          rehearsalScrubEnabled: false,
        }),
      }),
    );

    await coordinator.retryFromDegraded();
    await flushMicrotasks(12);

    const recoveredSnap = coordinator.getSnapshot();
    const recoveredDebug = coordinator.getDebugState();
    assert.equal(recoveredSnap.recoveryState, "IDLE");
    assert.equal(recoveredSnap.playbackStartState, "PLAYING");
    assert.equal(recoveredSnap.lastErrorClass, null);
    assert.equal(recoveredDebug.recoveryAttemptsWindow, "auth:0/2 net:0/2");
    assert.ok(
      adapter.initializeCalls.includes(
        "https://cdn.example.com/master.m3u8?token=fresh",
      ),
    );

    coordinator.destroy();
  },
);

test(
  "destroy() cleans up all timers, detaches listeners, destroys adapter, and removes window.__HLS_E2E_PROBE__",
  { concurrency: false },
  async (t) => {
    const baseNow = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });

    const originalWindow = (globalThis as { window?: unknown }).window;
    const fakeWindow: { __HLS_E2E_PROBE__?: HlsE2EProbeState } = {};
    (globalThis as { window?: unknown }).window = fakeWindow;

    t.after(() => {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
      t.mock.timers.reset();
    });

    const adapter = new ControllableFakeAdapter();
    const video = new TestVideoElement();
    const screening = makeScreening(baseNow - 30_000);

    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => adapter,
      exposeE2EProbe: true,
    });

    let subscriberCalls = 0;
    coordinator.subscribe(() => {
      subscriberCalls += 1;
    });

    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(
      makeInputs(baseNow, {
        screening,
        phase: "LIVE",
        requiresPriming: false,
        tokenExpiresAtUnixMs: baseNow + 100_000,
      }),
    );
    await flushMicrotasks(12);

    adapter.triggerSubtitleTrackAvailable(true);
    assert.ok(fakeWindow.__HLS_E2E_PROBE__);
    assert.equal(fakeWindow.__HLS_E2E_PROBE__?.hasSubtitleTrack, true);
    assert.equal(fakeWindow.__HLS_E2E_PROBE__?.playbackStartState, "PLAYING");
    assert.equal(fakeWindow.__HLS_E2E_PROBE__?.videoElementMountId, 1);

    const playCallsBeforeDestroy = adapter.playCalls;
    const seekCallsBeforeDestroy = adapter.seekCalls.length;
    const subscriberCallsBeforeDestroy = subscriberCalls;

    coordinator.destroy();

    assert.equal(fakeWindow.__HLS_E2E_PROBE__, undefined);
    assert.equal(adapter.destroyCalls, 1);
    assert.equal(adapter.fatalListener, null);
    assert.equal(adapter.subtitleTrackListener, null);

    // Advancing timers by 60s must not fire drift loop, watchdog, short progress, or refresh timers.
    t.mock.timers.tick(60_000);
    await flushMicrotasks(12);

    // Late DOM events on detached video must not mutate state or notify subscribers.
    video.emit("timeupdate", { currentTime: 99 });
    video.emit("pause", { paused: true });
    video.emit("waiting");
    video.emit("error");
    await flushMicrotasks(8);

    assert.equal(adapter.playCalls, playCallsBeforeDestroy);
    assert.equal(adapter.seekCalls.length, seekCallsBeforeDestroy);
    assert.equal(subscriberCalls, subscriberCallsBeforeDestroy);
    assert.equal(fakeWindow.__HLS_E2E_PROBE__, undefined);
  },
);

/** Notes whether the film was muted each time the coordinator pressed play. */
class SoundObservingAdapter extends ControllableFakeAdapter {
  mutedAtPlay: boolean[] = [];

  async play(): Promise<void> {
    this.mutedAtPlay.push(Boolean(this.video?.muted));
    await super.play();
  }
}

/** Behaves like a browser that pauses a film which unmutes without permission. */
class SoundRefusingVideoElement extends TestVideoElement {
  private mutedValue = false;

  constructor() {
    super();
    Object.defineProperty(this, "muted", {
      get: () => this.mutedValue,
      set: (next: boolean) => {
        if (this.mutedValue && !next) {
          this.paused = true;
        }
        this.mutedValue = next;
      },
    });
  }
}

async function enterRoomBeforeStart(
  t: TestContext,
  video: TestVideoElement = new TestVideoElement(),
) {
  const baseNow = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
  const adapter = new SoundObservingAdapter();
  const coordinator = new HlsPlaybackCoordinator({
    createAdapter: () => adapter,
    exposeE2EProbe: false,
  });
  t.after(() => {
    coordinator.destroy();
    t.mock.timers.reset();
  });
  const screening = makeScreening(baseNow + 60_000);
  const setPhase = async (phase: "WAITING" | "LIVE" | "SILENCE") => {
    coordinator.updateInputs(
      makeInputs(baseNow, { screening, phase, requiresPriming: true }),
    );
    t.mock.timers.tick(0);
    await flushMicrotasks();
  };

  coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
  await setPhase("WAITING");
  coordinator.handleOverlayPlaybackTap();
  await flushMicrotasks();
  t.mock.timers.tick(0);
  await flushMicrotasks();

  const startFilm = async () => {
    t.mock.timers.tick(65_000);
    await setPhase("LIVE");
    assert.equal(coordinator.getSnapshot().playbackStartState, "PLAYING");
  };
  return { adapter, coordinator, video, startFilm };
}

test(
  "a film start is muted only until it plays, then the viewer's sound is back",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, startFilm } = await enterRoomBeforeStart(t);
    coordinator.setVolume(0.4);
    const mutedSeen = new Set<boolean>();
    coordinator.subscribe(() => {
      mutedSeen.add(coordinator.getSnapshot().isMuted);
    });

    await startFilm();

    assert.equal(adapter.mutedAtPlay[0], true, "the start itself stays muted");
    assert.equal(video.muted, false);
    assert.equal(video.volume, 0.4);
    assert.equal(video.paused, false);
    assert.deepEqual([...mutedSeen], [false], "the button must not flicker");
  },
);

test(
  "the sound also comes back when the film moves before play() reports back",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, startFilm } = await enterRoomBeforeStart(t);
    adapter.playGate = async () => {
      adapter.playGate = null;
      video.paused = false;
      video.dispatchEvent(new Event("play"));
      video.emit("timeupdate", { currentTime: 5 });
    };

    await startFilm();

    assert.equal(coordinator.getDebugState().runEndedReason, "progress_reached");
    assert.equal(video.muted, false);
  },
);

test(
  "a viewer who muted the film stays muted through the start",
  { concurrency: false },
  async (t) => {
    const { coordinator, video, startFilm } = await enterRoomBeforeStart(t);
    coordinator.toggleMute();
    assert.equal(coordinator.getSnapshot().isMuted, true);

    await startFilm();

    assert.equal(video.muted, true);
    assert.equal(coordinator.getSnapshot().isMuted, true);
    coordinator.toggleMute();
    assert.equal(video.muted, false);
  },
);

test(
  "muting while the film is starting is not undone when it plays",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, startFilm } = await enterRoomBeforeStart(t);
    adapter.playGate = async () => {
      adapter.playGate = null;
      coordinator.toggleMute();
    };

    await startFilm();

    assert.equal(video.muted, true);
    assert.equal(coordinator.getSnapshot().isMuted, true);
  },
);

test(
  "a restart after a stall or a new stream keeps the viewer's sound",
  { concurrency: false },
  async (t) => {
    const { coordinator, video, startFilm } = await enterRoomBeforeStart(t);
    await startFilm();
    await coordinator.retryFromDegraded();
    await flushMicrotasks();
    assert.equal(video.muted, false);
    assert.equal(coordinator.getSnapshot().isMuted, false);

    coordinator.toggleMute();
    await coordinator.retryFromDegraded();
    await flushMicrotasks();
    assert.equal(video.muted, true);
    assert.equal(coordinator.getSnapshot().isMuted, true);
  },
);

test(
  "a browser that refuses sound keeps the film running, muted, and says so",
  { concurrency: false },
  async (t) => {
    const video = new SoundRefusingVideoElement();
    const { coordinator, startFilm } = await enterRoomBeforeStart(t, video);
    await startFilm();
    assert.equal(video.paused, false);
    assert.equal(video.muted, true);
    assert.equal(coordinator.getSnapshot().isMuted, true);
  },
);

test(
  "a film that starts without any tap stays muted until the viewer unmutes",
  { concurrency: false },
  async () => {
    const adapter = new SoundObservingAdapter();
    const video = new TestVideoElement();
    const coordinator = new HlsPlaybackCoordinator({
      createAdapter: () => adapter,
      exposeE2EProbe: false,
    });
    coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
    coordinator.updateInputs(makeInputs(Date.now()));
    await flushMicrotasks();
    assert.equal(video.muted, true);
    assert.equal(coordinator.getSnapshot().isMuted, true);
    coordinator.toggleMute();
    assert.equal(video.muted, false);
    coordinator.destroy();
  },
);

test(
  "mute pressed in the phone's own full-screen player counts as the viewer's choice",
  { concurrency: false },
  async (t) => {
    const { coordinator, video, startFilm } = await enterRoomBeforeStart(t);
    await startFilm();
    video.muted = true;
    video.dispatchEvent(new Event("volumechange"));
    assert.equal(coordinator.getSnapshot().isMuted, true);
    await coordinator.retryFromDegraded();
    await flushMicrotasks();
    assert.equal(video.muted, true);
  },
);

/**
 * Reports events in the order a browser does: the film moves, and says so,
 * before play() resolves, and a seek interrupts a running film.
 */
class BrowserOrderAdapter extends ControllableFakeAdapter {
  async play(): Promise<void> {
    this.playCalls += 1;
    const video = this.video;
    if (!video?.paused) {
      return;
    }
    video.paused = false;
    video.dispatchEvent(new Event("play"));
    video.emit("timeupdate", { currentTime: video.currentTime + 0.3 });
    await this.playGate?.();
  }

  async seekTo(seconds: number): Promise<void> {
    await super.seekTo(seconds);
    const video = this.video;
    if (!video || video.paused) {
      return;
    }
    video.emit("waiting");
    await Promise.resolve();
    video.emit("canplay");
    video.emit("playing");
  }
}

async function joinLate(
  t: TestContext,
  adapter = new BrowserOrderAdapter(),
) {
  const baseNow = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: baseNow });
  const video = new TestVideoElement();
  const coordinator = new HlsPlaybackCoordinator({
    createAdapter: () => adapter,
    exposeE2EProbe: false,
  });
  t.after(() => {
    coordinator.destroy();
    t.mock.timers.reset();
  });
  coordinator.attachVideoElement(video as unknown as HTMLVideoElement);
  coordinator.updateInputs(makeInputs(baseNow));
  await flushMicrotasks();

  const elapse = async (ms: number) => {
    t.mock.timers.tick(ms);
    await flushMicrotasks();
  };
  const targetSec = () => (Date.now() - baseNow) / 1000 + 30;
  return { adapter, coordinator, video, elapse, targetSec };
}

function assertCorrecting(coordinator: HlsPlaybackCoordinator): void {
  assert.equal(coordinator.getSnapshot().playbackStartState, "PLAYING");
  assert.equal(coordinator.getDebugState().isDriftLoopActive, true);
}

test(
  "a late join that moves before play() resolves is kept in sync",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, elapse, targetSec } = await joinLate(t);
    assertCorrecting(coordinator);

    // The film is ten seconds behind; the next check must notice.
    video.currentTime -= 10;
    adapter.seekCalls.length = 0;
    await elapse(1_500);
    assert.ok(
      Math.abs(video.currentTime - targetSec()) < 0.5,
      `film at ${video.currentTime}, room at ${targetSec()}`,
    );
    assert.equal(adapter.seekCalls.length, 1, "one jump, not a chain of them");
    assertCorrecting(coordinator);
  },
);

test(
  "a film that runs again after buffering jumps once to the room clock",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, elapse, targetSec } = await joinLate(t);
    adapter.seekCalls.length = 0;
    video.emit("waiting", { readyState: 2 });
    assert.equal(coordinator.getSnapshot().playbackStartState, "BUFFERING");
    await elapse(10_000);
    video.emit("canplay", { readyState: 4 });
    video.emit("playing");
    await flushMicrotasks();

    assert.deepEqual(adapter.seekCalls, [targetSec()]);
    assertCorrecting(coordinator);
  },
);

test(
  "a connection too slow to align exactly does not cause endless jumps",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, elapse, targetSec } = await joinLate(t);
    adapter.seekCalls.length = 0;
    // Every jump takes 1.2 s to load, so the film is always late again.
    for (let i = 0; i < 6; i += 1) {
      video.emit("waiting", { readyState: 2 });
      await elapse(1_200);
      video.currentTime = targetSec() - 1.2;
      video.emit("canplay", { readyState: 4 });
      video.emit("playing");
      await flushMicrotasks();
    }

    assert.ok(
      adapter.seekCalls.length >= 1 && adapter.seekCalls.length <= 2,
      `${adapter.seekCalls.length} jumps`,
    );
    assertCorrecting(coordinator);
  },
);

test(
  "a paused download does not count as buffering while the film runs on",
  { concurrency: false },
  async (t) => {
    const { coordinator, video } = await joinLate(t);
    video.emit("stalled", { readyState: 4 });
    assertCorrecting(coordinator);

    video.emit("stalled", { readyState: 2 });
    assert.equal(coordinator.getSnapshot().playbackStartState, "BUFFERING");
  },
);

test(
  "sync correction is back after a pause and automatic resume",
  { concurrency: false },
  async (t) => {
    const { coordinator, video, elapse, targetSec } = await joinLate(t);
    video.emit("pause", { paused: true });
    await elapse(2_000);

    assert.equal(video.paused, false);
    assert.ok(Math.abs(video.currentTime - targetSec()) < 0.5);
    assertCorrecting(coordinator);
  },
);

test(
  "sync correction is back after a restart with a new stream",
  { concurrency: false },
  async (t) => {
    const { coordinator, video } = await joinLate(t);
    video.paused = true;
    await coordinator.retryFromDegraded();
    await flushMicrotasks();

    assertCorrecting(coordinator);
  },
);

test(
  "a start the browser refuses after the film moved still asks for a tap",
  { concurrency: false },
  async (t) => {
    const adapter = new BrowserOrderAdapter();
    adapter.playGate = async () => {
      adapter.video!.paused = true;
      throw Object.assign(new Error("play() needs a gesture"), {
        name: "NotAllowedError",
      });
    };
    const { coordinator } = await joinLate(t, adapter);

    assert.equal(coordinator.getSnapshot().playbackStartState, "BLOCKED_AUTOPLAY");
    assert.equal(coordinator.getSnapshot().autoplayBlocked, true);
    assert.equal(coordinator.getDebugState().isDriftLoopActive, false);
  },
);

/** Refuses play() until `allowed`, like a phone in Low Power Mode. */
function refusePlayback(target: { play(): Promise<void> }) {
  const policy = { allowed: false, refusals: 0 };
  const play = target.play.bind(target);
  target.play = async () => {
    if (!policy.allowed) {
      policy.refusals += 1;
      throw Object.assign(new Error("play() needs a gesture"), {
        name: "NotAllowedError",
      });
    }
    await play();
  };
  return policy;
}

/** The doors show for a blocked film, or for a viewer who never walked in. */
function assertDoorsOffered(coordinator: HlsPlaybackCoordinator): void {
  const { isPrimed, playbackStartState } = coordinator.getSnapshot();
  assert.equal(playbackStartState === "BLOCKED_AUTOPLAY" || !isPrimed, true);
  assert.equal(coordinator.getDebugState().playIntentActive, false);
  assert.equal(coordinator.getDebugState().isDriftLoopActive, false);
}

for (const viewerMuted of [false, true]) {
  test(
    `a start refused after the viewer walked in offers a tap that starts it (${viewerMuted ? "muted" : "sound on"})`,
    { concurrency: false },
    async (t) => {
      const { adapter, coordinator, video, startFilm } =
        await enterRoomBeforeStart(t);
      if (viewerMuted) {
        coordinator.toggleMute();
      }
      const policy = refusePlayback(adapter);
      await assert.rejects(startFilm());

      assert.equal(policy.refusals, 1);
      assert.equal(
        coordinator.getSnapshot().playbackStartState,
        "BLOCKED_AUTOPLAY",
      );
      assertDoorsOffered(coordinator);

      t.mock.timers.tick(20_000);
      await flushMicrotasks();
      assert.equal(policy.refusals, 1);

      policy.allowed = true;
      let opened = false;
      coordinator.handleOverlayPlaybackTap(() => {
        opened = true;
      });
      await flushMicrotasks();

      assert.equal(opened, true);
      assertCorrecting(coordinator);
      assert.equal(video.muted, viewerMuted);
      assert.ok(Math.abs(video.currentTime - 25) < 1);
    },
  );
}

test(
  "a tap the browser refuses keeps the doors, before and during the film",
  { concurrency: false },
  async (t) => {
    const video = new TestVideoElement();
    const policy = refusePlayback(video);
    const { coordinator, startFilm } = await enterRoomBeforeStart(t, video);

    assert.equal(coordinator.getSnapshot().isPrimed, false);
    assert.equal(
      coordinator.getSnapshot().playbackStartState,
      "PRIMING_REQUIRED",
    );
    await assert.rejects(startFilm());
    assertDoorsOffered(coordinator);

    policy.allowed = true;
    coordinator.handleOverlayPlaybackTap();
    await flushMicrotasks();
    assertCorrecting(coordinator);
    assert.equal(video.muted, false);
  },
);

test(
  "a film that may not resume after a pause offers a tap",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, startFilm } =
      await enterRoomBeforeStart(t);
    await startFilm();
    const policy = refusePlayback(adapter);

    video.pause();
    t.mock.timers.tick(2_000);
    await flushMicrotasks();
    assert.equal(
      coordinator.getSnapshot().playbackStartState,
      "BLOCKED_AUTOPLAY",
    );
    assertDoorsOffered(coordinator);

    policy.allowed = true;
    coordinator.handleOverlayPlaybackTap();
    await flushMicrotasks();
    assertCorrecting(coordinator);
  },
);

test(
  "a refused restart after recovery offers a tap",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, startFilm } = await enterRoomBeforeStart(t);
    await startFilm();
    const policy = refusePlayback(adapter);

    await coordinator.retryFromDegraded();
    await flushMicrotasks();
    assert.equal(coordinator.getSnapshot().recoveryState, "IDLE");
    assert.equal(
      coordinator.getSnapshot().playbackStartState,
      "BLOCKED_AUTOPLAY",
    );
    assertDoorsOffered(coordinator);

    policy.allowed = true;
    coordinator.handleOverlayPlaybackTap();
    await flushMicrotasks();
    assertCorrecting(coordinator);
  },
);

test(
  "a browser that refuses sound and then even a silent film offers a tap",
  { concurrency: false },
  async (t) => {
    const video = new SoundRefusingVideoElement();
    const { coordinator, startFilm } = await enterRoomBeforeStart(t, video);
    refusePlayback(video);

    await assert.rejects(startFilm());
    assert.equal(
      coordinator.getSnapshot().playbackStartState,
      "BLOCKED_AUTOPLAY",
    );
    assertDoorsOffered(coordinator);
  },
);

test(
  "a blocked film started with the phone's own play button catches up",
  { concurrency: false },
  async (t) => {
    const { adapter, coordinator, video, startFilm } =
      await enterRoomBeforeStart(t);
    const policy = refusePlayback(adapter);
    await assert.rejects(startFilm());

    t.mock.timers.tick(20_000);
    policy.allowed = true;
    await video.play();
    video.dispatchEvent(new Event("play"));
    await flushMicrotasks();

    assertCorrecting(coordinator);
    assert.equal(video.muted, false);
    assert.ok(Math.abs(video.currentTime - 25) < 1);
  },
);
