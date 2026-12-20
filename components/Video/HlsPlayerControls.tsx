"use client";

import {
  ClosedCaptionsIcon,
  FullscreenEnterIcon,
  FullscreenExitIcon,
  VolumeMutedIcon,
  VolumeOnIcon,
} from "@/components/PremiereControlIcons";
import type { PremierePhase } from "@/lib/premiere/types";

type HlsPlayerControlsProps = {
  phase: PremierePhase;
  showPlayerChrome: boolean;
  scrubEnabled: boolean;
  isMuted: boolean;
  volume: number;
  hasSubtitleTrack: boolean;
  subtitlesEnabled: boolean;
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

  return (
    <>
      <div className="video-controls">
        <button
          type="button"
          className={`player-icon-button${!isMuted ? " is-active" : ""}`}
          aria-label={isMuted ? "Unmute" : "Mute"}
          title={isMuted ? "Unmute" : "Mute"}
          onClick={() => {
            onRevealChrome();
            onToggleMute();
          }}
        >
          {isMuted ? (
            <VolumeMutedIcon className="ui-icon" />
          ) : (
            <VolumeOnIcon className="ui-icon" />
          )}
        </button>
        <label className="volume-control">
          <input
            type="range"
            aria-label="Volume"
            min={0}
            max={1}
            step={0.01}
            value={isMuted ? 0 : volume}
            onChange={(event) => {
              onRevealChrome();
              onVolumeChange(Number(event.currentTarget.value));
            }}
          />
        </label>
        <div className="video-controls-actions-right">
          {hasSubtitleTrack && phase !== "SILENCE" ? (
            <button
              type="button"
              className={`player-icon-button subtitle-toggle-btn${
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
              <ClosedCaptionsIcon className="ui-icon" />
            </button>
          ) : null}
          <button
            type="button"
            className="player-icon-button"
            data-testid="fullscreen-toggle"
            aria-label={isPresentationFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            title={isPresentationFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            onClick={() => {
              onRevealChrome();
              onFullscreen();
            }}
          >
            {isPresentationFullscreen ? (
              <FullscreenExitIcon className="ui-icon" />
            ) : (
              <FullscreenEnterIcon className="ui-icon" />
            )}
          </button>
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
