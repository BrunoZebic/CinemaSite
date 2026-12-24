"use client";

import {
  type FocusEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

const PLAYER_CHROME_IDLE_TIMEOUT_MS = 3000;

type PlayerShellPointerEvent = PointerEvent<HTMLDivElement>;
type PlayerShellFocusEvent = FocusEvent<HTMLDivElement>;

export function usePlayerChromeAutoHide(params: {
  showPlayerChrome: boolean;
  isPresentationFullscreen: boolean;
  isGestureDismissing?: boolean;
}) {
  const {
    showPlayerChrome,
    isPresentationFullscreen,
    isGestureDismissing = false,
  } = params;
  const chromeHideTimerRef = useRef<number | null>(null);
  const pendingRevealRef = useRef<{ autoHide: boolean } | null>(null);
  const [shouldAutoHideChrome, setShouldAutoHideChrome] = useState(false);
  const [isPlayerChromeVisible, setIsPlayerChromeVisible] = useState(false);
  const [prevChromeContext, setPrevChromeContext] = useState({
    showPlayerChrome,
    shouldAutoHideChrome,
    isPresentationFullscreen,
  });

  if (
    prevChromeContext.showPlayerChrome !== showPlayerChrome ||
    prevChromeContext.shouldAutoHideChrome !== shouldAutoHideChrome ||
    prevChromeContext.isPresentationFullscreen !== isPresentationFullscreen
  ) {
    setPrevChromeContext({
      showPlayerChrome,
      shouldAutoHideChrome,
      isPresentationFullscreen,
    });
    if (!showPlayerChrome) {
      if (isPlayerChromeVisible) {
        setIsPlayerChromeVisible(false);
      }
    } else if (!shouldAutoHideChrome) {
      if (!isPlayerChromeVisible) {
        setIsPlayerChromeVisible(true);
      }
    } else if (isPresentationFullscreen) {
      if (!isPlayerChromeVisible) {
        setIsPlayerChromeVisible(true);
      }
    } else if (
      prevChromeContext.showPlayerChrome !== showPlayerChrome ||
      prevChromeContext.shouldAutoHideChrome !== shouldAutoHideChrome
    ) {
      if (isPlayerChromeVisible) {
        setIsPlayerChromeVisible(false);
      }
    }
  }

  const clearChromeHideTimer = useCallback(() => {
    if (chromeHideTimerRef.current === null) {
      return;
    }
    window.clearTimeout(chromeHideTimerRef.current);
    chromeHideTimerRef.current = null;
  }, []);

  const scheduleChromeHide = useCallback(
    (delayMs = PLAYER_CHROME_IDLE_TIMEOUT_MS) => {
      if (!shouldAutoHideChrome) {
        return;
      }
      clearChromeHideTimer();
      chromeHideTimerRef.current = window.setTimeout(() => {
        setIsPlayerChromeVisible(false);
        chromeHideTimerRef.current = null;
      }, delayMs);
    },
    [clearChromeHideTimer, shouldAutoHideChrome],
  );

  const revealPlayerChrome = useCallback(
    (delayMs = PLAYER_CHROME_IDLE_TIMEOUT_MS) => {
      setIsPlayerChromeVisible(true);
      scheduleChromeHide(delayMs);
    },
    [scheduleChromeHide],
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const media = window.matchMedia("(hover: hover) and (pointer: fine)");
    const syncAutoHideMode = () => {
      setShouldAutoHideChrome(media.matches);
    };

    syncAutoHideMode();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", syncAutoHideMode);
      return () => media.removeEventListener("change", syncAutoHideMode);
    }

    media.addListener(syncAutoHideMode);
    return () => media.removeListener(syncAutoHideMode);
  }, []);

  useEffect(() => {
    if (!showPlayerChrome) {
      clearChromeHideTimer();
      if (!isGestureDismissing) {
        pendingRevealRef.current = null;
      }
      return;
    }

    const pending = pendingRevealRef.current;
    if (pending) {
      pendingRevealRef.current = null;
      const revealTimer = window.setTimeout(() => {
        if (pending.autoHide && shouldAutoHideChrome) {
          revealPlayerChrome();
        } else {
          clearChromeHideTimer();
          setIsPlayerChromeVisible(true);
        }
      }, 0);
      return () => {
        window.clearTimeout(revealTimer);
        clearChromeHideTimer();
      };
    }

    if (!shouldAutoHideChrome) {
      clearChromeHideTimer();
      return;
    }
    if (isPresentationFullscreen) {
      scheduleChromeHide();
    }
    return () => {
      clearChromeHideTimer();
    };
  }, [
    clearChromeHideTimer,
    isGestureDismissing,
    isPresentationFullscreen,
    revealPlayerChrome,
    scheduleChromeHide,
    shouldAutoHideChrome,
    showPlayerChrome,
  ]);

  useEffect(() => {
    return () => {
      pendingRevealRef.current = null;
      clearChromeHideTimer();
    };
  }, [clearChromeHideTimer]);

  const handlePlayerShellPointerInteraction = useCallback(
    (event: PlayerShellPointerEvent) => {
      const isMouse = !event.pointerType || event.pointerType === "mouse";
      if (!showPlayerChrome) {
        if (isGestureDismissing) {
          pendingRevealRef.current = { autoHide: isMouse };
        }
        return;
      }
      if (!isMouse) {
        clearChromeHideTimer();
        setIsPlayerChromeVisible(true);
        return;
      }
      revealPlayerChrome();
    },
    [
      clearChromeHideTimer,
      isGestureDismissing,
      revealPlayerChrome,
      showPlayerChrome,
    ],
  );

  const handlePlayerShellPointerEnter = handlePlayerShellPointerInteraction;
  const handlePlayerShellPointerMove = handlePlayerShellPointerInteraction;
  const handlePlayerShellPointerDownCapture = handlePlayerShellPointerInteraction;

  const handlePlayerShellPointerLeave = useCallback(() => {
    pendingRevealRef.current = null;
    if (!showPlayerChrome || !shouldAutoHideChrome) {
      return;
    }
    clearChromeHideTimer();
    setIsPlayerChromeVisible(false);
  }, [clearChromeHideTimer, shouldAutoHideChrome, showPlayerChrome]);

  const handlePlayerShellFocusCapture = useCallback(() => {
    if (!showPlayerChrome) {
      if (isGestureDismissing) {
        pendingRevealRef.current = { autoHide: false };
      }
      return;
    }
    clearChromeHideTimer();
    setIsPlayerChromeVisible(true);
  }, [clearChromeHideTimer, isGestureDismissing, showPlayerChrome]);

  const handlePlayerShellBlurCapture = useCallback(
    (event: PlayerShellFocusEvent) => {
      if (!showPlayerChrome || !shouldAutoHideChrome) {
        return;
      }
      const nextFocused = event.relatedTarget;
      if (
        nextFocused instanceof Node &&
        event.currentTarget.contains(nextFocused)
      ) {
        return;
      }
      scheduleChromeHide(150);
    },
    [scheduleChromeHide, shouldAutoHideChrome, showPlayerChrome],
  );

  const playerChromeVisible =
    showPlayerChrome && (!shouldAutoHideChrome || isPlayerChromeVisible);

  return {
    playerChromeVisible,
    revealPlayerChrome,
    handlePlayerShellPointerEnter,
    handlePlayerShellPointerMove,
    handlePlayerShellPointerDownCapture,
    handlePlayerShellPointerLeave,
    handlePlayerShellFocusCapture,
    handlePlayerShellBlurCapture,
  };
}
