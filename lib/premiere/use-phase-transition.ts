"use client";

import { useEffect, useState } from "react";
import {
  transitionKindForPhases,
  type PhaseTransitionKind,
  type PhaseVisualState,
} from "@/lib/premiere/presentation";
import type { PremierePhase } from "@/lib/premiere/types";

type UsePhaseTransitionResult = {
  transitionKind: PhaseTransitionKind;
  phaseVisualState: PhaseVisualState;
};

/**
 * `durationMs` may be one number or one per transition kind. Pass a stable
 * reference: a new object restarts the running transition timer.
 */
export function usePhaseTransition(
  phase: PremierePhase,
  durationMs: number | Record<PhaseTransitionKind, number>,
): UsePhaseTransitionResult {
  const [current, setCurrent] = useState<{
    phase: PremierePhase;
    transitionKind: PhaseTransitionKind;
  }>({ phase, transitionKind: "none" });

  // Derived during render so the new phase never paints a frame without its
  // transition (that frame would show the settled end state, e.g. full black).
  if (current.phase !== phase) {
    setCurrent({
      phase,
      transitionKind: transitionKindForPhases(current.phase, phase),
    });
  }

  const { transitionKind } = current;
  const activeDurationMs =
    typeof durationMs === "number" ? durationMs : durationMs[transitionKind];

  useEffect(() => {
    if (transitionKind === "none") {
      return;
    }
    const clearTimer = window.setTimeout(() => {
      setCurrent({ phase, transitionKind: "none" });
    }, activeDurationMs);
    return () => window.clearTimeout(clearTimer);
  }, [activeDurationMs, phase, transitionKind]);

  return {
    transitionKind,
    phaseVisualState: transitionKind === "none" ? "steady" : "transitioning",
  };
}
