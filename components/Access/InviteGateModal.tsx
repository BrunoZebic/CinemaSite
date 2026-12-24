"use client";

import { FormEvent, useState } from "react";

type InviteGateModalProps = {
  open: boolean;
  room: string;
  onSuccess: () => Promise<void> | void;
};

export default function InviteGateModal({
  open,
  room,
  onSuccess,
}: InviteGateModalProps) {
  const [inviteCode, setInviteCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!open) {
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!inviteCode.trim()) {
      setError("The ticket’s still blank.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`/api/rooms/${room}/access`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          inviteCode: inviteCode.trim(),
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        setError(payload?.error ?? "The usher tilts their head — try another word.");
        return;
      }

      await onSuccess();
      setInviteCode("");
    } catch {
      setError("Couldn’t reach the box office — try once more.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="identity-backdrop" />
      <div className="identity-modal">
        <div className="admission-ticket slide-in">
          <div className="ticket-main">
            <div className="ticket-inner-frame">
              <div className="ticket-masthead">
                <span className="ticket-stars" aria-hidden="true">★</span>
                <span className="ticket-theater-name">Cinéma Grand Palais</span>
                <span className="ticket-stars" aria-hidden="true">★</span>
              </div>
              <p className="ticket-eyebrow">Tonight’s Showing · One Seat Held</p>
              <h2 className="ticket-title">Evening Picture</h2>
              <div className="ticket-details-row" aria-hidden="true">
                <span>ORCHESTRA</span>
                <span>ROW A</span>
                <span>SEAT 07</span>
                <span>HALL {room.toUpperCase()}</span>
              </div>
              <p className="ticket-copy">
                The usher waits by the velvet rope. Scribble the secret word on
                your ticket and we’ll tear the stub.
              </p>
              <form onSubmit={handleSubmit}>
                <label className="ticket-field">
                  <span className="identity-label">The Word</span>
                  <input
                    data-testid="invite-code-input"
                    className="identity-input ticket-handwritten-input"
                    value={inviteCode}
                    onChange={(event) => setInviteCode(event.target.value)}
                    placeholder="whisper it here..."
                    autoComplete="off"
                    disabled={submitting}
                  />
                </label>
                {error ? <p className="identity-error">{error}</p> : null}
                <div className="ticket-footer-row">
                  <span className="ticket-stamp" aria-hidden="true">
                    ADMIT ONE · NO REWINDS
                  </span>
                  <button
                    data-testid="invite-submit"
                    className="ticket-admit"
                    type="submit"
                    disabled={submitting}
                  >
                    {submitting ? "Tearing stub..." : "Hand to Usher"}
                  </button>
                </div>
              </form>
            </div>
          </div>
          <div className="ticket-stub" aria-hidden="true">
            <span className="stub-serial">№ 004182</span>
            <span className="stub-vert">Admit One · Grand Palais</span>
            <span className="stub-seat">
              ROW A{" "}
              <br />
              SEAT 07
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
