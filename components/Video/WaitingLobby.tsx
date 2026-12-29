"use client";

import { MarqueeSign } from "@/components/MarqueeCountdown";
import { FILM_LEADER_SECONDS } from "@/lib/premiere/countdown";
import { useCountdownSeconds } from "@/lib/premiere/use-countdown-seconds";

type WaitingLobbyProps = {
  premiereStartUnixMs: number;
  serverOffsetMs: number;
};

/** The film leader: one number and one turn of the hand per second. */
function FilmLeader({ seconds }: { seconds: number }) {
  return (
    <div className="film-leader" data-testid="film-leader" aria-hidden="true">
      {/* A new key per second restarts the hand exactly with the number. */}
      <div key={seconds} className="film-leader-sweep">
        <span className="film-leader-half is-right" />
        <span className="film-leader-half is-left" />
        <span className="film-leader-hand" />
      </div>
      <div className="film-leader-marks" />
      <span className="film-leader-number">{seconds}</span>
    </div>
  );
}

/** What viewers who are inside see on the closed curtain before the film. */
export default function WaitingLobby({
  premiereStartUnixMs,
  serverOffsetMs,
}: WaitingLobbyProps) {
  const seconds = useCountdownSeconds(premiereStartUnixMs, serverOffsetMs);
  const isLeaderRunning = seconds !== null && seconds <= FILM_LEADER_SECONDS;

  return (
    <>
      <div
        className="video-waiting-lobby"
        data-testid="waiting-lobby-overlay"
        data-leader-running={String(isLeaderRunning)}
      >
        <span className="ceremony-roman">Act I · Inside the Hall</span>
        <p className="video-waiting-title">You&apos;re In. Take Your Seat.</p>
        {/* The header already carries the countdown for screen readers. */}
        <div aria-hidden="true">
          <MarqueeSign seconds={seconds} />
        </div>
        <p className="video-waiting-copy">It starts on its own. Sit back.</p>
      </div>
      {/* At zero only the lamp's light stays on the cloth (.optical-throw). */}
      {isLeaderRunning && seconds > 0 ? <FilmLeader seconds={seconds} /> : null}
    </>
  );
}
