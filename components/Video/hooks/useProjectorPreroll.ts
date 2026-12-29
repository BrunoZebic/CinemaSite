"use client";

import { useEffect, useState } from "react";
import { PROJECTOR_PREROLL_MS } from "@/lib/premiere/presentation";
import type { PremierePhase } from "@/lib/premiere/types";

const MAX_TIMER_MS = 60 * 60 * 1000;

/**
 * True during the last seconds of WAITING, while the projector is run up.
 * Reads the scheduled start; it never moves it, and it ends with WAITING.
 */
export function useProjectorPreroll(params: {
  phase: PremierePhase;
  premiereStartUnixMs: number | null;
  serverOffsetMs: number;
}): boolean {
  const { phase, premiereStartUnixMs, serverOffsetMs } = params;
  const [startedFor, setStartedFor] = useState<number | null>(null);

  useEffect(() => {
    if (phase !== "WAITING" || premiereStartUnixMs === null) {
      return;
    }

    let timer = 0;
    const arm = () => {
      const remainingMs =
        premiereStartUnixMs -
        PROJECTOR_PREROLL_MS -
        (Date.now() + serverOffsetMs);
      // Long waits are re-armed in steps: one setTimeout overflows at 24.8 days.
      timer = window.setTimeout(
        remainingMs > MAX_TIMER_MS
          ? arm
          : () => setStartedFor(premiereStartUnixMs),
        Math.min(MAX_TIMER_MS, Math.max(0, remainingMs)),
      );
    };
    arm();
    return () => window.clearTimeout(timer);
  }, [phase, premiereStartUnixMs, serverOffsetMs]);

  return phase === "WAITING" && startedFor === premiereStartUnixMs;
}
