"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import InviteGateModal from "@/components/Access/InviteGateModal";
import HostAuthInline from "@/components/Access/HostAuthInline";
import ChatPanel from "@/components/Chat/ChatPanel";
import Countdown from "@/components/Countdown";
import MarqueeCountdown from "@/components/MarqueeCountdown";
import {
  ChatBubbleIcon,
  CloseIcon,
} from "@/components/PremiereControlIcons";
import HlsSyncPlayer from "@/components/Video/HlsSyncPlayer";
import VideoSyncPlayer from "@/components/Video/VideoSyncPlayer";
import type {
  VideoSyncDebugState,
  VideoSyncPlayerHandle,
} from "@/components/Video/types";
import {
  computePremierePhase,
  getPhaseEndsAtUnixMs,
  isChatOpenForPhase,
} from "@/lib/premiere/phase";
import {
  badgeClassNameForPhase,
  chatVisualStateForPhase,
  ROOM_PHASE_TRANSITION_DURATION_MS,
} from "@/lib/premiere/presentation";
import { usePhaseTransition } from "@/lib/premiere/use-phase-transition";
import { unlockCinemaTransitionAudio } from "@/lib/video/cinemaTransitionSound";
import type { PremierePhase, RoomBootstrap } from "@/lib/premiere/types";
import { formatUnixDateTime } from "@/lib/premiereConfig";
import type { ChannelHealthStatus } from "@/lib/chat/realtime";
import {
  getStoredIdentity,
  saveIdentity,
  type Identity,
} from "@/lib/identity";
import { useMounted } from "@/lib/useMounted";

type PremiereShellProps = {
  room: string;
  initialBootstrap: RoomBootstrap;
};

const syncDebugEnabled = process.env.NEXT_PUBLIC_SYNC_DEBUG === "true";
const roomTransitionStyle = {
  "--ritual-room-transition-duration": `${ROOM_PHASE_TRANSITION_DURATION_MS}ms`,
} as CSSProperties;

const RITUAL_ACTS: ReadonlyArray<{
  phase: PremierePhase;
  roman: string;
  label: string;
}> = [
  { phase: "WAITING", roman: "I", label: "Waiting" },
  { phase: "LIVE", roman: "II", label: "Live" },
  { phase: "SILENCE", roman: "III", label: "Silence" },
  { phase: "DISCUSSION", roman: "IV", label: "Discussion" },
  { phase: "CLOSED", roman: "V", label: "Closed" },
];

function countdownLabelForPhase(phase: PremierePhase): string | null {
  if (phase === "WAITING") {
    return "Starts in";
  }
  if (phase === "LIVE") {
    return "Silence in";
  }
  if (phase === "SILENCE") {
    return "Discussion opens in";
  }
  if (phase === "DISCUSSION") {
    return "Room closes in";
  }
  return null;
}

function drawerTitleForPhase(phase: PremierePhase): string {
  if (phase === "DISCUSSION") {
    return "Salon Ledger";
  }
  if (phase === "CLOSED") {
    return "Archived Ledger";
  }
  return "Whisper Margin";
}

