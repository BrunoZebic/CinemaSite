"use client";

import {
  type RefObject,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  canOfferFullscreen,
  detectPlayerFullscreenMode,
  type PlayerFullscreenMode,
} from "@/lib/video/playerFullscreen";

type FullscreenDocument = Document & {
  webkitExitFullscreen?: () => void;
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
};

type WebkitFullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => void;
};

type WebkitFullscreenVideo = HTMLVideoElement & {
  webkitDisplayingFullscreen?: boolean;
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
};

const subscribeToNothing = () => () => {};
const readFullscreenMode = (): PlayerFullscreenMode =>
  detectPlayerFullscreenMode({
    document: document as FullscreenDocument,
    element: HTMLElement.prototype as WebkitFullscreenElement,
    video: HTMLVideoElement.prototype as WebkitFullscreenVideo,
  });
const readServerFullscreenMode = (): PlayerFullscreenMode => "none";

export function usePlayerFullscreen(params: {
  playerShellRef: RefObject<HTMLDivElement | null>;
  getVideoElement: () => HTMLVideoElement | null;
  isCurtainOpen: boolean;
  hasVideoMetadata: boolean;
}) {
  const { playerShellRef, getVideoElement, isCurtainOpen, hasVideoMetadata } =
    params;
  const [isPresentationFullscreen, setIsPresentationFullscreen] = useState(false);
  const mode = useSyncExternalStore(
    subscribeToNothing,
    readFullscreenMode,
    readServerFullscreenMode,
  );

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    const fullscreenDocument = document as FullscreenDocument;
    const syncFullscreenState = () => {
      const playerShell = playerShellRef.current;
      const activeFullscreenElement =
        document.fullscreenElement ?? fullscreenDocument.webkitFullscreenElement ?? null;
      setIsPresentationFullscreen(
        Boolean(playerShell && activeFullscreenElement === playerShell),
      );
    };

    syncFullscreenState();
    document.addEventListener("fullscreenchange", syncFullscreenState);
    document.addEventListener(
      "webkitfullscreenchange",
      syncFullscreenState as EventListener,
    );
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreenState);
      document.removeEventListener(
        "webkitfullscreenchange",
        syncFullscreenState as EventListener,
      );
    };
  }, [playerShellRef]);

  // The system's player covers the curtain and SILENCE, so it ends with the film.
  useEffect(() => {
    if (mode !== "video-only" || isCurtainOpen) {
      return;
    }
    const video = getVideoElement() as WebkitFullscreenVideo | null;
    if (video?.webkitDisplayingFullscreen) {
      video.webkitExitFullscreen?.();
    }
  }, [getVideoElement, isCurtainOpen, mode]);

  const handleFullscreen = useCallback(() => {
    if (mode === "video-only") {
      (getVideoElement() as WebkitFullscreenVideo | null)?.webkitEnterFullscreen?.();
      return;
    }

    const playerShell = playerShellRef.current as WebkitFullscreenElement | null;
    if (mode === "none" || !playerShell) {
      return;
    }

    const fullscreenDocument = document as FullscreenDocument;
    const activeFullscreenElement =
      document.fullscreenElement ?? fullscreenDocument.webkitFullscreenElement ?? null;

    if (activeFullscreenElement === playerShell) {
      if (document.exitFullscreen) {
        void document.exitFullscreen();
        return;
      }
      fullscreenDocument.webkitExitFullscreen?.();
      return;
    }

    if (playerShell.requestFullscreen) {
      void playerShell.requestFullscreen();
      return;
    }
    playerShell.webkitRequestFullscreen?.();
  }, [getVideoElement, mode, playerShellRef]);

  return {
    isPresentationFullscreen,
    isFullscreenOffered: canOfferFullscreen({
      mode,
      isCurtainOpen,
      hasVideoMetadata,
    }),
    handleFullscreen,
  };
}
