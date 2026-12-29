/**
 * Mixes public/sounds/cinema/*.mp3 from real recordings.
 *
 *   pnpm exec tsx scripts/sound/buildCinemaFoley.ts <dir-with-source-recordings>
 *
 * Needs `ffmpeg` (with libmp3lame) on PATH, or its path in $FFMPEG. Download the
 * source files listed in public/sounds/cinema/CREDITS.md into the directory
 * first. Event marks come from PLAYER_TRANSITION_CHOREOGRAPHY, so rebuild after
 * changing it.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  PLAYER_TRANSITION_CHOREOGRAPHY,
  PROJECTOR_PREROLL_MS,
} from "../../lib/premiere/presentation";
import { ENTER_CUE_MS } from "../../lib/video/cinemaTransitionSound";

const RATE = 44100;
const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
const OUT_DIR = path.join(process.cwd(), "public", "sounds", "cinema");
const SOURCE_DIR = process.argv[2];

const SOURCES = {
  lampAndProjector: "WWS_Projectorrunningwiththelighton.ogg",
  projectorRun: "WWS_CinemeccanicaprojectorVictoria9running.ogg",
  reelMotor: "WWS_DGBlargefeedreels8211Cinemaprojector.ogg",
  stageMotor: "WWS_REVOLVINGTHEATRESTAGEonthestage.ogg",
  cinemaSeat: "WWS_Cinemaseat.ogg",
  doorLatch: "Springlocked_cellar_door.ogg",
  doorSwing: "Door_open.wav",
} as const;

type Curve = Array<[timeSec: number, value: number]>;
type Mix = { left: Float32Array; right: Float32Array };

function load(name: keyof typeof SOURCES): Float32Array {
  const raw = execFileSync(
    FFMPEG,
    ["-v", "error", "-i", path.join(SOURCE_DIR, SOURCES[name]),
      "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  return new Float32Array(new Uint8Array(raw).buffer);
}

/** Linear interpolation between points, held at both ends. */
function at(curve: Curve, t: number): number {
  if (t <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i += 1) {
    const [t1, v1] = curve[i];
    if (t <= t1) {
      const [t0, v0] = curve[i - 1];
      return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    }
  }
  return curve[curve.length - 1][1];
}

function biquad(
  input: Float32Array,
  type: "lowpass" | "highpass",
  hz: number,
): Float32Array {
  const w = (2 * Math.PI * hz) / RATE;
  const alpha = Math.sin(w) / Math.SQRT2;
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b1 = (type === "lowpass" ? 1 - cos : -(1 + cos)) / a0;
  const b0 = Math.abs(b1) / 2;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  const output = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x = input[i];
    const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    output[i] = y;
  }
  return output;
}

function createMix(durationSec: number): Mix {
  const length = Math.round(durationSec * RATE);
  return { left: new Float32Array(length), right: new Float32Array(length) };
}

/**
 * Lays a piece of a recording into the mix. `speed` replays it slower, the way
 * a machine sounds when it runs up or down.
 */
function lay(
  mix: Mix,
  recording: Float32Array,
  options: {
    from: number;
    at: number;
    duration: number;
    gain: Curve;
    speed?: Curve;
    pan?: number;
    lowpass?: number;
    highpass?: number;
  },
): void {
  const length = Math.round(options.duration * RATE);
  const speed: Curve = options.speed ?? [[0, 1]];
  let piece = new Float32Array(length);
  let position = options.from * RATE;
  for (let i = 0; i < length; i += 1) {
    const index = Math.floor(position);
    const fraction = position - index;
    piece[i] =
      (recording[index] ?? 0) * (1 - fraction) +
      (recording[index + 1] ?? 0) * fraction;
    position += at(speed, i / RATE);
  }
  if (options.lowpass) piece = biquad(piece, "lowpass", options.lowpass) as typeof piece;
  if (options.highpass) piece = biquad(piece, "highpass", options.highpass) as typeof piece;

  const angle = (((options.pan ?? 0) + 1) * Math.PI) / 4;
  const start = Math.round(options.at * RATE);
  for (let i = 0; i < length && start + i < mix.left.length; i += 1) {
    // 4 ms edges keep every cut free of clicks.
    const edge = Math.min(1, i / (0.004 * RATE), (length - i) / (0.004 * RATE));
    const value = piece[i] * at(options.gain, i / RATE) * edge;
    mix.left[start + i] += value * Math.cos(angle) * Math.SQRT2;
    mix.right[start + i] += value * Math.sin(angle) * Math.SQRT2;
  }
}

