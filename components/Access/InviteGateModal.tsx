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
      setError("Enter an invite code.");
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
        setError(payload?.error ?? "Invite validation failed.");
        return;
      }

      await onSuccess();
      setInviteCode("");
    } catch {
      setError("Network error while validating invite.");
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
            <p className="ticket-eyebrow">Admit One · Synchronized Premiere</p>
            <h2 className="ticket-title">Screening Admission</h2>
            <p className="ticket-copy">
              This screening is by invitation only. Present your access code at
              the door to enter the hall.
            </p>
            <form onSubmit={handleSubmit}>
              <label className="ticket-field">
                <span className="identity-label">Invite Code</span>
                <input
                  data-testid="invite-code-input"
                  className="identity-input"
                  value={inviteCode}
                  onChange={(event) => setInviteCode(event.target.value)}
                  placeholder="Enter access code"
                  autoComplete="off"
                  disabled={submitting}
                />
              </label>
              {error ? <p className="identity-error">{error}</p> : null}
              <button
                data-testid="invite-submit"
                className="ticket-admit"
                type="submit"
                disabled={submitting}
              >
                {submitting ? "Validating..." : "Present Ticket"}
              </button>
            </form>
          </div>
          <div className="ticket-stub" aria-hidden="true">
            <span className="stub-no">NO. 01</span>
            <span className="stub-vert">Grand Palais</span>
            <span className="stub-no">ROW A</span>
          </div>
        </div>
      </div>
    </>
  );
}
