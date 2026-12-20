# PLAN_HLS_COORDINATOR_EXTRACTION.md

**Status:** Implemented (lint, build, and 64/64 unit tests passed; live E2E gates blocked by unreachable Supabase project hostname in `.env.local`)
**Branch:** feat/security-chat-and-hls-coordinator
**Revision:** 2026-12-20

---

## Context

`components/Video/HlsSyncPlayer.tsx` has grown to **3,774 lines** containing **101 `useRef`**, **24 `useState`**, **20 `useEffect`**, and **66 `useCallback`** declarations — including 15 "function mirror refs" (`syncToCanonicalTimeRef`, `startPlaybackFromCanonicalRef`, `reinitializeWithUrlRef`, `recoverFromPlaybackFailureRef`, etc.) required solely to work around React hook closure lifetimes.

By contrast, `lib/video/hlsAdapterCore.ts` is a clean, React-free class with 50 fast unit contract tests.

Extracting the playback lifecycle coordinator into a React-free class and splitting UI hooks/overlays out of `HlsSyncPlayer.tsx` will:
- Eliminate stale-closure mirror-ref indirection and simplify async lifecycle ownership.
- Make the Level 5 coordinator state machine directly unit-testable in Node (with fake timers and the existing fake adapter harness) in addition to Playwright E2E.
- Keep `HlsSyncPlayer.tsx` a thin, readable React shell (~250–350 lines).

---

## Strict Invariants (Must Not Change)

`HlsSyncPlayer` is a **Level 5** subsystem (`AGENTS.md` §10.1). This refactor is **strictly behavior-preserving**:

1. **Zero drift/sync or phase-machine semantic changes:** Every threshold, timeout, retry window, cooldown, priority table, and `SILENCE` precedence rule stays identical.
2. **Identical `__HLS_E2E_PROBE__` contract:** Every field name, type, update timing, and window-global lifecycle (`shouldExposeHlsE2EProbe`, cleanup on unmount) stays identical.
3. **Identical `VideoSyncDebugState` & `VideoSyncPlayerHandle` contracts:** `components/Video/types.ts` public shapes remain backwards-compatible.
4. **Identical DOM & CSS contract:** Every `data-testid`, `data-phase`, `data-screen-visual-state`, `data-player-phase-visual-state`, `data-player-transition-kind`, `data-player-fullscreen`, `data-player-chrome-visible`, `data-footer-display-state`, class name, ARIA label, and button behavior stays identical.
5. **No runtime dependency changes** and no modifications to `lib/video/hlsAdapterCore.ts` semantics.
6. **SILENCE is absolute:** Black screen, player paused, drift correction off, subtitles suppressed, no overlays peeking through.
7. **Gesture/priming rules intact:** Muted-on-gesture-start, calm non-interactive WAITING lobby after priming, no normalization in `DEGRADED` recovery mode.

---

## Target Architecture

### 1. Pure Types & Derivation Helpers (`lib/video/hlsCoordinatorTypes.ts`, `lib/video/hlsPresentationState.ts`)
Move pure types and stateless derivation functions out of `HlsSyncPlayer.tsx`:
- `OperationOwner`, `PendingReinitReason`, `StartupSource`, `LastPlayAttempt`, `FooterDisplayState`, `StartupRunCounterSnapshot`, `HlsE2EProbeState`, `SyncOptions`.
- `classifyFatalError`, `isAuthSuspectedError`, `isAutoplayBlockedError`, `isIosSafariBrowser`, `phasePresentationMessage`, `statusTextForPlaybackStartState`, `deriveFooterDisplayState`, `footerDisplayStateToText`, `getPlayAttemptRank`, `toFailedPlayAttempt`, `STARTUP_SOURCE_PRIORITY`.

### 2. React-Free Coordinator (`lib/video/hlsPlaybackCoordinator.ts`)
Create `HlsPlaybackCoordinator` (pure TypeScript class, injectable adapter factory + clock/timer hooks for deterministic unit testing):