export default function PremiereShell({ room, initialBootstrap }: PremiereShellProps) {
  const mounted = useMounted();
  const videoRef = useRef<VideoSyncPlayerHandle | null>(null);
  const reconnectAtomicRef = useRef(false);
  const [bootstrap, setBootstrap] = useState(initialBootstrap);
  const [serverOffsetMs, setServerOffsetMs] = useState(
    initialBootstrap.serverNowUnixMs - Date.now(),
  );
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [desktopMarginCollapsed, setDesktopMarginCollapsed] = useState(false);
  const [demoPhaseSwitching, setDemoPhaseSwitching] = useState(false);
  const [syncDebugOpen, setSyncDebugOpen] = useState(false);
  const [syncDebugState, setSyncDebugState] = useState<VideoSyncDebugState | null>(
    null,
  );
  const [channelStatus, setChannelStatus] =
    useState<ChannelHealthStatus>("DISCONNECTED");

  const [signedIdentity, setSignedIdentity] = useState<Identity | null>(null);
  const storedIdentity = useMemo(
    () => (mounted ? getStoredIdentity() : null),
    [mounted],
  );
  const identity = signedIdentity ?? storedIdentity;

  const screening = bootstrap.screening;
  const phase = useMemo<PremierePhase>(() => {
    if (!screening) {
      return "WAITING";
    }
    return computePremierePhase(clockMs + serverOffsetMs, screening);
  }, [clockMs, screening, serverOffsetMs]);

  const hasAccess = bootstrap.hasAccess;
  const isHost = bootstrap.isHost;
  const chatOpen = Boolean(screening && hasAccess && isChatOpenForPhase(phase));
  const chatVisualState = chatVisualStateForPhase(phase);
  const isMarginCollapsed = phase === "LIVE" && desktopMarginCollapsed;
  const useHlsPlayer = screening?.videoProvider === "hls";
  const { phaseVisualState, transitionKind } = usePhaseTransition(
    phase,
    ROOM_PHASE_TRANSITION_DURATION_MS,
  );

  const refreshBootstrap = useCallback(async (): Promise<RoomBootstrap | null> => {
    const response = await fetch(`/api/rooms/${room}/bootstrap`, {
      cache: "no-store",
    });
    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as RoomBootstrap;
    setBootstrap(payload);
    setServerOffsetMs(payload.serverNowUnixMs - Date.now());
    return payload;
  }, [room]);

  const refreshServerTime = useCallback(async () => {
    const t0 = Date.now();
    const response = await fetch("/api/time", {
      cache: "no-store",
    });
    const t1 = Date.now();
    if (!response.ok) {
      return;
    }
    const payload = (await response.json()) as { serverNowUnixMs?: number };
    if (typeof payload.serverNowUnixMs !== "number") {
      return;
    }
    const estimatedServerNow =
      payload.serverNowUnixMs + Math.round((t1 - t0) / 2);
    setServerOffsetMs(estimatedServerNow - t1);
  }, []);

  const isDemoPhaseSwitcherEnabled =
    room.trim().toLowerCase() === "demo" && Boolean(screening) && hasAccess;

  const handleDemoPhaseSelect = useCallback(
    async (targetPhase: PremierePhase) => {
      if (!isDemoPhaseSwitcherEnabled || demoPhaseSwitching) {
        return;
      }

      unlockCinemaTransitionAudio();
      setDemoPhaseSwitching(true);
      try {
        const response = await fetch(`/api/rooms/${room}/demo-phase`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ phase: targetPhase }),
        });
        if (!response.ok) {
          return;
        }
        await refreshBootstrap();
        await videoRef.current?.resyncToCanonicalTime();
      } catch (error) {
        console.error(error);
      } finally {
        setDemoPhaseSwitching(false);
      }
    },
    [demoPhaseSwitching, isDemoPhaseSwitcherEnabled, refreshBootstrap, room],
  );

  const handleChannelHealthy = useCallback(async () => {
    if (reconnectAtomicRef.current) {
      return;
    }

    reconnectAtomicRef.current = true;
    try {
      await refreshBootstrap();
      await videoRef.current?.resyncToCanonicalTime();
    } finally {
      reconnectAtomicRef.current = false;
    }
  }, [refreshBootstrap]);

  const handleDebugStateChange = useCallback((next: VideoSyncDebugState) => {
    setSyncDebugState((current) => {
      if (
        current &&
        current.phase === next.phase &&
        current.playerTime === next.playerTime &&
        current.targetTime === next.targetTime &&
        current.drift === next.drift &&
        current.isDriftLoopActive === next.isDriftLoopActive &&
        current.serverOffsetMs === next.serverOffsetMs &&
        current.lastResyncAt === next.lastResyncAt &&
        current.channelStatus === next.channelStatus &&
        current.readyState === next.readyState &&
        current.buffering === next.buffering &&
        current.readinessStage === next.readinessStage &&
        current.recoveryState === next.recoveryState &&
        current.recoveryAttemptsWindow === next.recoveryAttemptsWindow &&
        current.lastErrorClass === next.lastErrorClass &&
        current.playbackStartState === next.playbackStartState &&
        current.autoplayBlocked === next.autoplayBlocked &&
        current.playIntentActive === next.playIntentActive &&
        current.playbackEngine === next.playbackEngine &&
        current.manifestParsed === next.manifestParsed &&
        current.nativeMetadataLoaded === next.nativeMetadataLoaded
      ) {
        return current;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClockMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!mounted) {
      return;
    }

    void refreshServerTime();
    const timer = window.setInterval(() => {
      void refreshServerTime();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [mounted, refreshServerTime]);

  useEffect(() => {
    if (chatVisualState === "hidden") {
      setMobileChatOpen(false);
    }
  }, [chatVisualState]);

  useEffect(() => {
    if (phase !== "LIVE") {
      setDesktopMarginCollapsed(false);
    }
  }, [phase]);

  const roomTitle = screening ? screening.title : `Room "${room}" not scheduled`;
  const countdownTarget = screening ? getPhaseEndsAtUnixMs(phase, screening) : null;
  const countdownLabel = countdownLabelForPhase(phase);
  const activeActIndex = RITUAL_ACTS.findIndex((act) => act.phase === phase);

  return (
    <div
      className="premiere-page"
      data-testid="premiere-shell"
      data-phase={phase}
      data-phase-visual-state={phaseVisualState}
      data-transition-kind={transitionKind}
      style={roomTransitionStyle}
    >
      <div className="hall-sconces" aria-hidden="true" />
      <div className="hall-grain" aria-hidden="true" />
      <div className="hall-curtain-l" aria-hidden="true" />
      <div className="hall-curtain-r" aria-hidden="true" />

      <header className="premiere-header slide-in">
        <div className="film-plaque">
          <span className="plaque-no">
            {screening?.premiereNumber
              ? `No. ${String(screening.premiereNumber).padStart(2, "0")}`
              : `Room · ${room}`}
          </span>
          <h1 className="premiere-title">{roomTitle}</h1>
        </div>

        <nav className="act-rail-steps" aria-label="Screening acts">
          {RITUAL_ACTS.map((act, index) => {
            const isActive = act.phase === phase;
            const isPast = activeActIndex > index;
            const stepClassName = `act-step${isActive ? " is-active" : ""}${
              isPast ? " is-past" : ""
            }${isDemoPhaseSwitcherEnabled ? " is-demo-clickable" : ""}`;
            return (
              <Fragment key={act.phase}>
                {index > 0 ? <span className="act-sep" aria-hidden="true" /> : null}
                {isDemoPhaseSwitcherEnabled ? (
                  <button
                    type="button"
                    className={stepClassName}
                    title={`Demo preview: jump to ${act.label} (${act.phase})`}
                    aria-label={`Jump demo screening to ${act.label}`}
                    aria-current={isActive ? "step" : undefined}
                    disabled={demoPhaseSwitching}
                    onClick={() => {
                      void handleDemoPhaseSelect(act.phase);
                    }}
                  >
                    {act.roman}
                  </button>
                ) : (
                  <span
                    className={stepClassName}
                    title={act.label}
                    aria-current={isActive ? "step" : undefined}
                  >
                    {act.roman}
                  </span>
                )}
              </Fragment>
            );
          })}
          {screening ? (
            <span
              className={`state-badge ${badgeClassNameForPhase(phase)}`}
              data-testid="phase-badge"
              data-phase={phase}
            >
              {phase}
            </span>
          ) : null}
        </nav>

        <div className="premiere-meta">
          {screening ? (
            <>
              {phase === "WAITING" ? (
                <p className="premiere-time">
                  {mounted
                    ? formatUnixDateTime(screening.premiereStartUnixMs)
                    : "Resolving local time..."}
                </p>
              ) : null}
              {countdownTarget && countdownLabel && phase === "WAITING" ? (
                <MarqueeCountdown
                  targetUnixMs={countdownTarget}
                  serverOffsetMs={serverOffsetMs}
                  label={countdownLabel}
                  testId="phase-countdown"
                />
              ) : countdownTarget && countdownLabel ? (
                <Countdown
                  targetUnixMs={countdownTarget}
                  label={countdownLabel}
                  testId="phase-countdown"
                />
              ) : null}
              <HostAuthInline
                room={room}
                isHost={isHost}
                onSuccess={() => {
                  void refreshBootstrap();
                }}
              />
            </>
          ) : (
            <p className="premiere-time">No screening is scheduled yet.</p>
          )}
        </div>
      </header>

      <div
        className="premiere-main"
        data-margin-collapsed={String(isMarginCollapsed)}
      >
        <section className="video-panel slide-in">
          {useHlsPlayer ? (
            <HlsSyncPlayer
              ref={videoRef}
              room={room}
              screening={screening}
              phase={phase}
              hasAccess={hasAccess}
              serverOffsetMs={serverOffsetMs}
              channelStatus={channelStatus}
              finalManifestUrl={bootstrap.finalManifestUrl}
              tokenExpiresAtUnixMs={bootstrap.tokenExpiresAtUnixMs}
              requiresPriming={bootstrap.requiresPriming}
              playbackConfigError={bootstrap.playbackConfigError}
              rehearsalScrubEnabled={bootstrap.rehearsalScrubEnabled}
              onBootstrapRefresh={refreshBootstrap}
              onDebugStateChange={handleDebugStateChange}
            />
          ) : (
            <VideoSyncPlayer
              ref={videoRef}
              room={room}
              screening={screening}
              phase={phase}
              hasAccess={hasAccess}
              serverOffsetMs={serverOffsetMs}
              channelStatus={channelStatus}
              onDebugStateChange={handleDebugStateChange}
            />
          )}
        </section>

        {phase === "LIVE" && screening ? (
          <button
            type="button"
            className="margin-rail-toggle"
            aria-pressed={isMarginCollapsed}
            aria-label={
              isMarginCollapsed
                ? "Show Whisper Margin"
                : "Collapse Whisper Margin"
            }
            title={
              isMarginCollapsed
                ? "Show Whisper Margin"
                : "Collapse Whisper Margin"
            }
            onClick={() => setDesktopMarginCollapsed((current) => !current)}
          >
            <span aria-hidden="true">{isMarginCollapsed ? "‹" : "›"}</span>
          </button>
        ) : null}

        <aside
          className={`chat-drawer ${mobileChatOpen ? "open" : ""}`}
          data-chat-visual-state={chatVisualState}
          data-chat-open={String(chatOpen)}
        >
          <div className="chat-drawer-head">
            <h3 className="chat-drawer-title">{drawerTitleForPhase(phase)}</h3>
            <button
              className="chat-close-btn"
              type="button"
              aria-label="Close chat"
              onClick={() => setMobileChatOpen(false)}
            >
              <CloseIcon className="ui-icon" />
            </button>
          </div>
          <ChatPanel
            key={`${room}:${hasAccess ? "access" : "locked"}`}
            room={room}
            roomScheduled={Boolean(screening)}
            hasAccess={hasAccess}
            identity={identity}
            isHost={isHost}
            chatOpen={chatOpen}
            visualState={chatVisualState}
            phase={phase}
            slowModeSeconds={screening?.slowModeSeconds ?? 60}
            maxMessageChars={screening?.maxMessageChars ?? 320}
            onChannelHealthy={handleChannelHealthy}
            onChannelStatusChange={setChannelStatus}
          />
        </aside>
      </div>

      {mobileChatOpen && chatVisualState !== "hidden" ? (
        <button
          className="chat-backdrop"
          type="button"
          aria-label="Close chat"
          onClick={() => setMobileChatOpen(false)}
        />
      ) : null}

      {chatVisualState !== "hidden" ? (
        <button
          className="chat-toggle"
          type="button"
          data-testid="chat-toggle"
          aria-label={mobileChatOpen ? "Close chat" : "Open chat"}
          aria-expanded={mobileChatOpen}
          onClick={() => setMobileChatOpen((current) => !current)}
        >
          <ChatBubbleIcon className="ui-icon" />
        </button>
      ) : null}

      <InviteGateModal
        open={mounted && Boolean(screening) && (!hasAccess || !identity)}
        room={room}
        needsInviteCode={!hasAccess}
        identity={identity}
        onAdmitted={async (nextIdentity) => {
          saveIdentity(nextIdentity);
          setSignedIdentity(nextIdentity);
          if (!hasAccess) {
            await refreshBootstrap();
          }
        }}
      />

      {syncDebugEnabled && syncDebugState ? (
        syncDebugOpen ? (
          <aside className="sync-debug-panel">
            <div className="sync-debug-head">
              <p className="sync-debug-title">Sync Debug</p>
              <button
                type="button"
                className="sync-debug-close"
                aria-label="Hide sync debug"
                onClick={() => setSyncDebugOpen(false)}
              >
                ×
              </button>
            </div>
            <p>phase: {syncDebugState.phase}</p>
            <p>playerTime: {syncDebugState.playerTime.toFixed(2)}</p>
            <p>targetTime: {syncDebugState.targetTime.toFixed(2)}</p>
            <p>drift: {syncDebugState.drift.toFixed(3)}</p>
            <p>channelStatus: {syncDebugState.channelStatus}</p>
            <p>isDriftLoopActive: {String(syncDebugState.isDriftLoopActive)}</p>
            <p>serverOffsetMs: {Math.round(syncDebugState.serverOffsetMs)}</p>
            <p>readyState: {syncDebugState.readyState ?? "n/a"}</p>
            <p>buffering: {String(syncDebugState.buffering ?? false)}</p>
            <p>readinessStage: {syncDebugState.readinessStage ?? "n/a"}</p>
            <p>recoveryState: {syncDebugState.recoveryState ?? "n/a"}</p>
            <p>playbackStartState: {syncDebugState.playbackStartState ?? "n/a"}</p>
            <p>autoplayBlocked: {String(syncDebugState.autoplayBlocked ?? false)}</p>
            <p>playIntentActive: {String(syncDebugState.playIntentActive ?? false)}</p>
            <p>playbackEngine: {syncDebugState.playbackEngine ?? "n/a"}</p>
            <p>manifestParsed: {String(syncDebugState.manifestParsed ?? false)}</p>
            <p>
              nativeMetadataLoaded:{" "}
              {String(syncDebugState.nativeMetadataLoaded ?? false)}
            </p>
            <p>
              recoveryAttemptsWindow: {syncDebugState.recoveryAttemptsWindow ?? "n/a"}
            </p>
            <p>lastErrorClass: {syncDebugState.lastErrorClass ?? "n/a"}</p>
            <p>
              lastResyncAt:{" "}
              {syncDebugState.lastResyncAt
                ? new Date(syncDebugState.lastResyncAt).toLocaleTimeString()
                : "n/a"}
            </p>
          </aside>
        ) : (
          <button
            type="button"
            className="sync-debug-toggle"
            aria-label="Show sync debug"
            onClick={() => setSyncDebugOpen(true)}
          >
            Debug · {syncDebugState.phase}
          </button>
        )
      ) : null}
    </div>
  );
}
