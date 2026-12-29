"use client";

import { useEffect, useState } from "react";
import {
  CURTAIN_HOLD_MAX_MS,
  createPictureWatch,
  startsCurtainHold,
} from "@/lib/premiere/curtain";
import type { PremierePhase } from "@/lib/premiere/types";

/**
 * True from the moment the room turns LIVE until the film picture is moving, so
 * the curtain opens on a running film. It only observes playback. The hold ends
 * by itself: see CURTAIN_HOLD_MAX_MS and `canExpectPicture`.
 */
export function useCurtainHold(params: {
  phase: PremierePhase;
  /** False once there is no point in waiting, e.g. the player has given up. */
  canExpectPicture: boolean;
  getVideoElement: () => HTMLVideoElement | null;
}): boolean {
  const { phase, canExpectPicture, getVideoElement } = params;
  const [current, setCurrent] = useState({ phase, isHeld: false });

  // Derived during render: the first LIVE frame must already show the hold.
  const isHeld =
    canExpectPicture &&
    (current.phase === phase
      ? current.isHeld
      : startsCurtainHold(current.phase, phase));
  if (current.phase !== phase || current.isHeld !== isHeld) {
    setCurrent({ phase, isHeld });
  }

  useEffect(() => {
    if (!isHeld) {
      return;
    }
    const release = () =>
      setCurrent((latest) => ({ ...latest, isHeld: false }));
    const deadline = window.setTimeout(release, CURTAIN_HOLD_MAX_MS);

    const video = getVideoElement();
    const watch = createPictureWatch();
    const isPlaying = () =>
      Boolean(video && !video.paused && !video.seeking && !video.ended);

    let frameRequest = 0;
    const onFrame: VideoFrameRequestCallback = (_now, { mediaTime }) => {
      if (watch.onFrame(mediaTime, isPlaying())) {
        release();
        return;
      }
      frameRequest = video?.requestVideoFrameCallback(onFrame) ?? 0;
    };
    const canReportFrames =
      video !== null && "requestVideoFrameCallback" in video;
    if (canReportFrames) {
      frameRequest = video.requestVideoFrameCallback(onFrame);
    }
    const onTimeUpdate = () => {
      if (video && watch.onClock(video.currentTime, isPlaying())) {
        release();
      }
    };
    video?.addEventListener("timeupdate", onTimeUpdate);

    return () => {
      window.clearTimeout(deadline);
      video?.removeEventListener("timeupdate", onTimeUpdate);
      if (canReportFrames) {
        video.cancelVideoFrameCallback(frameRequest);
      }
    };
  }, [getVideoElement, isHeld]);

  return isHeld;
}
