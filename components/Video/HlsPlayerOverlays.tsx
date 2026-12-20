"use client";

import type { PremierePhase } from "@/lib/premiere/types";
import type { GestureOverlayPhase } from "@/lib/video/hlsCoordinatorTypes";
import { phasePresentationMessage } from "@/lib/video/hlsPresentationState";

type HlsPlayerOverlaysProps = {
  phase: PremierePhase;
  screeningTitle: string;
  posterImageUrl: string | null;
  playbackConfigError: string | null;
  showPosterLayer: boolean;
  showStaticPresentation: boolean;
  showSilenceBlackout: boolean;
  showGestureOverlay: boolean;
  gestureOverlayPhase: GestureOverlayPhase;
  showWaitingLobbyOverlay: boolean;
  showRecoveryOverlay: boolean;
  onOverlayPlaybackTap: () => void;
  onManualRecoveryRetry: () => void;
};

export default function HlsPlayerOverlays({
  phase,
  screeningTitle,
  posterImageUrl,
  playbackConfigError,
  showPosterLayer,
  showStaticPresentation,
  showSilenceBlackout,
  showGestureOverlay,
  gestureOverlayPhase,
  showWaitingLobbyOverlay,
  showRecoveryOverlay,
  onOverlayPlaybackTap,
  onManualRecoveryRetry,
}: HlsPlayerOverlaysProps) {
  return (
    <>
      {showPosterLayer ? (
        <div className="video-poster-layer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={posterImageUrl ?? undefined}
            alt={`${screeningTitle} poster`}
            className="video-poster-image"
            data-testid="phase-poster-image"
          />
          <div className="video-poster-meta">
            <p className="video-poster-kicker">
              {phase === "DISCUSSION" ? "Discussion" : "Closed"}
            </p>
            <p className="video-poster-title">{screeningTitle}</p>
          </div>
        </div>
      ) : null}
      <div className="video-transition-overlay" aria-hidden="true" />
      {showStaticPresentation ? (
        <div className="video-presentation-card" data-testid="phase-static-treatment">
          <p className="video-presentation-kicker">
            {phase === "DISCUSSION"
              ? "Discussion"
              : phase === "CLOSED"
                ? "Closed"
                : phase === "SILENCE"
                  ? "Silence"
                  : "Screen"}
          </p>
          <p className="video-presentation-title">{screeningTitle}</p>
          <p className="video-state">
            {phasePresentationMessage(phase, playbackConfigError)}
          </p>
        </div>
      ) : null}
      {showSilenceBlackout ? (
        <div className="video-blackout" data-testid="silence-blackout">
          <p>Silence</p>
        </div>
      ) : null}
      {showGestureOverlay ? (
        <div
          className={`video-gesture-overlay ${
            gestureOverlayPhase !== "idle" ? `is-${gestureOverlayPhase}` : ""
          }`.trim()}
        >
          <button
            type="button"
            data-testid="gesture-play-cta"
            className="video-gesture-cta"
            onClick={onOverlayPlaybackTap}
            aria-label="Play"
            title="Play"
          >
            <span className="video-gesture-rings" aria-hidden>
              <span className="video-gesture-ring" />
              <span className="video-gesture-ring" />
              <span className="video-gesture-ring" />
            </span>
            <svg
              className="video-gesture-icon"
              viewBox="0 0 20 20"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M7 5.2L15 10L7 14.8V5.2Z" fill="currentColor" />
            </svg>
          </button>
        </div>
      ) : null}
      {showWaitingLobbyOverlay ? (
        <div className="video-waiting-lobby" data-testid="waiting-lobby-overlay">
          <p className="video-waiting-title">Waiting...</p>
          <p className="video-waiting-copy">Starts soon</p>
        </div>
      ) : null}
      {showRecoveryOverlay ? (
        <div className="video-recovery-overlay">
          <p>Playback issue - Retry</p>
          <button
            type="button"
            data-testid="recovery-retry"
            onClick={onManualRecoveryRetry}
          >
            Retry Playback
          </button>
        </div>
      ) : null}
    </>
  );
}
