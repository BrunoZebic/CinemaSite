import type { PremierePhase } from "@/lib/premiere/types";

/**
 * - "stage": the whole player goes full screen, with curtain and overlays.
 * - "video-only": iPhone. Only the bare video can, inside the system's player.
 * - "none": this browser cannot do either.
 */
export type PlayerFullscreenMode = "stage" | "video-only" | "none";

type FullscreenCapabilities = {
  document: { fullscreenEnabled?: boolean; webkitFullscreenEnabled?: boolean };
  element: { requestFullscreen?: unknown; webkitRequestFullscreen?: unknown };
  video: { webkitEnterFullscreen?: unknown };
};

export function detectPlayerFullscreenMode({
  document,
  element,
  video,
}: FullscreenCapabilities): PlayerFullscreenMode {
  if (
    (document.fullscreenEnabled && element.requestFullscreen) ||
    (document.webkitFullscreenEnabled && element.webkitRequestFullscreen)
  ) {
    return "stage";
  }
  return video.webkitEnterFullscreen ? "video-only" : "none";
}

/** The film is running and the curtain has come to rest, fully open. */
export function isCurtainFullyOpen(params: {
  /** The phase the stage shows, which waits for the picture. */
  stagePhase: PremierePhase;
  isStageMoving: boolean;
}): boolean {
  return params.stagePhase === "LIVE" && !params.isStageMoving;
}

/** False means: do not show a button, it would do nothing or drop the curtain. */
export function canOfferFullscreen(params: {
  mode: PlayerFullscreenMode;
  isCurtainOpen: boolean;
  /** The system's player refuses a video whose metadata has not loaded. */
  hasVideoMetadata: boolean;
}): boolean {
  if (params.mode === "video-only") {
    return params.isCurtainOpen && params.hasVideoMetadata;
  }
  return params.mode === "stage";
}
