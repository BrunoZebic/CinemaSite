"use client";

import { useEffect, useMemo, useState } from "react";
import { useMounted } from "@/lib/useMounted";

type CountdownProps = {
  targetUnixMs: number;
  label?: string;
  testId?: string;
};

function getRemainingMs(targetUnixMs: number): number {
  if (!Number.isFinite(targetUnixMs)) {
    return 0;
  }
  return Math.max(0, targetUnixMs - Date.now());
}

function formatRemaining(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const padded = (value: number) => String(value).padStart(2, "0");
  if (days > 0) {
    return `${padded(days)}d ${padded(hours)} : ${padded(minutes)} : ${padded(seconds)}`;
  }
  return `${padded(hours)} : ${padded(minutes)} : ${padded(seconds)}`;
}

export default function Countdown({ targetUnixMs, label, testId }: CountdownProps) {
  const mounted = useMounted();
  const [remainingMs, setRemainingMs] = useState(0);

  useEffect(() => {
    if (!mounted) {
      return;
    }

    const tick = () => {
      setRemainingMs(getRemainingMs(targetUnixMs));
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [mounted, targetUnixMs]);

  const formatted = useMemo(() => {
    if (!mounted) {
      return "-- : -- : --";
    }

    return formatRemaining(remainingMs);
  }, [mounted, remainingMs]);

  return (
    <div
      className="countdown"
      role="timer"
      aria-live="off"
      data-testid={testId}
      data-countdown-label={label ?? undefined}
    >
      {label ? <span className="countdown-label">{label}</span> : null}
      <span className="countdown-time">{formatted}</span>
    </div>
  );
}
