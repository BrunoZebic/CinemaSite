"use client";

import {
  forwardRef,
  type CSSProperties,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import HlsPlayerControls from "@/components/Video/HlsPlayerControls";
import HlsPlayerOverlays from "@/components/Video/HlsPlayerOverlays";
import { useCurtainHold } from "@/components/Video/hooks/useCurtainHold";
import { useGestureOverlayTransition } from "@/components/Video/hooks/useGestureOverlayTransition";
import { usePlayerChromeAutoHide } from "@/components/Video/hooks/usePlayerChromeAutoHide";
import { usePlayerFullscreen } from "@/components/Video/hooks/usePlayerFullscreen";
import { useProjectorPreroll } from "@/components/Video/hooks/useProjectorPreroll";
import type {
  VideoSyncDebugState,
  VideoSyncPlayerHandle,
} from "@/components/Video/types";
import {
  PLAYER_PHASE_TRANSITION_DURATIONS_MS,
  isPlaybackSurfacePhase,
  playerTransitionStyleForKind,
  screenVisualStateForPhase,
} from "@/lib/premiere/presentation";
import type {
  PremierePhase,
  RoomBootstrap,
  ScreeningConfig,
} from "@/lib/premiere/types";
import { usePhaseTransition } from "@/lib/premiere/use-phase-transition";
import {
  playCinemaTransitionSound,
  preloadCinemaTransitionSounds,
  setCinemaTransitionSoundLevel,
  stopCinemaTransitionSound,
  unlockCinemaTransitionAudio,
} from "@/lib/video/cinemaTransitionSound";
import { HlsPlaybackCoordinator } from "@/lib/video/hlsPlaybackCoordinator";
import {
  deriveFooterDisplayState,
  footerDisplayStateToText,
} from "@/lib/video/hlsPresentationState";
import { isCurtainFullyOpen } from "@/lib/video/playerFullscreen";

type HlsSyncPlayerProps = {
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
  rehearsalScrubEnabled: boolean;
  onBootstrapRefresh?: () => Promise<RoomBootstrap | null>;
  onDebugStateChange?: (state: VideoSyncDebugState) => void;
};

const HlsSyncPlayer = forwardRef<VideoSyncPlayerHandle, HlsSyncPlayerProps>(
  function HlsSyncPlayer(
    {
      room,
      screening,
      phase,
      hasAccess,
      serverOffsetMs,
      channelStatus,
      finalManifestUrl,
      tokenExpiresAtUnixMs,
      requiresPriming,
      playbackConfigError,
      rehearsalScrubEnabled,
      onBootstrapRefresh,
      onDebugStateChange,
    },
    ref,
  ) {
    const playerShellRef = useRef<HTMLDivElement | null>(null);
    const [coordinator] = useState(() => new HlsPlaybackCoordinator());
    const snapshot = useSyncExternalStore(
      coordinator.subscribe,
      coordinator.getSnapshot,
      coordinator.getServerSnapshot,
    );

    useImperativeHandle(
      ref,
      () => ({
        resyncToCanonicalTime: coordinator.resyncToCanonicalTime,
      }),
      [coordinator],
    );

    useEffect(() => {
      coordinator.activate();
      return () => {
        coordinator.destroy();
      };
    }, [coordinator]);

    useEffect(() => {
      coordinator.updateInputs({
        room,
        screening,
        phase,
        hasAccess,
        serverOffsetMs,
        channelStatus,
        finalManifestUrl,
        tokenExpiresAtUnixMs,
        requiresPriming,
        playbackConfigError,
        onBootstrapRefresh,
        onDebugStateChange,
      });
    }, [
      coordinator,
      room,
      screening,
      phase,
      hasAccess,
      serverOffsetMs,
      channelStatus,
      finalManifestUrl,
      tokenExpiresAtUnixMs,
      requiresPriming,
      playbackConfigError,
      onBootstrapRefresh,
      onDebugStateChange,
    ]);

    const posterImageUrl = screening?.posterImageUrl ?? null;
    const hasPresentationShell = Boolean(screening && hasAccess);
    const showPlaybackSurface =
      hasPresentationShell &&
      screening?.videoProvider === "hls" &&
      isPlaybackSurfacePhase(phase) &&
      !playbackConfigError;
    const showPosterLayer =
      hasPresentationShell &&
      (phase === "DISCUSSION" || phase === "CLOSED") &&
      Boolean(posterImageUrl);
    const showStaticPresentation =
      hasPresentationShell && !showPlaybackSurface && !showPosterLayer;
    const screenVisualState = screenVisualStateForPhase(
      phase,
      Boolean(posterImageUrl),
    );
    const isCurtainHeld = useCurtainHold({
      phase,
      canExpectPicture:
        showPlaybackSurface && snapshot.recoveryState !== "DEGRADED",
      getVideoElement: coordinator.getVideoElement,
    });
    // What the stage shows. It lags behind the phase only while the curtain
    // waits for the film picture; nothing but looks and sound may read it.
    const stagePhase = isCurtainHeld ? "WAITING" : phase;
    const {
      phaseVisualState: playerPhaseVisualState,
      transitionKind: playerTransitionKind,
    } = usePhaseTransition(stagePhase, PLAYER_PHASE_TRANSITION_DURATIONS_MS);

    const transitionSoundPrefsRef = useRef({ muted: false, volume: 1 });
    useEffect(() => {
      transitionSoundPrefsRef.current.volume = snapshot.volume;
    }, [snapshot.volume]);

    const isProjectorPreroll = useProjectorPreroll({
      phase,
      premiereStartUnixMs: showPlaybackSurface
        ? (screening?.premiereStartUnixMs ?? null)
        : null,
      serverOffsetMs,
    });

    useEffect(() => {
      if (!hasPresentationShell) {
        return;
      }
      preloadCinemaTransitionSounds();
      // Any click in the room (seat card, chat) is enough to unlock audio.
      const unlock = () => {
        unlockCinemaTransitionAudio();
      };
      window.addEventListener("click", unlock);
      return () => {
        window.removeEventListener("click", unlock);
        stopCinemaTransitionSound();
      };
    }, [hasPresentationShell]);

    useEffect(() => {
      if (isProjectorPreroll) {
        playCinemaTransitionSound("preroll", transitionSoundPrefsRef.current);
      }
    }, [isProjectorPreroll]);

    const lastSoundedPhaseRef = useRef(stagePhase);
    useEffect(() => {
      if (lastSoundedPhaseRef.current === stagePhase) {
        return;
      }
      lastSoundedPhaseRef.current = stagePhase;
      if (playerTransitionKind === "none") {
        stopCinemaTransitionSound();
        return;
      }
      playCinemaTransitionSound(
        playerTransitionKind,
        transitionSoundPrefsRef.current,
      );
    }, [stagePhase, playerTransitionKind]);

    const isPrimingNeeded = requiresPriming && !snapshot.isPrimed;
    const isGestureRequired =
      showPlaybackSurface &&
      phase !== "SILENCE" &&
      (snapshot.playbackStartState === "BLOCKED_AUTOPLAY" ||
        (isPrimingNeeded && (phase === "WAITING" || phase === "LIVE")));
    const scrubEnabled =
      rehearsalScrubEnabled &&
      phase !== "LIVE" &&
      phase !== "SILENCE" &&
      showPlaybackSurface;
    const showSilenceBlackout = hasPresentationShell && phase === "SILENCE";
    const showRecoveryOverlay =
      showPlaybackSurface &&
      !showSilenceBlackout &&
      snapshot.recoveryState === "DEGRADED";

    const {
      isGestureOverlayMounted,
      gestureOverlayPhase,
      hasEntered,
      beginGestureOverlayDismissal,
    } = useGestureOverlayTransition({
      showSilenceBlackout,
      showPlaybackSurface,
      isGestureRequired,
    });

    useEffect(() => {
      if (gestureOverlayPhase === "accepting") {
        playCinemaTransitionSound("enter", transitionSoundPrefsRef.current);
      }
    }, [gestureOverlayPhase]);

    const showGestureOverlay =
      showPlaybackSurface &&
      !showSilenceBlackout &&
      !showRecoveryOverlay &&
      (isGestureRequired || isGestureOverlayMounted);
    const showWaitingLobbyOverlay =
      showPlaybackSurface &&
      !showSilenceBlackout &&
      !showRecoveryOverlay &&
      phase === "WAITING" &&
      !isGestureRequired;
    const showPlayerChrome =
      showPlaybackSurface &&
      !showSilenceBlackout &&
      !showGestureOverlay &&
      !showRecoveryOverlay;

    const { isPresentationFullscreen, isFullscreenOffered, handleFullscreen } =
      usePlayerFullscreen({
        playerShellRef,
        getVideoElement: coordinator.getVideoElement,
        isCurtainOpen: isCurtainFullyOpen({
          stagePhase,
          isStageMoving: playerPhaseVisualState === "transitioning",
        }),
        hasVideoMetadata: snapshot.readyState >= 1,
      });

    const isGestureDismissing =
      showPlaybackSurface &&
      !showSilenceBlackout &&
      !showRecoveryOverlay &&
      !isGestureRequired &&
      isGestureOverlayMounted;

    const {
      playerChromeVisible,
      revealPlayerChrome,
      handlePlayerShellPointerEnter,
      handlePlayerShellPointerMove,
      handlePlayerShellPointerDownCapture,
      handlePlayerShellPointerEndCapture,
      handlePlayerShellPointerLeave,
      handlePlayerShellClick,
      handlePlayerShellFocusCapture,
      handlePlayerShellBlurCapture,
    } = usePlayerChromeAutoHide({
      showPlayerChrome,
      isPresentationFullscreen,
      isGestureDismissing,
    });

    const footerDisplayState = deriveFooterDisplayState({
      phase,
      recoveryState: snapshot.recoveryState,
      playbackStartState: snapshot.playbackStartState,
      isPrimed: snapshot.isPrimed,
    });
    const footerStatusText = footerDisplayStateToText(footerDisplayState);

    const assignVideoRef = useCallback(
      (node: HTMLVideoElement | null) => {
        coordinator.attachVideoElement(node);
      },
      [coordinator],
    );

    const handleOverlayPlaybackTap = useCallback(() => {
      unlockCinemaTransitionAudio();
      coordinator.handleOverlayPlaybackTap(beginGestureOverlayDismissal);
      // The tap has already primed the room; do not wait for the video to load.
      beginGestureOverlayDismissal();
    }, [beginGestureOverlayDismissal, coordinator]);

    const handleManualRecoveryRetry = useCallback(() => {
      unlockCinemaTransitionAudio();
      void coordinator.retryFromDegraded();
    }, [coordinator]);

    const handleToggleMute = useCallback(() => {
      unlockCinemaTransitionAudio();
      transitionSoundPrefsRef.current.muted = !snapshot.isMuted;
      setCinemaTransitionSoundLevel(transitionSoundPrefsRef.current);
      coordinator.toggleMute();
    }, [coordinator, snapshot.isMuted]);

    const handleVolumeChange = useCallback(
      (nextVolume: number) => {
        unlockCinemaTransitionAudio();
        transitionSoundPrefsRef.current.muted = nextVolume <= 0.01;
        transitionSoundPrefsRef.current.volume = nextVolume;
        setCinemaTransitionSoundLevel(transitionSoundPrefsRef.current);
        coordinator.setVolume(nextVolume);
      },
      [coordinator],
    );

    const handleSubtitleToggle = useCallback(() => {
      coordinator.toggleSubtitles();
    }, [coordinator]);

    const handleScrub = useCallback(
      (nextTime: number) => {
        void coordinator.scrubTo(nextTime);
      },
      [coordinator],
    );

    return (
      <div className="video-shell">
        <h2 className="video-heading sr-only">Screen</h2>
        {!screening ? (
          <div className="video-frame">
            <p className="video-state">
              This room has no active screening config.
            </p>
          </div>
        ) : !hasAccess ? (
          <div className="video-frame">
            <p className="video-state">
              Enter invite code to unlock the screen.
            </p>
          </div>
        ) : hasPresentationShell ? (
          <div
            ref={playerShellRef}
            className="video-frame video-player-frame video-presentation-shell hls-player-frame"
            data-testid="player-presentation-shell"
            data-phase={phase}
            data-screen-visual-state={screenVisualState}
            data-player-phase-visual-state={playerPhaseVisualState}
            data-player-transition-kind={playerTransitionKind}
            data-projector-preroll={String(isProjectorPreroll)}
            data-curtain={isCurtainHeld ? "held" : "released"}
            data-player-fullscreen={String(isPresentationFullscreen)}
            data-player-chrome-visible={String(playerChromeVisible)}
            style={playerTransitionStyleForKind(playerTransitionKind) as CSSProperties}
            onPointerEnter={handlePlayerShellPointerEnter}
            onPointerMove={handlePlayerShellPointerMove}
            onPointerDownCapture={handlePlayerShellPointerDownCapture}
            onPointerUpCapture={handlePlayerShellPointerEndCapture}
            onPointerCancelCapture={handlePlayerShellPointerEndCapture}
            onPointerLeave={handlePlayerShellPointerLeave}
            onClick={handlePlayerShellClick}
            onFocusCapture={handlePlayerShellFocusCapture}
            onBlurCapture={handlePlayerShellBlurCapture}
          >
            <div className="aperture-reg tl" aria-hidden="true" />
            <div className="aperture-reg tr" aria-hidden="true" />
            <div className="aperture-reg bl" aria-hidden="true" />
            <div className="aperture-reg br" aria-hidden="true" />
            {showPlaybackSurface ? (
              <div className="video-playback-layer">
                <video
                  ref={assignVideoRef}
                  data-testid="hls-video"
                  className="hls-video-element"
                  playsInline
                  preload="auto"
                />
              </div>
            ) : null}
            <HlsPlayerOverlays
              phase={phase}
              screeningTitle={screening.title}
              posterImageUrl={posterImageUrl}
              playbackConfigError={playbackConfigError}
              showPosterLayer={showPosterLayer}
              showStaticPresentation={showStaticPresentation}
              showSilenceBlackout={showSilenceBlackout}
              showGestureOverlay={showGestureOverlay}
              gestureOverlayPhase={gestureOverlayPhase}
              hasEntered={hasEntered}
              premiereStartUnixMs={screening.premiereStartUnixMs}
              serverOffsetMs={serverOffsetMs}
              showWaitingLobbyOverlay={showWaitingLobbyOverlay}
              showRecoveryOverlay={showRecoveryOverlay}
              onOverlayPlaybackTap={handleOverlayPlaybackTap}
              onManualRecoveryRetry={handleManualRecoveryRetry}
            />
            <HlsPlayerControls
              phase={phase}
              showPlayerChrome={showPlayerChrome}
              scrubEnabled={scrubEnabled}
              isMuted={snapshot.isMuted}
              volume={snapshot.volume}
              hasSubtitleTrack={snapshot.hasSubtitleTrack}
              subtitlesEnabled={snapshot.subtitlesEnabled}
              isFullscreenOffered={isFullscreenOffered}
              isPresentationFullscreen={isPresentationFullscreen}
              playerTime={snapshot.playerTime}
              playerDuration={snapshot.playerDuration}
              onRevealChrome={revealPlayerChrome}
              onToggleMute={handleToggleMute}
              onVolumeChange={handleVolumeChange}
              onSubtitleToggle={handleSubtitleToggle}
              onFullscreen={handleFullscreen}
              onScrub={handleScrub}
            />
          </div>
        ) : (
          <div className="video-frame">
            <p className="video-state">Screen presentation is unavailable.</p>
          </div>
        )}
        {/* Footer text is derived from coordinator-facing state; legacy statusText is retained for compatibility/debug flows. */}
        <p
          className="video-status-note"
          data-testid="video-status-note"
          data-footer-display-state={footerDisplayState}
        >
          {footerStatusText}
        </p>
      </div>
    );
  },
);

export default HlsSyncPlayer;
