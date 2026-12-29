"use client";

import { useId } from "react";
import Countdown from "@/components/Countdown";
import type { PremierePhase } from "@/lib/premiere/types";
import type { GestureOverlayPhase } from "@/lib/video/hlsCoordinatorTypes";
import { doorwayCopy, phasePresentationMessage } from "@/lib/video/hlsPresentationState";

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
  hasEntered: boolean;
  premiereStartUnixMs: number;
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
  hasEntered,
  premiereStartUnixMs,
  showWaitingLobbyOverlay,
  showRecoveryOverlay,
  onOverlayPlaybackTap,
  onManualRecoveryRetry,
}: HlsPlayerOverlaysProps) {
  const doorwayId = useId();
  const doorway = doorwayCopy(phase, hasEntered);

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
            className="doorway"
            data-film-running={String(phase === "LIVE")}
            onClick={onOverlayPlaybackTap}
            aria-labelledby={`${doorwayId}-label`}
            aria-describedby={`${doorwayId}-hint`}
          >
            <span className="doorway-scene" aria-hidden="true">
              <span className="doorway-light" />
              <span className="doorway-leaf is-left" />
              <span className="doorway-leaf is-right" />
              <span className="doorway-frame" />
              <span className="doorway-sign">{doorway.sign}</span>
            </span>
            <span className="doorway-words">
              <span id={`${doorwayId}-label`} className="doorway-plate">
                {doorway.label}
              </span>
              <span id={`${doorwayId}-hint`} className="doorway-hint">
                {doorway.hint}
              </span>
            </span>
          </button>
        </div>
      ) : null}
      {showWaitingLobbyOverlay ? (
        <div className="video-waiting-lobby" data-testid="waiting-lobby-overlay">
          <span className="ceremony-roman">Act I · Inside the Hall</span>
          <p className="video-waiting-title">You&apos;re In. Take Your Seat.</p>
          {/* The rail above already announces the countdown. */}
          <div aria-hidden="true">
            <Countdown
              targetUnixMs={premiereStartUnixMs}
              label="Film in"
              testId="lobby-countdown"
            />
          </div>
          <p className="video-waiting-copy">
            It starts on its own. Sit back.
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
