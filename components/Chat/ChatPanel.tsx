"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MessageList from "@/components/Chat/MessageList";
import Composer from "@/components/Chat/Composer";
import IdentityModal from "@/components/Identity/IdentityModal";
import { muteUser, getMutedUsers } from "@/lib/chat/moderation";
import {
  createRoomRealtimeClient,
  type ChannelHealthStatus,
  type RoomRealtimeClient,
} from "@/lib/chat/realtime";
import {
  getRemainingCooldownSeconds,
  registerSentMessage,
  validateMessageBeforeSend,
} from "@/lib/chat/rateLimit";
import type { ChatMessage, HostActionEvent } from "@/lib/chat/types";
import {
  getStoredIdentity,
  identitySignature,
  saveIdentity,
  type Identity,
} from "@/lib/identity";
import type { ChatVisualState } from "@/lib/premiere/presentation";
import type { PremierePhase } from "@/lib/premiere/types";
import { hasSupabaseConfig } from "@/lib/supabaseClient";
import { useMounted } from "@/lib/useMounted";

const WATCHDOG_INTERVAL_MS = 30_000;

type ChatPanelProps = {
  room: string;
  roomScheduled: boolean;
  hasAccess: boolean;
  isHost: boolean;
  chatOpen: boolean;
  visualState: ChatVisualState;
  phase: PremierePhase;
  slowModeSeconds: number;
  maxMessageChars: number;
  onChannelHealthy?: () => Promise<void> | void;
  onChannelStatusChange?: (status: ChannelHealthStatus) => void;
};

function signatureForMessage(message: ChatMessage): string {
  return (
    message.signature ??
    identitySignature({
      nickname: message.nickname,
      avatarSeed: message.avatarSeed,
    })
  );
}

function appendUniqueMessage(
  current: ChatMessage[],
  incoming: ChatMessage,
): ChatMessage[] {
  if (current.some((message) => message.id === incoming.id)) {
    return current;
  }

  return [...current, incoming].sort((a, b) => a.ts - b.ts);
}

function friendlyChannelStatus(status: ChannelHealthStatus): string {
  if (status === "SUBSCRIBED") {
    return "Connected to room channel.";
  }
  if (status === "CHANNEL_ERROR") {
    return "Channel error. Reconnecting...";
  }
  if (status === "TIMED_OUT") {
    return "Realtime timed out. Reconnecting...";
  }
  if (status === "CLOSED") {
    return "Realtime closed. Reconnecting...";
  }
  return "Realtime disconnected.";
}

