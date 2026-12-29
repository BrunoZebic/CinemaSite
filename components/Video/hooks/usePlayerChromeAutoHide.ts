"use client";

import {
  type FocusEvent,
  type MouseEvent,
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
type PlayerShellMouseEvent = MouseEvent<HTMLDivElement>;

/** Some browsers and synthetic events leave the type empty; treat it as a mouse. */
function isMousePointer(event: PlayerShellPointerEvent): boolean {
  return !event.pointerType || event.pointerType === "mouse";
}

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
  const isTouchInputRef = useRef<boolean>(false);
  const isFingerDownRef = useRef<boolean>(false);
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
      if (isFingerDownRef.current) {
        // Someone is holding a control; the fade starts when the finger lifts.
        return;
      }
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

    // Leaving full screen by touch: no pointer will ever "leave" to hide them.
    if (
      isPresentationFullscreen ||
      (isTouchInputRef.current && isVisibleRef.current)
    ) {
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
      if (!isMousePointer(event)) {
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
      if (!isMousePointer(event)) {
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
      isTouchInputRef.current = !isMousePointer(event);
      isFingerDownRef.current = isTouchInputRef.current;
      if (isTouchInputRef.current) {
        // Whether this is a tap is known at the click. Until the finger lifts,
        // only keep the controls from fading under it.
        clearChromeHideTimer();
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
    [clearChromeHideTimer, isGestureDismissing, revealPlayerChrome, showPlayerChrome],
  );

  const handlePlayerShellPointerEndCapture = useCallback(
    (event: PlayerShellPointerEvent) => {
      if (isMousePointer(event)) {
        return;
      }
      isFingerDownRef.current = false;
      if (isVisibleRef.current) {
        scheduleChromeHide();
      }
    },
    [scheduleChromeHide],
  );

  /**
   * Touch and pen: a tap shows the controls, the next one hides them. It has to
   * be the click. Showing them any earlier puts buttons under a finger that is
   * still down, and the same tap would press one.
   */
  const handlePlayerShellClick = useCallback(
    (event: PlayerShellMouseEvent) => {
      if (!isTouchInputRef.current) {
        return;
      }
      if (!showPlayerChrome) {
        if (isGestureDismissing) {
          pendingRevealRef.current = { autoHide: true };
        }
        return;
      }
      if (
        isVisibleRef.current &&
        !isInteractiveControlTarget(event.target) &&
        Date.now() - lastRevealedAtRef.current > TOUCH_TOGGLE_COOLDOWN_MS
      ) {
        clearChromeHideTimer();
        setIsPlayerChromeVisible(false);
        return;
      }
      revealPlayerChrome();
    },
    [clearChromeHideTimer, isGestureDismissing, revealPlayerChrome, showPlayerChrome],
  );

  const handlePlayerShellPointerLeave = useCallback(
    (event: PlayerShellPointerEvent) => {
      // A finger "leaves" every time it lifts; only a mouse means it.
      if (!isMousePointer(event)) {
        return;
      }
      pendingRevealRef.current = null;
      if (!showPlayerChrome) {
        return;
      }
      clearChromeHideTimer();
      setIsPlayerChromeVisible(false);
    },
    [clearChromeHideTimer, showPlayerChrome],
  );

  const handlePlayerShellFocusCapture = useCallback(
    (event: PlayerShellFocusEvent) => {
      // Focus that a finger leaves behind must not pin the controls open.
      const isLeftByTouch =
        isTouchInputRef.current && !event.target.matches(":focus-visible");
      if (!showPlayerChrome) {
        if (isGestureDismissing) {
          pendingRevealRef.current = { autoHide: isLeftByTouch };
        }
        return;
      }
      if (isLeftByTouch) {
        revealPlayerChrome();
        return;
      }
      clearChromeHideTimer();
      setIsPlayerChromeVisible(true);
    },
    [clearChromeHideTimer, isGestureDismissing, revealPlayerChrome, showPlayerChrome],
  );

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
    handlePlayerShellPointerEndCapture,
    handlePlayerShellPointerLeave,
    handlePlayerShellClick,
    handlePlayerShellFocusCapture,
    handlePlayerShellBlurCapture,
  };
}
