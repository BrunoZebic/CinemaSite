"use client";

import { useEffect, useState } from "react";
import { secondsUntil } from "@/lib/premiere/countdown";

/**
 * Whole seconds until `targetUnixMs` on the server-corrected clock, updated on
 * the exact second. Null until the browser has taken over from the server.
 */
export function useCountdownSeconds(
  targetUnixMs: number,
  serverOffsetMs: number,
): number | null {
  const [seconds, setSeconds] = useState<number | null>(null);

  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const nowUnixMs = Date.now() + serverOffsetMs;
      const next = secondsUntil(targetUnixMs, nowUnixMs);
      setSeconds(next);
      if (next > 0) {
        const untilNextSecondMs = targetUnixMs - nowUnixMs - (next - 1) * 1000;
        timer = window.setTimeout(tick, Math.max(1, untilNextSecondMs));
      }
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [targetUnixMs, serverOffsetMs]);

  return seconds;
}
