import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  PLAYER_PHASE_TRANSITION_DURATIONS_MS,
  PLAYER_TRANSITION_CHOREOGRAPHY,
  playerTransitionStyleForKind,
  type PhaseTransitionKind,
} from "../../../lib/premiere/presentation";

const KINDS = Object.keys(PLAYER_TRANSITION_CHOREOGRAPHY) as PhaseTransitionKind[];
const RIGHT_HALF_LAG_MS = 90;

test("the curtain comes to rest inside every transition", () => {
  for (const kind of KINDS.filter((candidate) => candidate !== "none")) {
    const c = PLAYER_TRANSITION_CHOREOGRAPHY[kind];
    assert.ok(
      c.curtainDelayMs + c.curtainTravelMs + RIGHT_HALF_LAG_MS < c.durationMs,
      kind,
    );
    assert.equal(PLAYER_PHASE_TRANSITION_DURATIONS_MS[kind], c.durationMs);
  }
});

test("CSS receives the same choreography", () => {
  assert.deepEqual(playerTransitionStyleForKind("to-live"), {
    "--ritual-player-transition-duration": "5200ms",
    "--curtain-delay": "500ms",
    "--curtain-travel": "4200ms",
  });
});

test("the film picture is black within 1.2 s of SILENCE", () => {
  const css = readFileSync(path.join(process.cwd(), "app", "globals.css"), "utf8");
  const rule = css.match(
    /\[data-player-transition-kind="to-silence"\] \.video-transition-overlay \{\s*animation: ritual-fade-to-black (\d+)ms/,
  );
  assert.ok(rule, "expected a fixed-length picture fade for to-silence");
  assert.ok(Number(rule[1]) <= 1200);
  assert.match(
    css,
    /@keyframes ritual-fade-to-black \{[^@]*100% \{\s*opacity: 1;/,
  );
});
