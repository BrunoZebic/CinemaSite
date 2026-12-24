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
const TOUCH_TOGGLE_COOLDOWN_MS = 350;

type PlayerShellPointerEvent = PointerEvent<HTMLDivElement>;
type PlayerShellFocusEvent = FocusEvent<HTMLDivElement>;

function isInteractiveControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest(".video-controls, .scrub-control, button, input"));
}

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
  const lastRevealedAtRef = useRef<number>(0);
  const isVisibleRef = useRef<boolean>(false);
  const [isPlayerChromeVisible, setIsPlayerChromeVisible] = useState(false);
  const [prevChromeContext, setPrevChromeContext] = useState({
    showPlayerChrome,
    isPresentationFullscreen,
  });

  if (
    prevChromeContext.showPlayerChrome !== showPlayerChrome ||
    prevChromeContext.isPresentationFullscreen !== isPresentationFullscreen
  ) {
    setPrevChromeContext({
      showPlayerChrome,
      isPresentationFullscreen,
    });
    if (!showPlayerChrome) {
      if (isPlayerChromeVisible) {
        setIsPlayerChromeVisible(false);
      }
    } else if (isPresentationFullscreen) {
      if (!isPlayerChromeVisible) {
        setIsPlayerChromeVisible(true);
      }
    } else if (prevChromeContext.showPlayerChrome !== showPlayerChrome) {
      if (isPlayerChromeVisible) {
        setIsPlayerChromeVisible(false);
      }
    }
  }

  useEffect(() => {
    isVisibleRef.current = isPlayerChromeVisible;
  }, [isPlayerChromeVisible]);

  const clearChromeHideTimer = useCallback(() => {
    if (chromeHideTimerRef.current === null) {
      return;
    }
    window.clearTimeout(chromeHideTimerRef.current);
    chromeHideTimerRef.current = null;
  }, []);

  const scheduleChromeHide = useCallback(
    (delayMs = PLAYER_CHROME_IDLE_TIMEOUT_MS) => {
      clearChromeHideTimer();
      chromeHideTimerRef.current = window.setTimeout(() => {
        setIsPlayerChromeVisible(false);
        chromeHideTimerRef.current = null;
      }, delayMs);
    },
    [clearChromeHideTimer],
  );

  const revealPlayerChrome = useCallback(
    (delayMs = PLAYER_CHROME_IDLE_TIMEOUT_MS) => {
      lastRevealedAtRef.current = Date.now();
      setIsPlayerChromeVisible(true);
      scheduleChromeHide(delayMs);
    },
    [scheduleChromeHide],
  );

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
        if (pending.autoHide) {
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
    showPlayerChrome,
  ]);

  useEffect(() => {
    return () => {
      pendingRevealRef.current = null;
      clearChromeHideTimer();
    };
  }, [clearChromeHideTimer]);

  const handlePlayerShellPointerEnter = useCallback(
    (event: PlayerShellPointerEvent) => {
      if (event.pointerType && event.pointerType !== "mouse") {
        return;
      }
      if (!showPlayerChrome) {
        if (isGestureDismissing) {
          pendingRevealRef.current = { autoHide: true };
        }
        return;
      }
      revealPlayerChrome();
    },
    [isGestureDismissing, revealPlayerChrome, showPlayerChrome],
  );

  const handlePlayerShellPointerMove = useCallback(
    (event: PlayerShellPointerEvent) => {
      if (event.pointerType && event.pointerType !== "mouse") {
        return;
      }
      if (!showPlayerChrome) {
        if (isGestureDismissing) {
          pendingRevealRef.current = { autoHide: true };
        }
        return;
      }
      revealPlayerChrome();
    },
    [isGestureDismissing, revealPlayerChrome, showPlayerChrome],
  );

  const handlePlayerShellPointerDownCapture = useCallback(
    (event: PlayerShellPointerEvent) => {
      const isMouse = !event.pointerType || event.pointerType === "mouse";
      if (!showPlayerChrome) {
        if (isGestureDismissing) {
          pendingRevealRef.current = { autoHide: true };
        }
        return;
      }

      if (!isMouse) {
        const tappedControl = isInteractiveControlTarget(event.target);
        if (
          !tappedControl &&
          isVisibleRef.current &&
          Date.now() - lastRevealedAtRef.current > TOUCH_TOGGLE_COOLDOWN_MS
        ) {
          clearChromeHideTimer();
          setIsPlayerChromeVisible(false);
          return;
        }
        revealPlayerChrome();
        return;
      }

      revealPlayerChrome();
    },
    [clearChromeHideTimer, isGestureDismissing, revealPlayerChrome, showPlayerChrome],
  );

  const handlePlayerShellPointerLeave = useCallback(() => {
    pendingRevealRef.current = null;
    if (!showPlayerChrome) {
      return;
    }
    clearChromeHideTimer();
    setIsPlayerChromeVisible(false);
  }, [clearChromeHideTimer, showPlayerChrome]);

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
      if (!showPlayerChrome) {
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
    [scheduleChromeHide, showPlayerChrome],
  );

  const playerChromeVisible = showPlayerChrome && isPlayerChromeVisible;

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
