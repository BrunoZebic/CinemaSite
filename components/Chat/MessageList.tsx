"use client";

import {
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { avatarColorFromSeed, identitySignature } from "@/lib/identity";
import type { ChatMessage } from "@/lib/chat/types";

const BOTTOM_THRESHOLD_PX = 48;

type MessageListProps = {
  messages: ChatMessage[];
  currentUserSignature: string | null;
  onReport: (message: ChatMessage) => void;
  onMute: (message: ChatMessage) => void;
  onHostMute: (message: ChatMessage) => void;
  onHostRemove: (message: ChatMessage) => void;
  isHost: boolean;
};

function messageSignature(message: ChatMessage): string {
  return identitySignature({
    nickname: message.nickname,
    avatarSeed: message.avatarSeed,
  });
}

function isNearBottom(listElement: HTMLUListElement): boolean {
  const distance =
    listElement.scrollHeight - listElement.scrollTop - listElement.clientHeight;
  return distance <= BOTTOM_THRESHOLD_PX;
}

export default function MessageList({
  messages,
  currentUserSignature,
  onReport,
  onMute,
  onHostMute,
  onHostRemove,
  isHost,
}: MessageListProps) {
  const listRef = useRef<HTMLUListElement | null>(null);
  const bottomRef = useRef<HTMLLIElement | null>(null);
  const hasInitialAutoScrollDoneRef = useRef(false);
  const previousMessageCountRef = useRef(0);
  const userPinnedToBottomRef = useRef(true);
  const [userPinnedToBottom, setUserPinnedToBottom] = useState(true);
  const [isNearBottomState, setIsNearBottomState] = useState(true);
  const [pendingNewCount, setPendingNewCount] = useState(0);

  useEffect(() => {
    userPinnedToBottomRef.current = userPinnedToBottom;
  }, [userPinnedToBottom]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    bottomRef.current?.scrollIntoView({
      behavior,
      block: "end",
    });
  }, []);

  const evaluateNearBottom = useCallback(() => {
    const listElement = listRef.current;
    if (!listElement) {
      return true;
    }

    return isNearBottom(listElement);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const previousCount = previousMessageCountRef.current;
      const addedCount = Math.max(0, messages.length - previousCount);
      previousMessageCountRef.current = messages.length;

      if (messages.length === 0) {
        hasInitialAutoScrollDoneRef.current = false;
        setUserPinnedToBottom(true);
        setIsNearBottomState(true);
        setPendingNewCount(0);
        return;
      }

      if (!hasInitialAutoScrollDoneRef.current) {
        hasInitialAutoScrollDoneRef.current = true;
        scrollToBottom("auto");
        setUserPinnedToBottom(true);
        setIsNearBottomState(true);
        setPendingNewCount(0);
        return;
      }

      if (userPinnedToBottomRef.current) {
        scrollToBottom("smooth");
        setIsNearBottomState(true);
        setPendingNewCount(0);
        return;
      }

      if (addedCount > 0) {
        setPendingNewCount((current) => current + addedCount);
      }

      const nearBottom = evaluateNearBottom();
      setIsNearBottomState((current) =>
        current === nearBottom ? current : nearBottom,
      );
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [evaluateNearBottom, messages.length, scrollToBottom]);

  useEffect(() => {
    const listElement = listRef.current;
    if (!listElement || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => {
      const nearBottom = evaluateNearBottom();
      setIsNearBottomState((current) =>
        current === nearBottom ? current : nearBottom,
      );

      if (userPinnedToBottomRef.current) {
        scrollToBottom("auto");
        setPendingNewCount(0);
      }
    });

    observer.observe(listElement);
    return () => {
      observer.disconnect();
    };
  }, [evaluateNearBottom, scrollToBottom]);

  const handleListScroll = useCallback(() => {
    const nearBottom = evaluateNearBottom();
    setIsNearBottomState((current) =>
      current === nearBottom ? current : nearBottom,
    );

    if (nearBottom) {
      setUserPinnedToBottom((current) => (current ? current : true));
      setPendingNewCount((current) => (current === 0 ? current : 0));
      return;
    }

    setUserPinnedToBottom((current) => (current ? false : current));
  }, [evaluateNearBottom]);

  const handleJumpToLatest = useCallback(() => {
    scrollToBottom("smooth");
    setUserPinnedToBottom(true);
    setIsNearBottomState(true);
    setPendingNewCount(0);
  }, [scrollToBottom]);

  if (messages.length === 0) {
    return (
      <div className="message-list-shell">
        <div className="message-empty">
          The hall is hushed.
          <br />
          Pass the first note down the row.
        </div>
      </div>
    );
  }

  return (
    <div className="message-list-shell">
      <ul className="message-list" ref={listRef} onScroll={handleListScroll}>
        {messages.map((message) => {
          const signature = messageSignature(message);
          const isSelf = currentUserSignature === signature;
          const speakerStyle = {
            "--speaker-tone": avatarColorFromSeed(message.avatarSeed),
          } as CSSProperties;

          return (
            <li
              className={`message-item${isSelf ? " is-self" : ""}`}
              key={message.id}
              style={speakerStyle}
            >
              <article className="message-body">
                <div className="message-meta">
                  <span className="message-name">{message.nickname}</span>
                  <div className="message-meta-right">
                    <div className="message-actions-inline" role="group">
                      <button
                        className="message-action-text"
                        type="button"
                        onClick={() => onReport(message)}
                        aria-label={`Report message from ${message.nickname}`}
                        title="Report"
                      >
                        flag
                      </button>
                      {!isSelf ? (
                        <button
                          className="message-action-text"
                          type="button"
                          onClick={() => onMute(message)}
                          aria-label={`Mute ${message.nickname}`}
                          title="Mute"
                        >
                          mute
                        </button>
                      ) : null}
                      {isHost && !isSelf ? (
                        <button
                          className="message-action-text"
                          type="button"
                          onClick={() => onHostMute(message)}
                          aria-label={`Host mute ${message.nickname}`}
                          title="Host Mute"
                        >
                          host mute
                        </button>
                      ) : null}
                      {isHost ? (
                        <button
                          className="message-action-text danger"
                          type="button"
                          onClick={() => onHostRemove(message)}
                          aria-label="Remove message"
                          title="Remove"
                        >
                          remove
                        </button>
                      ) : null}
                    </div>
                    <span className="message-time">
                      {new Date(message.ts).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false,
                      })}
                    </span>
                  </div>
                </div>
                <p className="message-text">{message.text}</p>
              </article>
            </li>
          );
        })}
        <li className="message-bottom-anchor" ref={bottomRef} aria-hidden />
      </ul>
      {pendingNewCount > 0 && !isNearBottomState ? (
        <button
          className="message-jump-latest"
          type="button"
          onClick={handleJumpToLatest}
        >
          Fresh notes below (+{pendingNewCount})
        </button>
      ) : null}
    </div>
  );
}
