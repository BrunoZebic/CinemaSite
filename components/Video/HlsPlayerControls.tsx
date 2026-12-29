"use client";

import type { PremierePhase } from "@/lib/premiere/types";

const FADER_TICKS = 16;

type HlsPlayerControlsProps = {
  phase: PremierePhase;
  showPlayerChrome: boolean;
  scrubEnabled: boolean;
  isMuted: boolean;
  volume: number;
  hasSubtitleTrack: boolean;
  subtitlesEnabled: boolean;
  isFullscreenOffered: boolean;
  isPresentationFullscreen: boolean;
  playerTime: number;
  playerDuration: number;
  onRevealChrome: () => void;
  onToggleMute: () => void;
  onVolumeChange: (nextVolume: number) => void;
  onSubtitleToggle: () => void;
  onFullscreen: () => void;
  onScrub: (nextTime: number) => void;
};

export default function HlsPlayerControls({
  phase,
  showPlayerChrome,
  scrubEnabled,
  isMuted,
  volume,
  hasSubtitleTrack,
  subtitlesEnabled,
  isFullscreenOffered,
  isPresentationFullscreen,
  playerTime,
  playerDuration,
  onRevealChrome,
  onToggleMute,
  onVolumeChange,
  onSubtitleToggle,
  onFullscreen,
  onScrub,
}: HlsPlayerControlsProps) {
  if (!showPlayerChrome) {
    return null;
  }

  const effectiveVolume = isMuted ? 0 : volume;
  const litTicks = Math.round(effectiveVolume * FADER_TICKS);

  return (
    <>
      <div className="video-controls">
        <div className="bench-group">
          <button
            type="button"
            className={`bench-cmd${!isMuted ? " is-active" : ""}`}
            data-testid="mute-toggle"
            aria-label={isMuted ? "Unmute" : "Mute"}
            title={isMuted ? "Unmute" : "Mute"}
            onClick={() => {
              onRevealChrome();
              onToggleMute();
            }}
          >
            {isMuted ? "Muted" : "Sound"}
          </button>
          <div className="optical-fader">
            {Array.from({ length: FADER_TICKS }, (_, index) => {
              const tickNumber = index + 1;
              const isLit = tickNumber <= litTicks;
              const isMajor = tickNumber % 4 === 0;
              return (
                <span
                  key={tickNumber}
                  aria-hidden="true"
                  data-lit={String(isLit)}
                  className={`fader-tick${isLit ? " is-lit" : ""}${
                    isMajor ? " is-major" : ""
                  }`}
                  onClick={() => {
                    onRevealChrome();
                    onVolumeChange(tickNumber / FADER_TICKS);
                  }}
                />
              );
            })}
            <input
              type="range"
              className="optical-fader-input"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.01}
              value={effectiveVolume}
              onChange={(event) => {
                onRevealChrome();
                onVolumeChange(Number(event.currentTarget.value));
              }}
            />
          </div>
        </div>
        <div className="video-controls-actions-right bench-group">
          {hasSubtitleTrack && phase !== "SILENCE" ? (
            <>
              <button
                type="button"
                className={`bench-cmd subtitle-toggle-btn${
                  subtitlesEnabled ? " active" : ""
                }`}
                data-testid="subtitle-toggle"
                aria-label={subtitlesEnabled ? "Disable captions" : "Enable captions"}
                aria-pressed={subtitlesEnabled}
                title={subtitlesEnabled ? "Disable captions" : "Enable captions"}
                onClick={() => {
                  onRevealChrome();
                  onSubtitleToggle();
                }}
              >
                Captions
              </button>
              {isFullscreenOffered ? (
                <span className="bench-div" aria-hidden="true" />
              ) : null}
            </>
          ) : null}
          {isFullscreenOffered ? (
            <button
              type="button"
              className="bench-cmd"
              data-testid="fullscreen-toggle"
              aria-label={isPresentationFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              title={isPresentationFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              onClick={() => {
                onRevealChrome();
                onFullscreen();
              }}
            >
              {isPresentationFullscreen ? "Exit" : "Full"}
            </button>
          ) : null}
        </div>
      </div>
      {scrubEnabled ? (
        <label className="scrub-control">
          <span>Rehearsal Scrub</span>
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.floor(playerDuration || 1))}
            step={1}
            value={Math.floor(playerTime)}
            onChange={(event) => {
              onRevealChrome();
              onScrub(Number(event.currentTarget.value));
            }}
          />
        </label>
      ) : null}
    </>
  );
}
