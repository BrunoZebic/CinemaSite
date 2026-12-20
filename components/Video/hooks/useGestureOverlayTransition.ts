"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { GestureOverlayPhase } from "@/lib/video/hlsCoordinatorTypes";

const GESTURE_OVERLAY_ACCEPT_MS = 80;
const GESTURE_OVERLAY_EXIT_MS = 240;

export function useGestureOverlayTransition(params: {
  showSilenceBlackout: boolean;
  showPlaybackSurface: boolean;
  isGestureRequired: boolean;
}) {
  const { showSilenceBlackout, showPlaybackSurface, isGestureRequired } = params;
  const gestureOverlayAcceptTimerRef = useRef<number | null>(null);
  const gestureOverlayExitTimerRef = useRef<number | null>(null);
  const [dismissalPhase, setDismissalPhase] =
    useState<GestureOverlayPhase>("idle");

  const clearGestureOverlayTimers = useCallback(() => {
    if (gestureOverlayAcceptTimerRef.current) {
      window.clearTimeout(gestureOverlayAcceptTimerRef.current);
      gestureOverlayAcceptTimerRef.current = null;
    }
    if (gestureOverlayExitTimerRef.current) {
      window.clearTimeout(gestureOverlayExitTimerRef.current);
      gestureOverlayExitTimerRef.current = null;
    }
  }, []);

  const hideGestureOverlayImmediately = useCallback(() => {
    clearGestureOverlayTimers();
    setDismissalPhase("idle");
  }, [clearGestureOverlayTimers]);

  const beginGestureOverlayDismissal = useCallback(() => {
    clearGestureOverlayTimers();
    setDismissalPhase("accepting");
    gestureOverlayAcceptTimerRef.current = window.setTimeout(() => {
      setDismissalPhase("exiting");
      gestureOverlayExitTimerRef.current = window.setTimeout(() => {
        setDismissalPhase("idle");
        gestureOverlayExitTimerRef.current = null;
      }, GESTURE_OVERLAY_EXIT_MS);
      gestureOverlayAcceptTimerRef.current = null;
    }, GESTURE_OVERLAY_ACCEPT_MS);
  }, [clearGestureOverlayTimers]);

  const shouldCancelDismissal =
    showSilenceBlackout || !showPlaybackSurface || isGestureRequired;

  if (shouldCancelDismissal && dismissalPhase !== "idle") {
    setDismissalPhase("idle");
  }

  useEffect(() => {
    if (shouldCancelDismissal) {
      clearGestureOverlayTimers();
    }
  }, [clearGestureOverlayTimers, shouldCancelDismissal]);

  useEffect(() => {
    return () => {
      clearGestureOverlayTimers();
    };
  }, [clearGestureOverlayTimers]);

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
    beginGestureOverlayDismissal,
    hideGestureOverlayImmediately,
  };
}