export default function ChatPanel({
  room,
  roomScheduled,
  hasAccess,
  isHost,
  chatOpen,
  visualState,
  phase,
  slowModeSeconds,
  maxMessageChars,
  onChannelHealthy,
  onChannelStatusChange,
}: ChatPanelProps) {
  const mounted = useMounted();
  const [identityOverride, setIdentityOverride] = useState<Identity | null>(
    null,
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [sessionMutedUsers, setSessionMutedUsers] = useState<Set<string>>(
    () => new Set<string>(),
  );
  const [hostMutedSignatures, setHostMutedSignatures] = useState<Set<string>>(
    () => new Set<string>(),
  );
  const [removedMessageIds, setRemovedMessageIds] = useState<Set<string>>(
    () => new Set<string>(),
  );
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [channelStatus, setChannelStatus] =
    useState<ChannelHealthStatus>("DISCONNECTED");
  const [reconnectAttempts, setReconnectAttempts] = useState(0);

  const realtimeClientRef = useRef<RoomRealtimeClient | null>(null);
  const hasConnectedOnceRef = useRef(false);
  const loadMessagesRequestIdRef = useRef(0);
  const reconnectingRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const realtimeConfigured = hasSupabaseConfig();

  const storedIdentity = useMemo(
    () => (mounted ? getStoredIdentity() : null),
    [mounted],
  );
  const identity = identityOverride ?? storedIdentity;

  const storedMutedUsers = useMemo(
    () => (mounted ? getMutedUsers() : new Set<string>()),
    [mounted],
  );

  const mutedUsers = useMemo(() => {
    const combined = new Set(storedMutedUsers);
    for (const muted of sessionMutedUsers) {
      combined.add(muted);
    }
    return combined;
  }, [storedMutedUsers, sessionMutedUsers]);

  const currentUserSignature = identity ? identitySignature(identity) : null;
  const mutedUsersRef = useRef(mutedUsers);
  const hostMutedRef = useRef(hostMutedSignatures);
  const removedMessageIdsRef = useRef(removedMessageIds);

  useEffect(() => {
    mutedUsersRef.current = mutedUsers;
  }, [mutedUsers]);

  useEffect(() => {
    hostMutedRef.current = hostMutedSignatures;
  }, [hostMutedSignatures]);

  useEffect(() => {
    removedMessageIdsRef.current = removedMessageIds;
  }, [removedMessageIds]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const applyModerationEvent = useCallback((event: HostActionEvent) => {
    if (event.actionType === "mute_signature" && event.targetSignature) {
      setHostMutedSignatures((current) => {
        const next = new Set(current);
        next.add(event.targetSignature as string);
        return next;
      });
      return;
    }

    if (event.actionType === "unmute_signature" && event.targetSignature) {
      setHostMutedSignatures((current) => {
        const next = new Set(current);
        next.delete(event.targetSignature as string);
        return next;
      });
      return;
    }

    if (event.actionType === "remove_message" && event.targetMessageId) {
      setRemovedMessageIds((current) => {
        const next = new Set(current);
        next.add(event.targetMessageId as string);
        return next;
      });
    }
  }, []);

  const loadMessages = useCallback(async () => {
    const requestId = ++loadMessagesRequestIdRef.current;
    try {
      const response = await fetch(`/api/rooms/${room}/messages?limit=100`, {
        cache: "no-store",
      });
      if (!response.ok || requestId !== loadMessagesRequestIdRef.current) {
        return;
      }

      const payload = (await response.json()) as {
        messages?: ChatMessage[];
        mutedSignatures?: string[];
        removedMessageIds?: string[];
      };
      if (requestId !== loadMessagesRequestIdRef.current) {
        return;
      }

      const nextMessages = Array.isArray(payload.messages)
        ? payload.messages
        : [];
      const nextMutedSignatures = Array.isArray(payload.mutedSignatures)
        ? payload.mutedSignatures.filter(
            (signature): signature is string => typeof signature === "string",
          )
        : [];
      const nextRemovedMessageIds = Array.isArray(payload.removedMessageIds)
        ? payload.removedMessageIds.filter(
            (messageId): messageId is string => typeof messageId === "string",
          )
        : [];

      setHostMutedSignatures(new Set(nextMutedSignatures));
      setRemovedMessageIds(new Set(nextRemovedMessageIds));
      setMessages(nextMessages);
    } catch (error) {
      console.error(error);
    }
  }, [room]);

  const reconnectWithBackoff = useCallback(async () => {
    if (reconnectingRef.current) {
      return;
    }

    reconnectingRef.current = true;
    try {
      const attempt = reconnectAttemptsRef.current;
      const delayMs = Math.min(30_000, Math.max(1000, 2 ** attempt * 1000));
      if (attempt > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      }

      reconnectAttemptsRef.current += 1;
      setReconnectAttempts(reconnectAttemptsRef.current);
      realtimeClientRef.current?.reconnect();
    } finally {
      reconnectingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!realtimeClientRef.current) {
      realtimeClientRef.current = createRoomRealtimeClient();
    }
    const client = realtimeClientRef.current;

    hasConnectedOnceRef.current = false;
    if (!mounted || !roomScheduled || !hasAccess || !realtimeConfigured) {
      client.disconnect();
      return;
    }

    client.connect({
      room,
      onMessage: (incoming) => {
        if (incoming.room !== room) {
          return;
        }

        const signature = signatureForMessage(incoming);
        if (
          mutedUsersRef.current.has(signature) ||
          hostMutedRef.current.has(signature) ||
          removedMessageIdsRef.current.has(incoming.id)
        ) {
          return;
        }

        setMessages((current) => appendUniqueMessage(current, incoming));
      },
      onModeration: (event) => {
        if (event.room !== room) {
          return;
        }
        applyModerationEvent(event);
      },
      onStatusChange: (status) => {
        setChannelStatus(status);
        onChannelStatusChange?.(status);
      },
      onHealthy: () => {
        reconnectAttemptsRef.current = 0;
        setReconnectAttempts(0);

        if (!hasConnectedOnceRef.current) {
          hasConnectedOnceRef.current = true;
          return;
        }

        void onChannelHealthy?.();
        void loadMessages();
      },
    });

    return () => {
      hasConnectedOnceRef.current = false;
      client.disconnect();
    };
  }, [
    applyModerationEvent,
    hasAccess,
    loadMessages,
    mounted,
    onChannelHealthy,
    onChannelStatusChange,
    realtimeConfigured,
    room,
    roomScheduled,
  ]);

  useEffect(() => {
    if (!mounted || !roomScheduled || !hasAccess || !realtimeConfigured) {
      return;
    }

    void loadMessages();
    return () => {
      loadMessagesRequestIdRef.current += 1;
    };
  }, [hasAccess, loadMessages, mounted, realtimeConfigured, roomScheduled]);

  useEffect(() => {
    if (!mounted || !roomScheduled || !hasAccess || !realtimeConfigured) {
      return;
    }

    const timer = window.setInterval(() => {
      const status = realtimeClientRef.current?.getStatus() ?? "DISCONNECTED";
      if (status !== "SUBSCRIBED") {
        void reconnectWithBackoff();
      }
    }, WATCHDOG_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [hasAccess, mounted, realtimeConfigured, reconnectWithBackoff, roomScheduled]);

  const cooldownSeconds = useMemo(() => {
    if (!currentUserSignature) {
      return 0;
    }

    return getRemainingCooldownSeconds(room, slowModeSeconds, clockMs);
  }, [clockMs, currentUserSignature, room, slowModeSeconds]);

  const visibleMessages = useMemo(
    () =>
      messages.filter((message) => {
        const signature = signatureForMessage(message);
        return (
          !mutedUsers.has(signature) &&
          !hostMutedSignatures.has(signature) &&
          !removedMessageIds.has(message.id)
        );
      }),
    [hostMutedSignatures, messages, mutedUsers, removedMessageIds],
  );

  const composerDisabled =
    !mounted ||
    !identity ||
    !roomScheduled ||
    !hasAccess ||
    !chatOpen ||
    !realtimeConfigured;

  const connectionInfo = !mounted
    ? "Loading audience profile..."
    : !roomScheduled
      ? "Room not scheduled yet."
      : !hasAccess
        ? "Invite code required."
        : !realtimeConfigured
          ? "Realtime disabled. Add Supabase env vars."
          : reconnectAttempts > 0
            ? `${friendlyChannelStatus(channelStatus)} Retry #${reconnectAttempts}`
            : friendlyChannelStatus(channelStatus);

  const composerHelpText = !identity
    ? "Sign the guestbook to pass a note."
    : !hasAccess
      ? "Hand your ticket to the usher first."
      : !chatOpen
        ? phase === "SILENCE"
          ? "Shh — let the film linger."
          : phase === "WAITING"
            ? "Notes open once the curtain lifts."
            : "The hall is closed for tonight."
        : notice;

  async function handleSend(rawText: string): Promise<void> {
    if (!identity) {
      setNotice("Pick a nickname first.");
      return;
    }

    if (!roomScheduled || !hasAccess) {
      setNotice("Invite access required.");
      return;
    }

    if (!chatOpen) {
      setNotice("Chat is locked in this phase.");
      return;
    }

    const signature = identitySignature(identity);
    const validation = validateMessageBeforeSend({
      room,
      senderSignature: signature,
      text: rawText,
      slowModeSeconds,
      maxMessageChars,
    });

    if (!validation.ok) {
      setNotice(validation.message);
      setClockMs(Date.now());
      return;
    }

    const response = await fetch(`/api/rooms/${room}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nickname: identity.nickname,
        avatarSeed: identity.avatarSeed,
        text: validation.normalizedText,
      }),
    });

    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as
        | { error?: string }
        | null;
      setNotice(payload?.error ?? "Message rejected.");
      return;
    }

    const payload = (await response.json()) as {
      message?: ChatMessage;
    };
    const persistedMessage = payload.message;
    if (!persistedMessage) {
      setNotice("Message was not accepted.");
      return;
    }

    registerSentMessage({
      room,
      senderSignature: signature,
      normalizedText: persistedMessage.text,
      nowMs: persistedMessage.ts,
    });

    setClockMs(persistedMessage.ts);
    setMessages((current) => appendUniqueMessage(current, persistedMessage));
    setNotice(null);
  }

  function handleIdentitySave(nextIdentity: Identity): void {
    saveIdentity(nextIdentity);
    setIdentityOverride(nextIdentity);
    setNotice(null);
  }

  function handleReport(message: ChatMessage): void {
    setNotice(`Report queued for ${message.nickname} (placeholder).`);
  }

  function handleMute(message: ChatMessage): void {
    const signature = signatureForMessage(message);
    if (signature === currentUserSignature) {
      setNotice("You cannot mute yourself.");
      return;
    }

    muteUser(signature);
    setSessionMutedUsers((current) => {
      const next = new Set(current);
      next.add(signature);
      return next;
    });
    setNotice(`Muted ${message.nickname} on this device.`);
  }

  async function handleHostMute(message: ChatMessage): Promise<void> {
    if (!isHost) {
      return;
    }

    const targetSignature = signatureForMessage(message);
    const response = await fetch(`/api/rooms/${room}/host-actions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        actionType: "mute_signature",
        targetSignature,
      }),
    });

    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as
        | { error?: string }
        | null;
      setNotice(payload?.error ?? "Host mute failed.");
      return;
    }

    const payload = (await response.json()) as { event?: HostActionEvent };
    if (!payload.event) {
      setNotice("Host mute failed.");
      return;
    }

    applyModerationEvent(payload.event);
    setNotice(`Host muted ${message.nickname}.`);
  }

  async function handleHostRemove(message: ChatMessage): Promise<void> {
    if (!isHost) {
      return;
    }

    const response = await fetch(`/api/rooms/${room}/host-actions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        actionType: "remove_message",
        targetMessageId: message.id,
      }),
    });

    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as
        | { error?: string }
        | null;
      setNotice(payload?.error ?? "Remove action failed.");
      return;
    }

    const payload = (await response.json()) as { event?: HostActionEvent };
    if (!payload.event) {
      setNotice("Remove action failed.");
      return;
    }

    applyModerationEvent(payload.event);
    setNotice("Message removed by host.");
  }

  const ledgerTitle =
    phase === "DISCUSSION"
      ? "The Salon"
      : phase === "CLOSED"
        ? "The Archive"
        : "Whisper Margin";

  const showConnectionWarning =
    mounted &&
    (!realtimeConfigured ||
      reconnectAttempts > 0 ||
      !hasAccess ||
      !roomScheduled);

  return (
    <section
      className="chat-panel"
      data-testid="chat-panel"
      data-chat-open={String(chatOpen)}
      data-chat-phase={phase}
      data-chat-visual-state={visualState}
    >
      <div className="ledger-head">
        <div className="ledger-head-left">
          <span
            className={`ledger-conn-dot is-${channelStatus.toLowerCase()}`}
            title={connectionInfo}
            aria-label={connectionInfo}
          />
          <span className="ledger-title">{ledgerTitle}</span>
        </div>
        <span className="ledger-presence">
          {mounted && identity ? `Row A · ${identity.nickname}` : "In Lobby"}
        </span>
      </div>
      {showConnectionWarning ? (
        <p className="chat-status warn">{connectionInfo}</p>
      ) : null}
      {notice ? <p className="chat-status warn">{notice}</p> : null}
      <MessageList
        messages={visibleMessages}
        currentUserSignature={currentUserSignature}
        onReport={handleReport}
        onMute={handleMute}
        onHostMute={(message) => {
          void handleHostMute(message);
        }}
        onHostRemove={(message) => {
          void handleHostRemove(message);
        }}
        isHost={isHost}
      />
      <Composer
        disabled={composerDisabled}
        cooldownSeconds={cooldownSeconds}
        maxChars={maxMessageChars}
        helperText={composerHelpText}
        onSend={handleSend}
      />
      <IdentityModal
        open={mounted && hasAccess && !identity}
        onSave={handleIdentitySave}
      />
    </section>
  );
}