function write(name: string, mix: Mix, peakDb: number): void {
  let peak = 0;
  for (const channel of [mix.left, mix.right]) {
    for (const value of channel) peak = Math.max(peak, Math.abs(value));
  }
  const scale = 10 ** (peakDb / 20) / peak;
  const length = mix.left.length;
  const release = 0.12 * RATE;
  const interleaved = new Float32Array(length * 2);
  for (let i = 0; i < length; i += 1) {
    const tail = Math.min(1, (length - 1 - i) / release);
    interleaved[2 * i] = mix.left[i] * scale * tail;
    interleaved[2 * i + 1] = mix.right[i] * scale * tail;
  }
  const file = path.join(OUT_DIR, `${name}.mp3`);
  execFileSync(
    FFMPEG,
    ["-v", "error", "-y", "-f", "f32le", "-ar", String(RATE), "-ac", "2",
      "-i", "-", "-map_metadata", "-1", "-codec:a", "libmp3lame", "-b:a", "96k",
      "-metadata", "comment=Work With Sounds, CC BY 4.0, edited; see /sounds/cinema/CREDITS.md",
      file],
    { input: Buffer.from(interleaved.buffer) },
  );
  console.log(`${path.relative(process.cwd(), file)}  ${(length / RATE).toFixed(2)} s`);
}

