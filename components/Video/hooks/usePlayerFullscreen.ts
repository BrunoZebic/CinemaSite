"use client";

import { type RefObject, useCallback, useEffect, useState } from "react";

type FullscreenDocument = Document & {
  webkitExitFullscreen?: () => void;
  webkitFullscreenElement?: Element | null;
};

type WebkitFullscreenDiv = HTMLDivElement & {
  webkitRequestFullscreen?: () => void;
};

type WebkitFullscreenVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitRequestFullscreen?: () => void;
};

export function usePlayerFullscreen(
  playerShellRef: RefObject<HTMLDivElement | null>,
  getVideoElement: () => HTMLVideoElement | null,
) {
  const [isPresentationFullscreen, setIsPresentationFullscreen] = useState(false);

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

  const handleFullscreen = useCallback(() => {
    const playerShell = playerShellRef.current;
    const video = getVideoElement();
    if (!playerShell && !video) {
      return;
    }

    const fullscreenDocument = document as FullscreenDocument;
    const shellElement = playerShell as WebkitFullscreenDiv | null;
    const activeFullscreenElement =
      document.fullscreenElement ?? fullscreenDocument.webkitFullscreenElement ?? null;

    if (playerShell && activeFullscreenElement === playerShell) {
      if (document.exitFullscreen) {
        void document.exitFullscreen();
        return;
      }
      fullscreenDocument.webkitExitFullscreen?.();
      return;
    }

    if (shellElement?.requestFullscreen) {
      void shellElement.requestFullscreen();
      return;
    }

    if (shellElement?.webkitRequestFullscreen) {
      shellElement.webkitRequestFullscreen();
      return;
    }

    if (!video) {
      return;
    }

    if (video.requestFullscreen) {
      void video.requestFullscreen();
      return;
    }

    const webkitVideo = video as WebkitFullscreenVideo;
    if (webkitVideo.webkitRequestFullscreen) {
      webkitVideo.webkitRequestFullscreen();
    } else if (webkitVideo.webkitEnterFullscreen) {
      webkitVideo.webkitEnterFullscreen();
    }
  }, [getVideoElement, playerShellRef]);

  return {
    isPresentationFullscreen,
    handleFullscreen,
  };
}
