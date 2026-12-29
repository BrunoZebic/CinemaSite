"use client";

import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
  identityForSignature,
  isValidNickname,
  type Identity,
} from "@/lib/identity";

type InviteGateModalProps = {
  open: boolean;
  room: string;
  /** False when the viewer already has access and only a signature is missing. */
  needsInviteCode: boolean;
  identity: Identity | null;
  onAdmitted: (identity: Identity) => Promise<void> | void;
};

type TicketError = {
  field: "code" | "signature";
  message: string;
};

/**
 * Phone keyboards cover fixed elements instead of shrinking them. Fitting the
 * layer to the visible area keeps every field and the button reachable.
 */
function useFitToVisibleArea(open: boolean) {
  const layerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) {
      return;
    }

    let lastHeight = viewport.height;
    const fit = () => {
      const layer = layerRef.current;
      if (!layer) {
        return;
      }
      if (viewport.scale > 1.01) {
        // Pinch zoom, not a keyboard.
        layer.style.top = "";
        layer.style.height = "";
        return;
      }

      layer.style.top = `${viewport.offsetTop}px`;
      layer.style.height = `${viewport.height}px`;
      if (viewport.height < lastHeight && layer.contains(document.activeElement)) {
        document.activeElement?.scrollIntoView({ block: "center" });
      }
      lastHeight = viewport.height;
    };

    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, [open]);

  return layerRef;
}

export default function InviteGateModal({
  open,
  room,
  needsInviteCode,
  identity,
  onAdmitted,
}: InviteGateModalProps) {
  const [inviteCode, setInviteCode] = useState("");
  // null = untouched, so a remembered signature shows until it is edited.
  const [signatureDraft, setSignatureDraft] = useState<string | null>(null);
  const [error, setError] = useState<TicketError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const signatureInputRef = useRef<HTMLInputElement | null>(null);
  const layerRef = useFitToVisibleArea(open);

  const signature = signatureDraft ?? identity?.nickname ?? "";

  useEffect(() => {
    if (error) {
      const input = error.field === "code" ? codeInputRef : signatureInputRef;
      input.current?.focus();
    }
  }, [error]);

  if (!open) {
    return null;
  }

  function handleCodeKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && inviteCode.trim() && !signature.trim()) {
      event.preventDefault();
      signatureInputRef.current?.focus();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (needsInviteCode && !inviteCode.trim()) {
      setError({ field: "code", message: "The ticket’s still blank." });
      return;
    }
    if (!signature.trim()) {
      setError({
        field: "signature",
        message: "The usher can’t seat an unsigned ticket.",
      });
      return;
    }
    if (!isValidNickname(signature)) {
      setError({
        field: "signature",
        message: "Two to twenty plain letters (A–Z) or numbers will do nicely.",
      });
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (needsInviteCode) {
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
          setError({
            field: "code",
            message:
              payload?.error ?? "The usher tilts their head — try another word.",
          });
          return;
        }
      }

      await onAdmitted(identityForSignature(signature, identity));
      setInviteCode("");
      setSignatureDraft(null);
    } catch {
      setError({
        field: needsInviteCode ? "code" : "signature",
        message: "Couldn’t reach the box office — try once more.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  const errorNote = error ? (
    <p id="ticket-error" className="identity-error" role="alert">
      {error.message}
    </p>
  ) : null;

  return (
    <>
      <div className="identity-backdrop" />
      <div className="identity-modal" ref={layerRef}>
        <div
          className="admission-ticket slide-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ticket-title"
        >
          <div className="ticket-main">
            <div className="ticket-inner-frame">
              <div className="ticket-masthead">
                <span className="ticket-stars" aria-hidden="true">★</span>
                <span className="ticket-theater-name">Cinéma Grand Palais</span>
                <span className="ticket-stars" aria-hidden="true">★</span>
              </div>
              <p className="ticket-eyebrow">Tonight’s Showing · One Seat Held</p>
              <h2 className="ticket-title" id="ticket-title">
                Evening Picture
              </h2>
              <div className="ticket-details-row" aria-hidden="true">
                <span>ORCHESTRA</span>
                <span>ROW A</span>
                <span>SEAT 07</span>
                <span>HALL {room.toUpperCase()}</span>
              </div>
              <p className="ticket-copy">
                {needsInviteCode
                  ? "Scribble the secret word, then sign with the name you’d like beside your whispers in the dark."
                  : "Your seat is held. Sign with the name you’d like beside your whispers in the dark."}
              </p>
              <form className="ticket-form" onSubmit={handleSubmit} noValidate>
                {needsInviteCode ? (
                  <div>
                    <label className="ticket-field">
                      <span className="identity-label">The Word</span>
                      <input
                        ref={codeInputRef}
                        data-testid="invite-code-input"
                        className="identity-input ticket-handwritten-input"
                        value={inviteCode}
                        onChange={(event) => {
                          setInviteCode(event.target.value);
                          setError(null);
                        }}
                        onKeyDown={handleCodeKeyDown}
                        placeholder="whisper it here..."
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        enterKeyHint={signature.trim() ? "go" : "next"}
                        required
                        aria-invalid={error?.field === "code"}
                        aria-describedby={
                          error?.field === "code" ? "ticket-error" : undefined
                        }
                        disabled={submitting}
                      />
                    </label>
                    {error?.field === "code" ? errorNote : null}
                  </div>
                ) : null}
                <div>
                  <label className="ticket-field">
                    <span className="identity-label">Your Signature</span>
                    <span className="ticket-signature-line">
                      <span className="ticket-signature-mark" aria-hidden="true">
                        ×
                      </span>
                      <input
                        ref={signatureInputRef}
                        data-testid="identity-nickname-input"
                        className="identity-input ticket-handwritten-input"
                        value={signature}
                        onChange={(event) => {
                          setSignatureDraft(event.target.value);
                          setError(null);
                        }}
                        placeholder="sign here..."
                        maxLength={20}
                        autoComplete="off"
                        autoCapitalize="words"
                        autoCorrect="off"
                        spellCheck={false}
                        enterKeyHint="go"
                        autoFocus={!needsInviteCode}
                        required
                        aria-invalid={error?.field === "signature"}
                        aria-describedby={
                          error?.field === "signature" ? "ticket-error" : undefined
                        }
                        disabled={submitting}
                      />
                    </span>
                  </label>
                  {error?.field === "signature" ? errorNote : null}
                </div>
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
                    {submitting
                      ? "Tearing stub..."
                      : needsInviteCode
                        ? "Hand to Usher"
                        : "Take Your Seat"}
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