- **Owned state (formerly ~85 `useRef` + ~16 `useState` in `HlsSyncPlayer.tsx`):**
  - Adapter instance & lifecycle (`HlsPlaybackAdapter`, `videoElement`, `videoElementMountId`, `videoRefAssignedAtMs`)
  - Inputs synced via `updateInputs(inputs)` (room, screening, phase, hasAccess, serverOffsetMs, channelStatus, finalManifestUrl, tokenExpiresAtUnixMs, requiresPriming, playbackConfigError)
  - Operation ownership & serialization (`operationOwner`, `reinitLock`, `pendingReinitRequested/Reason/At`, `drainPendingReinit`, `runSerializedReinit`)
  - Startup attempt tracking (`startupAttemptId`, `activeStartupAttempt`, `activeStartupSource`, `runCounterSnapshot`, `startupWindowRunId/Start/End`, `runEndedReason`, `lastAbortCause`, `startupSuppressedReason`, `doubleStartSuspected`, `suppressedThenTappedSuspected`)
  - Gesture/priming state (`isPrimed`, `primedForMountId`, `gestureTapInFlight`, `gestureTapCount`, `lastGestureAtMs`, `lastPlayAttempt`, `startupCalledFromGesture`, `overlayTapHandledCount`)
  - Drift correction loop, seek settling, short-progress check, no-progress watchdog, live-pause auto-resume timer
  - Preemptive & on-demand token refresh (`runPreemptiveRefresh`, `reinitializeWithUrl`, `onBootstrapRefresh` callback)
  - Recovery state machine (`recoveryState`, `lastErrorClass`, `authRecoveryAttempts`, `networkRecoveryStep`, `enterDegradedState`, `recoverNetworkOrParse`, `attemptRecovery`, `recoverFromPlaybackFailure`, `handleManualRecoveryRetry`)
  - Subtitle state (`subtitlesEnabled`, `hasSubtitleTrack`, SILENCE suppression)
  - Media element DOM event bindings (`timeupdate`, `play`, `pause`, `volumechange`, `loadedmetadata`, `canplay`, `playing`, `waiting`, `stalled`, `error`)
  - Debug & E2E probe publishing (`publishDebugState`, `window.__HLS_E2E_PROBE__` synchronization)
- **Public API consumed by React:**
  - `subscribe(listener: () => void): () => void` + `getSnapshot(): HlsCoordinatorUiSnapshot` (for `useSyncExternalStore`)
  - `attachVideoElement(video: HTMLVideoElement | null): void`
  - `updateInputs(inputs: HlsCoordinatorInputs): void`
  - `handleOverlayPlaybackTap(onDismissGestureOverlay: () => void): void`
  - `resyncToCanonicalTime(): Promise<void>`
  - `toggleMute(): void`, `setVolume(v: number): void`, `toggleSubtitles(): void`, `scrubTo(sec: number): Promise<void>`
  - `retryFromDegraded(): Promise<void>`
  - `destroy(): void`

All 15 function-mirror refs disappear completely because methods call `this.<method>()` directly on the coordinator instance.

### 3. Focused UI Hooks (`components/Video/hooks/`)
- `usePlayerFullscreen.ts`: Owns `isPresentationFullscreen`, `fullscreenchange` / `webkitfullscreenchange` listeners, and `handleFullscreen(playerShellRef, videoRef)`.
- `usePlayerChromeAutoHide.ts`: Owns `shouldAutoHideChrome` (`matchMedia("(hover: hover) and (pointer: fine)")`), `isPlayerChromeVisible`, idle hide timer (`3000ms`), and pointer/focus handlers (`handlePointerEnter/Move/DownCapture/Leave`, `handleFocusCapture/BlurCapture`).
- `useGestureOverlayTransition.ts`: Owns `isGestureOverlayMounted`, `gestureOverlayPhase` (`idle | accepting | exiting`), accept (`80ms`) & exit (`240ms`) timers, and `beginDismissal()` / `hideImmediately()`.

