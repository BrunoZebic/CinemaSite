"use client";

import { Fragment, useState } from "react";
import {
  countdownAnnouncement,
  countdownDigits,
  spokenCountdown,
  type CountdownUnit,
} from "@/lib/premiere/countdown";
import { useCountdownSeconds } from "@/lib/premiere/use-countdown-seconds";

const UNIT_LABELS: Record<CountdownUnit, string> = {
  days: "Days",
  hours: "Hrs",
  minutes: "Min",
  seconds: "Sec",
};
const UNLIT_SIGN: ReturnType<typeof countdownDigits> = [
  { unit: "minutes", digits: "--" },
  { unit: "seconds", digits: "--" },
];

/** One split-flap card: the old upper half falls, the new lower half lands. */
function FlipDigit({ digit }: { digit: string }) {
  const [shown, setShown] = useState({ digit, previous: digit });
  if (shown.digit !== digit) {
    setShown({ digit, previous: shown.digit });
  }
  const { previous } = shown;

  return (
    <span className="flip-digit">
      <span className="flip-half is-upper">{digit}</span>
      <span className="flip-half is-lower">{previous}</span>
      <span key={`fall-${digit}`} className="flip-half is-upper is-falling">
        {previous}
      </span>
      <span key={`land-${digit}`} className="flip-half is-lower is-landing">
        {digit}
      </span>
    </span>
  );
}

function FlipDigits({ seconds }: { seconds: number | null }) {
  const groups = seconds === null ? UNLIT_SIGN : countdownDigits(seconds);
  return (
    <span className="flip-row">
      {groups.map(({ unit, digits }, index) => (
        // Keyed by unit, so a group that drops out does not re-flip the others.
        <Fragment key={unit}>
          {index > 0 ? <span className="flip-colon">:</span> : null}
          <span className="flip-group" data-unit={unit}>
            <span className="flip-cards">
              {[...digits].map((digit, position) => (
                <FlipDigit key={digits.length - position} digit={digit} />
              ))}
            </span>
            <span className="flip-unit">{UNIT_LABELS[unit]}</span>
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** Large sign with running bulbs. Decorative: the header carries the words. */
export function MarqueeSign({ seconds }: { seconds: number | null }) {
  return (
    <div className="marquee-sign" data-testid="lobby-countdown">
      <svg className="marquee-bulbs" aria-hidden="true">
        {/* pathLength spaces the bulbs evenly around a sign of any size. */}
        <rect className="is-even" width="100%" height="100%" pathLength="112" />
        <rect className="is-odd" width="100%" height="100%" pathLength="112" />
      </svg>
      <span className="marquee-title">Film in</span>
      <FlipDigits seconds={seconds} />
    </div>
  );
}

type MarqueeCountdownProps = {
  targetUnixMs: number;
  serverOffsetMs: number;
  label: string;
  testId?: string;
};

/** Small sign for the header. Names itself, but does not announce each second. */
export default function MarqueeCountdown({
  targetUnixMs,
  serverOffsetMs,
  label,
  testId,
}: MarqueeCountdownProps) {
  const seconds = useCountdownSeconds(targetUnixMs, serverOffsetMs);

  return (
    <div
      className="countdown marquee-countdown"
      data-testid={testId}
      data-countdown-label={label}
    >
      <span
        role="timer"
        aria-live="off"
        aria-label={
          seconds === null ? label : `${label} ${spokenCountdown(seconds)}`
        }
        className="marquee-countdown-face"
      >
        <span className="countdown-label" aria-hidden="true">
          {label}
        </span>
        <span aria-hidden="true">
          <FlipDigits seconds={seconds} />
        </span>
      </span>
      <span className="sr-only" role="status">
        {seconds === null ? "" : countdownAnnouncement(seconds)}
      </span>
    </div>
  );
}
