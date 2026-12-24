"use client";

import { FormEvent, useState } from "react";

type HostAuthInlineProps = {
  room: string;
  isHost: boolean;
  onSuccess: () => Promise<void> | void;
};

function KeyIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="5.25"
        cy="8"
        r="2.75"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M8 8h6M11.5 8v2.25M13.5 8v1.6"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function HostAuthInline({
  room,
  isHost,
  onSuccess,
}: HostAuthInlineProps) {
  const [open, setOpen] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (isHost) {
    return (
      <span className="host-active-mark" title="Host controls enabled">
        <KeyIcon className="usher-key-icon" />
        <span>Host</span>
      </span>
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passphrase.trim()) {
      setError("Enter host passphrase.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`/api/rooms/${room}/host-auth`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ passphrase: passphrase.trim() }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        setError(payload?.error ?? "Host auth failed.");
        return;
      }
      await onSuccess();
      setOpen(false);
      setPassphrase("");
    } catch {
      setError("Network error during host auth.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="host-auth-box">
      <button
        className={`usher-trigger${open ? " is-open" : ""}`}
        type="button"
        aria-expanded={open}
        aria-label={open ? "Close host unlock" : "Unlock host controls"}
        onClick={() => {
          setOpen((current) => !current);
          setError(null);
        }}
      >
        <KeyIcon className="usher-key-icon" />
        <span>Host</span>
      </button>
      {open ? (
        <div className="host-auth-popover">
          <form className="host-auth-form" onSubmit={handleSubmit}>
            <input
              className="identity-input"
              type="password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              placeholder="Host passphrase"
              aria-label="Host passphrase"
              autoFocus
              disabled={submitting}
            />
            {error ? <p className="identity-error">{error}</p> : null}
            <button className="ticket-admit" type="submit" disabled={submitting}>
              {submitting ? "Checking..." : "Unlock"}
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