### 4. Thin Presentational Subcomponents (`components/Video/`)
- `HlsPlayerOverlays.tsx`: Renders poster layer, transition overlay, static presentation card, SILENCE blackout, gesture play CTA, waiting lobby overlay, and degraded recovery overlay.
- `HlsPlayerControls.tsx`: Renders mute/volume controls, right-aligned subtitle toggle & fullscreen toggle, and optional rehearsal scrub slider.

### 5. Thin Shell (`components/Video/HlsSyncPlayer.tsx`)
- Instantiates `HlsPlaybackCoordinator` (stable per component mount, cleaned up on unmount).
- Syncs props into `coordinator.updateInputs(...)`.
- Subscribes via `useSyncExternalStore(coordinator.subscribe, coordinator.getSnapshot, coordinator.getServerSnapshot)`.
- Connects `usePhaseTransition(phase, PLAYER_PHASE_TRANSITION_DURATION_MS)`, `usePlayerFullscreen`, `usePlayerChromeAutoHide`, `useGestureOverlayTransition`, and `useImperativeHandle`.
- Renders the presentation shell with `HlsPlayerOverlays` and `HlsPlayerControls`.

---

## Rollout Strategy (Incremental, Gate-Checked Phases)

To minimize regression risk in a Level 5 subsystem:
1. **Phase A — Pure extractions:** Move types, constants, and stateless helper functions to `lib/video/hlsCoordinatorTypes.ts` and `lib/video/hlsPresentationState.ts`. Run `lint`, `build`, `test:hls:unit`.
2. **Phase B — UI hooks & overlays:** Extract `usePlayerFullscreen`, `usePlayerChromeAutoHide`, `useGestureOverlayTransition`, `HlsPlayerOverlays`, and `HlsPlayerControls`. Run `lint`, `build`, `test:hls:unit`.
3. **Phase C — Coordinator class extraction:** Move coordinator state, timers, DOM listeners, drift loop, startup/priming, token refresh, recovery, and probe publishing into `lib/video/hlsPlaybackCoordinator.ts`; wire `HlsSyncPlayer.tsx` via `useSyncExternalStore`.
4. **Phase D — Level 5 Coordinator Unit Tests & Registry Update:**
   - Add `tests/hls/unit/hls-playback-coordinator.test.ts` covering:
     - Startup attempt supersession & `doubleStartSuspected === false` under single-owner flow
     - Gesture tap priming in `WAITING` → `WAITING_PRIMED` → transition to `LIVE`
     - `SILENCE` absolute precedence (pauses playback, stops drift loop, suppresses subtitles, blocks gesture/recovery overlays)
     - Serialized token refresh & pending reinit draining without overlapping adapter attaches
     - Recovery escalation (`AUTH_SUSPECTED` max attempts → `DEGRADED`, manual retry resets state)
     - Clean unmount teardown (no leaked timers, `window.__HLS_E2E_PROBE__` removed)
   - Update `AGENTS.md` §10.1 Subsystem Ownership Registry to list `lib/video/hlsPlaybackCoordinator.ts` under Level 5.

---

## Validation Gates (`AGENTS.md` §3 & §10)

All gates must pass before declaring done:
1. `pnpm lint`
2. `pnpm build`
3. `pnpm test:hls:unit` (including new coordinator unit tests)
4. `pnpm test:hls:bunny -- --room demo`
5. `pnpm test:hls:room -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium`
6. `pnpm test:hls:phase -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium`

### NixOS Prerequisite Note
Running Playwright gates #4–#6 locally on NixOS requires a runnable Chromium binary (either via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` + Nix Chromium / `flake.nix`, or NixOS `programs.nix-ld`). If local Playwright Chromium is unavailable, gates #4–#6 cannot be declared passed locally and must be unblocked first.
