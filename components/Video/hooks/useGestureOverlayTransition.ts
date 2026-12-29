"use client";

import { useCallback, useEffect, useState } from "react";
import type { GestureOverlayPhase } from "@/lib/video/hlsCoordinatorTypes";

// The doors give under the hand, then swing open while the viewer steps in.
// The .doorway transitions in globals.css run over the sum of both.
const GESTURE_OVERLAY_ACCEPT_MS = 120;
const GESTURE_OVERLAY_EXIT_MS = 1580;

export function useGestureOverlayTransition(params: {
  showSilenceBlackout: boolean;
  showPlaybackSurface: boolean;
  isGestureRequired: boolean;
}) {
  const { showSilenceBlackout, showPlaybackSurface, isGestureRequired } = params;
  const [dismissalPhase, setDismissalPhase] =
    useState<GestureOverlayPhase>("idle");
  const [hasEntered, setHasEntered] = useState(false);

  const hideGestureOverlayImmediately = useCallback(() => {
    setDismissalPhase("idle");
  }, []);

  // Called on the tap and again once playback was accepted. Whichever finds the
  // gesture no longer required opens the doors; the other changes nothing.
  const beginGestureOverlayDismissal = useCallback(() => {
    setDismissalPhase((current) => (current === "idle" ? "accepting" : current));
  }, []);

  const shouldCancelDismissal =
    showSilenceBlackout || !showPlaybackSurface || isGestureRequired;

  // A tap that was not accepted is reset before it is ever committed, so the
  // timers below only run for doors that really open.
  if (shouldCancelDismissal && dismissalPhase !== "idle") {
    setDismissalPhase("idle");
    if (dismissalPhase === "exiting") {
      setHasEntered(true);
    }
  }

  useEffect(() => {
    if (dismissalPhase === "idle") {
      return;
    }
    const timer = window.setTimeout(
      () => {
        if (dismissalPhase === "accepting") {
          setDismissalPhase("exiting");
          return;
        }
        setDismissalPhase("idle");
        setHasEntered(true);
      },
      dismissalPhase === "accepting"
        ? GESTURE_OVERLAY_ACCEPT_MS
        : GESTURE_OVERLAY_EXIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [dismissalPhase]);

  const isDismissing =
    !shouldCancelDismissal &&
    (dismissalPhase === "accepting" || dismissalPhase === "exiting");
  const isGestureOverlayMounted =
    !showSilenceBlackout &&
    showPlaybackSurface &&
    (isGestureRequired || isDismissing);
  const gestureOverlayPhase: GestureOverlayPhase = isDismissing
    ? dismissalPhase
    : "idle";

  return {
    isGestureOverlayMounted,
    gestureOverlayPhase,
    hasEntered,
    beginGestureOverlayDismissal,
    hideGestureOverlayImmediately,
  };
}
