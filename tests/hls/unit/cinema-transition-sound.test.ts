import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import {
  CINEMA_CUES,
  playCinemaTransitionSound,
  setCinemaTransitionSoundLevel,
  stopCinemaTransitionSound,
} from "../../../lib/video/cinemaTransitionSound";

type Started = {
  bytes: number;
  at: number;
  offset: number;
  stopAt: number | null;
  gain: number;
};

const CUE_IDS = Object.keys(CINEMA_CUES) as Array<keyof typeof CINEMA_CUES>;
const BUFFER_DURATION_SEC = 30;
const originalFetch = globalThis.fetch;
const originalNow = performance.now.bind(performance);
let clockSkewMs = 0;

/** The fake file size identifies the cue: 1 byte for the first one, and so on. */
const sizeOf = (cue: keyof typeof CINEMA_CUES) => CUE_IDS.indexOf(cue) + 1;

function createFakeAudioContext(
  options: { state?: string; resume?: () => Promise<void> } = {},
) {
  const started: Started[] = [];
  const gains: Array<{ value: number }> = [];

  const ctx = {
    currentTime: 10,
    state: options.state ?? "running",
    destination: {},
    resume: options.resume ?? (async () => {}),
    decodeAudioData: async (bytes: ArrayBuffer) => ({
      duration: BUFFER_DURATION_SEC,
      bytes: bytes.byteLength,
    }),
    createGain: () => {
      const param = {
        value: 1,
        setValueAtTime: (value: number) => void (param.value = value),
        linearRampToValueAtTime: (value: number) => void (param.value = value),
        setTargetAtTime: (value: number) => void (param.value = value),
        cancelScheduledValues: () => {},
      };
      gains.push(param);
      return { gain: param, context: ctx, connect: () => {}, disconnect: () => {} };
    },
    createBufferSource: () => {
      const entry: Started = { bytes: 0, at: 0, offset: 0, stopAt: null, gain: 0 };
      const source = {
        buffer: null as { bytes: number } | null,
        onended: null,
        connect: () => {},
        start: (at: number, offset = 0) => {
          Object.assign(entry, {
            bytes: source.buffer?.bytes,
            at,
            offset,
            gain: gains[gains.length - 1].value,
          });
          started.push(entry);
        },
        stop: (at: number) => void (entry.stopAt = at),
      };
      return source;
    },
  };

  return { ctx: ctx as unknown as AudioContext, started, gains };
}

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};

beforeEach(() => {
  clockSkewMs = 0;
  // A frozen clock: only a test may make a cue late, not a busy machine.
  performance.now = () => 1_000 + clockSkewMs;
  globalThis.fetch = (async (url: string) => {
    const cue = CUE_IDS.find((id) => CINEMA_CUES[id].url === url);
    assert.ok(cue, `unexpected request: ${url}`);
    return new Response(new Uint8Array(sizeOf(cue)));
  }) as typeof fetch;
});

afterEach(() => {
  stopCinemaTransitionSound();
  globalThis.fetch = originalFetch;
  performance.now = originalNow;
});

test("every cue has its recording in public/", () => {
  for (const cue of CUE_IDS) {
    const file = path.join(process.cwd(), "public", CINEMA_CUES[cue].url);
    assert.ok(existsSync(file), `missing ${file}`);
  }
});

test("no-ops on none, muted, or zero volume", async () => {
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
  await settle();
  assert.equal(started.length, 0);
});

test("each transition plays its own recording and stops within its window", async () => {
  for (const kind of ["to-silence", "to-discussion", "to-closed"] as const) {
    const { ctx, started } = createFakeAudioContext();
    assert.equal(playCinemaTransitionSound(kind, { audioContext: ctx }), true);
    await settle();
    assert.deepEqual(started.map((entry) => entry.bytes), [sizeOf(kind)]);
    assert.equal(started[0].stopAt, 10 + CINEMA_CUES[kind].maxDurationMs / 1000);
  }
});

