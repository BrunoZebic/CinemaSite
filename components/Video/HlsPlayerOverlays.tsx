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
          <div className="gallery-mat">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={posterImageUrl ?? undefined}
              alt={`${screeningTitle} poster`}
              className="video-poster-image"
              data-testid="phase-poster-image"
            />
          </div>
          <div className="video-poster-meta">
            <div className="ceremony-rule" aria-hidden="true" />
            <p className="video-poster-kicker">
              {phase === "DISCUSSION"
                ? "Intermission · The Salon Is Open"
                : "Fin · Preserved in the Archive"}
            </p>
            <p className="video-poster-title">{screeningTitle}</p>
          </div>
        </div>
      ) : null}

      {/* Option 5: Grand Palais Optical Gate (Museum Spotlight + 35mm Gate + Cue Dot + Lamp + Curtain) */}
      <div className="optical-museum-spot" aria-hidden="true" />
      <div className="optical-gate-layer" aria-hidden="true">
        <div className="optical-gate-beam" />
        <div className="optical-gate-reticle" />
        <span className="optical-gate-stamp">24 FPS · 35MM GATE</span>
      </div>
      <div className="optical-cue-dot" aria-hidden="true" />
      {/* The lamp: darkness on the picture, behind the curtain. */}
      <div className="video-transition-overlay" aria-hidden="true" />
      <div className="optical-mask-panels" aria-hidden="true">
        <div className="optical-seam-glow" />
        <div className="optical-mask-left">
          <div className="optical-drape" />
        </div>
        <div className="optical-mask-right">
          <div className="optical-drape" />
        </div>
      </div>
      {showStaticPresentation ? (
        <div className="video-presentation-card" data-testid="phase-static-treatment">
          <p className="video-presentation-kicker">
            {phase === "DISCUSSION"
              ? "Plate I · Discussion"
              : phase === "CLOSED"
                ? "Plate I · Archived"
                : phase === "SILENCE"
                  ? "Act III · Silence"
                  : "Screen"}
          </p>
          <div className="ceremony-rule" aria-hidden="true" />
          <p className="video-presentation-title">{screeningTitle}</p>
          <p className="video-state">
            {phasePresentationMessage(phase, playbackConfigError)}
          </p>
        </div>
      ) : null}
      {showSilenceBlackout ? (
        <div className="video-blackout" data-testid="silence-blackout">
          <span className="silence-roman">Act III</span>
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
            className="video-gesture-cta iris-seal"
            onClick={onOverlayPlaybackTap}
            aria-label="Play"
            title="Play"
          >
            <span className="iris-outer-ring" aria-hidden="true" />
            <span className="iris-dashed-ring" aria-hidden="true" />
            <span className="iris-aperture-blades" aria-hidden="true" />
            <svg
              className="video-gesture-icon"
              viewBox="0 0 24 24"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M8.5 6.25L18 12L8.5 17.75V6.25Z" fill="currentColor" />
            </svg>
          </button>
        </div>
      ) : null}
      {showWaitingLobbyOverlay ? (
        <div className="video-waiting-lobby" data-testid="waiting-lobby-overlay">
          <span className="ceremony-roman">Act I · Lobby</span>
          <div className="ceremony-rule" aria-hidden="true" />
          <p className="video-waiting-title">Find Your Seat</p>
          <p className="video-waiting-copy">
            The projector is warming up. Make yourself comfortable.
          </p>
        </div>
      ) : null}
      {showRecoveryOverlay ? (
        <div className="video-recovery-overlay">
          <p>The reel slipped off the spool.</p>
          <button
            type="button"
            data-testid="recovery-retry"
            onClick={onManualRecoveryRetry}
          >
            Re-thread Projector
          </button>
        </div>
      ) : null}
    </>
  );
}