function main(): void {
  if (!SOURCE_DIR) {
    throw new Error("Usage: buildCinemaFoley.ts <dir-with-source-recordings>");
  }
  const lamp = load("lampAndProjector");
  const projector = load("projectorRun");
  const reel = load("reelMotor");
  const stage = load("stageMotor");
  const seat = load("cinemaSeat");

  /** Marks measured in the recordings, in seconds. */
  const LAMP_IGNITER = 0.4;
  const PROJECTOR_SWITCH = 5.26;
  const PROJECTOR_STOP = 113.08;
  const REEL_SWITCH = 2.36;
  const STAGE_BRAKE_RELEASE = 1.68;
  const SEAT_THUDS = [12.49, 17.4, 21.985];

  /** Motor hum, brake release, run, and braking to a stop. */
  const curtainMotor = (
    mix: Mix, startSec: number, travelSec: number, level: number,
  ): void => {
    const lead = Math.min(startSec, 0.6);
    const brakeAt = lead + travelSec * 0.62;
    const stopAt = lead + travelSec;
    const gain: Curve = [
      [0, 0], [lead, level], [brakeAt, level], [stopAt, level * 0.28],
      [stopAt + 0.12, 0],
    ];
    const speed: Curve = [[0, 1], [brakeAt, 1], [stopAt, 0.42]];
    lay(mix, stage, {
      from: STAGE_BRAKE_RELEASE - lead, at: startSec - lead,
      duration: stopAt + 0.15, gain, speed, pan: -0.35,
    });
    // The other half of the curtain: later part of the same recording, 90 ms behind.
    lay(mix, stage, {
      from: 31, at: startSec + 0.09, duration: travelSec + 0.05,
      gain: [
        [0, 0], [travelSec * 0.3, level * 0.6], [travelSec * 0.62, level * 0.6],
        [travelSec, 0],
      ],
      speed: [[0, 0.45], [travelSec * 0.3, 1], [travelSec * 0.62, 1], [travelSec, 0.42]],
      pan: 0.35,
    });
  };
  const thud = (
    mix: Mix, index: number, atSec: number, level: number, lowpass: number, pan = 0,
  ): void =>
    lay(mix, seat, {
      from: SEAT_THUDS[index], at: atSec, duration: 0.75, lowpass, pan,
      gain: [[0, level], [0.3, level], [0.75, 0]],
    });
  const relay = (mix: Mix, atSec: number, level: number): void =>
    lay(mix, reel, {
      from: REEL_SWITCH, at: atSec, duration: 0.14, highpass: 500,
      gain: [[0, level], [0.06, level], [0.14, 0]],
    });
  const marks = (kind: "to-live" | "to-silence" | "to-discussion" | "to-closed") => {
    const c = PLAYER_TRANSITION_CHOREOGRAPHY[kind];
    return {
      total: c.durationMs / 1000,
      start: c.curtainDelayMs / 1000,
      travel: c.curtainTravelMs / 1000,
      stop: (c.curtainDelayMs + c.curtainTravelMs) / 1000,
    };
  };

  {
    // Xenon igniter, projector switch, run-up, then a fade under the film.
    const live = PROJECTOR_PREROLL_MS / 1000;
    const mix = createMix(live + 4.5);
    lay(mix, lamp, {
      from: LAMP_IGNITER, at: 0, duration: 2, lowpass: 7000,
      gain: [[0, 1], [0.4, 1], [0.7, 0.55], [1.3, 0.5], [2, 0]],
    });
    lay(mix, lamp, {
      from: PROJECTOR_SWITCH, at: 1.3, duration: live + 3.2, lowpass: 7000,
      gain: [[0, 0.9], [0.4, 0.7], [2.4, 1], [live - 0.9, 1], [live + 3.2, 0]],
    });
    write("projector-start", mix, -7);
  }
  {
    const { total, start, travel, stop } = marks("to-live");
    const mix = createMix(total);
    curtainMotor(mix, start, travel, 1);
    thud(mix, 0, stop - 0.06, 0.5, 700, -0.4);
    thud(mix, 1, stop + 0.03, 0.4, 700, 0.4);
    write("curtain-open", mix, -5);
  }
  {
    const { total, start, travel, stop } = marks("to-silence");
    const mix = createMix(total);
    // Projector switched off and running down while the picture goes dark.
    lay(mix, projector, {
      from: PROJECTOR_STOP, at: 0, duration: 1.8, lowpass: 6000,
      speed: [[0, 1], [0.25, 1], [1.7, 0.2]],
      gain: [[0, 0.9], [0.25, 0.8], [1.8, 0]],
    });
    curtainMotor(mix, start, travel, 0.9);
    // Both leading edges meet: the heaviest moment.
    thud(mix, 2, stop - 0.04, 0.85, 1100, -0.15);
    thud(mix, 0, stop + 0.05, 0.6, 600, 0.15);
    write("curtain-close", mix, -4);
  }
  {
    const { total, start, travel, stop } = marks("to-discussion");
    const mix = createMix(total);
    relay(mix, 0.04, 0.9);
    curtainMotor(mix, start, travel, 0.75);
    thud(mix, 1, stop - 0.03, 0.4, 600, -0.4);
    thud(mix, 2, stop + 0.06, 0.32, 600, 0.4);
    write("house-open", mix, -8);
  }
  {
    const { total, start, travel, stop } = marks("to-closed");
    const mix = createMix(total);
    curtainMotor(mix, start, travel, 0.6);
    thud(mix, 1, stop - 0.03, 0.42, 550);
    // The dimmer has faded the lamp; its relay drops out.
    relay(mix, 3.9, 0.6);
    write("house-close", mix, -10);
  }
  {
    // Latch gives under the hand, the door runs to its stop, a seat folds down.
    const mix = createMix(ENTER_CUE_MS / 1000);
    lay(mix, load("doorLatch"), {
      from: 4.19, at: 0.02, duration: 0.6, lowpass: 6000,
      gain: [[0, 0.8], [0.15, 0.8], [0.6, 0]],
    });
    lay(mix, load("doorSwing"), {
      from: 1.2, at: 0.16, duration: 1.95, lowpass: 2600,
      gain: [[0, 0], [0.35, 0.4], [1.2, 0.5], [1.45, 0.6], [1.95, 0]],
    });
    thud(mix, 1, 2.05, 0.45, 1400, 0.1);
    write("enter", mix, -7);
  }
}

main();