test("the projector pre-roll keeps running under the opening curtain", async () => {
  const { ctx, started, gains } = createFakeAudioContext();
  playCinemaTransitionSound("preroll", { audioContext: ctx });
  await settle();
  playCinemaTransitionSound("to-live", { audioContext: ctx });
  await settle();
  assert.deepEqual(
    started.map((entry) => entry.bytes),
    [sizeOf("preroll"), sizeOf("to-live")],
  );
  assert.ok(gains[0].value > 0, "pre-roll must not be faded out by to-live");
});

test("to-live without a pre-roll starts the projector with the curtain", async () => {
  const { ctx, started } = createFakeAudioContext();
  playCinemaTransitionSound("to-live", { audioContext: ctx });
  await settle();
  assert.deepEqual(
    started.map((entry) => entry.bytes).sort(),
    [sizeOf("preroll"), sizeOf("to-live")].sort(),
  );
});

test("a cue that is ready late skips ahead, and one that is too late stays silent", async () => {
  for (const [lateMs, expectedStarts] of [[1500, 1], [60_000, 0]] as const) {
    let unlock = () => {};
    const { ctx, started } = createFakeAudioContext({
      state: "suspended",
      resume: () => new Promise<void>((resolve) => (unlock = resolve)),
    });
    playCinemaTransitionSound("to-silence", { audioContext: ctx });
    await settle();
    assert.equal(started.length, 0, "locked audio must not start");
    clockSkewMs += lateMs;
    unlock();
    await settle();
    assert.equal(started.length, expectedStarts);
    if (started[0]) {
      assert.ok(started[0].offset >= 1.5 && started[0].offset < 1.8);
    }
  }
});

test("a new transition supersedes sounding and still-loading cues", async () => {
  const { ctx, started, gains } = createFakeAudioContext();
  playCinemaTransitionSound("to-silence", { audioContext: ctx });
  await settle();
  playCinemaTransitionSound("to-discussion", { audioContext: ctx });
  playCinemaTransitionSound("to-closed", { audioContext: ctx });
  await settle();
  assert.deepEqual(
    started.map((entry) => entry.bytes),
    [sizeOf("to-silence"), sizeOf("to-closed")],
  );
  assert.equal(gains[0].value, 0);
});

test("mute and volume changes reach a sounding cue", async () => {
  const { ctx, gains } = createFakeAudioContext();
  playCinemaTransitionSound("to-silence", { volume: 1, audioContext: ctx });
  await settle();
  const full = gains[0].value;
  setCinemaTransitionSoundLevel({ volume: 0.5 });
  assert.equal(gains[0].value, full / 2);
  setCinemaTransitionSoundLevel({ muted: true, volume: 0.5 });
  assert.equal(gains[0].value, 0);
});

test("a recording that fails to load leaves the transition silent", async () => {
  // A new context forces a decode; an empty body stands in for a broken file.
  const { ctx, started } = createFakeAudioContext();
  (ctx as unknown as { decodeAudioData: () => Promise<never> }).decodeAudioData =
    async () => {
      throw new Error("decode failed");
    };
  assert.equal(playCinemaTransitionSound("to-silence", { audioContext: ctx }), true);
  await settle();
  assert.equal(started.length, 0);
});

test("walking in is heard over a running projector and does not stop it", async () => {
  const { ctx, started, gains } = createFakeAudioContext();
  playCinemaTransitionSound("preroll", { audioContext: ctx });
  await settle();
  assert.equal(playCinemaTransitionSound("enter", { audioContext: ctx }), true);
  await settle();
  assert.deepEqual(
    started.map((entry) => entry.bytes),
    [sizeOf("preroll"), sizeOf("enter")],
  );
  assert.ok(gains[0].value > 0);
});

test("the door latch is not skipped while the same tap unlocks audio", async () => {
  let unlock = () => {};
  const { ctx, started } = createFakeAudioContext({
    state: "suspended",
    resume: () => new Promise<void>((resolve) => (unlock = resolve)),
  });
  playCinemaTransitionSound("enter", { audioContext: ctx });
  await settle();
  clockSkewMs += 250;
  unlock();
  await settle();
  assert.equal(started[0].offset, 0);
});
