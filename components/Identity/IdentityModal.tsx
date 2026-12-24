"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  createIdentity,
  isValidNickname,
  normalizeNickname,
  type Identity,
} from "@/lib/identity";

type IdentityModalProps = {
  open: boolean;
  onSave: (identity: Identity) => void;
};

export default function IdentityModal({ open, onSave }: IdentityModalProps) {
  const [nickname, setNickname] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) {
    return null;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = normalizeNickname(nickname);

    if (!isValidNickname(normalized)) {
      setError("Two to twenty letters or numbers will do nicely.");
      return;
    }

    setError(null);
    onSave(createIdentity(normalized));
  }

  const modalContent = (
    <>
      <div className="identity-backdrop" />
      <div className="identity-modal">
        <div className="seating-card slide-in">
          <div className="aperture-reg tl" aria-hidden="true" />
          <div className="aperture-reg tr" aria-hidden="true" />
          <div className="aperture-reg bl" aria-hidden="true" />
          <div className="aperture-reg br" aria-hidden="true" />
          <p className="ticket-eyebrow">The Guestbook</p>
          <h2 className="ticket-title">Who&apos;s in Row A?</h2>
          <p className="ticket-copy">
            No memberships, no dossiers — just the pen name you&apos;d like
            beside your whispers in the dark.
          </p>
          <form onSubmit={handleSubmit}>
            <label className="ticket-field">
              <span className="identity-label">Sign Here</span>
              <input
                data-testid="identity-nickname-input"
                className="identity-input seating-handwritten-input"
                ref={inputRef}
                value={nickname}
                onChange={(event) => setNickname(event.target.value)}
                placeholder="your pen name..."
                maxLength={20}
                autoComplete="off"
              />
            </label>
            {error ? <p className="identity-error">{error}</p> : null}
            <button
              data-testid="identity-submit"
              className="ticket-admit"
              type="submit"
            >
              Take Your Seat
            </button>
          </form>
        </div>
      </div>
    </>
  );

  if (typeof document === "undefined") {
    return null;
  }

  return createPortal(modalContent, document.body);
}
