"use client";

import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type ComposerProps = {
  disabled: boolean;
  cooldownSeconds: number;
  maxChars: number;
  helperText?: string | null;
  onSend: (text: string) => Promise<void>;
};

export default function Composer({
  disabled,
  cooldownSeconds,
  maxChars,
  helperText,
  onSend,
}: ComposerProps) {
  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const normalized = useMemo(() => draft.replace(/\s+/g, " ").trim(), [draft]);
  const overLimit = normalized.length > maxChars;
  const sendDisabled =
    disabled || isSending || overLimit || !normalized || cooldownSeconds > 0;

  const charRatio = Math.min(
    100,
    (normalized.length / Math.max(1, maxChars)) * 100,
  );
  const gaugeWidth =
    cooldownSeconds > 0
      ? Math.min(100, Math.max(8, (cooldownSeconds / 60) * 100))
      : charRatio;

  const statusText =
    cooldownSeconds > 0
      ? `Let the ink dry (${cooldownSeconds}s)`
      : helperText ?? `${normalized.length}/${maxChars}`;

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) {
      return;
    }

    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 96)}px`;
  }, [draft]);

  async function submit() {
    if (sendDisabled) {
      return;
    }

    setIsSending(true);
    try {
      await onSend(draft);
      setDraft("");
    } finally {
      setIsSending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <form className="composer" onSubmit={handleSubmit}>
      <div className="composer-baseline">
        <textarea
          ref={textareaRef}
          data-testid="chat-composer-input"
          className="composer-input"
          rows={1}
          maxLength={maxChars + 40}
          placeholder="Pass a whisper down the row..."
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          disabled={disabled || isSending}
        />
        <button
          className="composer-send"
          type="submit"
          disabled={sendDisabled}
          aria-label="Send message"
          title="Send"
        >
          ↵
        </button>
      </div>
      <div className="ink-gauge" aria-hidden="true">
        <span
          className={`ink-gauge-fill${overLimit ? " is-over" : ""}${
            cooldownSeconds > 0 ? " is-cooldown" : ""
          }`}
          style={{ width: `${gaugeWidth}%` }}
        />
      </div>
      <p className="composer-meta">{statusText}</p>
    </form>
  );
}
