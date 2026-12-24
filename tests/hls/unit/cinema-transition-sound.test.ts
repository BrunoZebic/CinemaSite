import assert from "node:assert/strict";
import test from "node:test";
import { playCinemaTransitionSound } from "../../../lib/video/cinemaTransitionSound";

function createFakeAudioContext() {
  const started: Array<{ kind: string; at: number; stopAt: number | null }> = [];

  const makeParam = () => ({
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
  });

  const makeNode = (kind: string) => {
    const entry = { kind, at: 0, stopAt: null as number | null };
    return {
      type: "",
      buffer: null,
      frequency: makeParam(),
      Q: makeParam(),
      gain: makeParam(),
      connect: () => {},
      start: (at = 0) => {
        entry.at = at;
        started.push(entry);
      },
      stop: (at = 0) => {
        entry.stopAt = at;
      },
    };
  };

  const ctx = {
    currentTime: 10,
    sampleRate: 44100,
    state: "running",
    destination: {},
    createBuffer: (_channels: number, length: number, sampleRate: number) => {
      const data = new Float32Array(length);
      return {
        sampleRate,
        getChannelData: () => data,
      };
    },
    createOscillator: () => makeNode("oscillator"),
    createBufferSource: () => makeNode("buffer"),
    createBiquadFilter: () => makeNode("filter"),
    createGain: () => makeNode("gain"),
  };

  return { ctx: ctx as unknown as AudioContext, started };
}

test("playCinemaTransitionSound no-ops on none, muted, or zero volume", () => {
  const { ctx, started } = createFakeAudioContext();

  assert.equal(playCinemaTransitionSound("none", { audioContext: ctx }), false);
  assert.equal(
    playCinemaTransitionSound("to-live", { muted: true, audioContext: ctx }),
    false,
  );
  assert.equal(
    playCinemaTransitionSound("to-live", { volume: 0, audioContext: ctx }),
    false,
  );
  assert.equal(started.length, 0);
});

test("playCinemaTransitionSound schedules finite foley for every phase transition", () => {
  const kinds = ["to-live", "to-silence", "to-discussion", "to-closed"] as const;

  for (const kind of kinds) {
    const { ctx, started } = createFakeAudioContext();
    const played = playCinemaTransitionSound(kind, {
      muted: false,
      volume: 0.85,
      audioContext: ctx,
    });

    assert.equal(played, true, `expected sound to play for ${kind}`);
    assert.ok(started.length >= 2, `expected multi-layer foley for ${kind}`);
    for (const node of started) {
      assert.ok(
        node.stopAt !== null && node.stopAt > node.at && node.stopAt - 10 <= 1.35,
        `expected finite stop time within transition window for ${kind}`,
      );
    }
  }
});
