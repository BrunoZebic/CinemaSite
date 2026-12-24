import type { PhaseTransitionKind } from "@/lib/premiere/presentation";

type CinemaSoundOptions = {
  muted?: boolean;
  volume?: number;
  audioContext?: AudioContext | null;
};

let sharedAudioContext: AudioContext | null = null;
let cachedNoiseBuffer: AudioBuffer | null = null;

function getAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as Window & {
    webkitAudioContext?: new () => AudioContext;
  };
  return window.AudioContext ?? win.webkitAudioContext ?? null;
}

export function unlockCinemaTransitionAudio(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) {
    return null;
  }

  try {
    if (!sharedAudioContext || sharedAudioContext.state === "closed") {
      sharedAudioContext = new Ctor();
      cachedNoiseBuffer = null;
    }
    if (sharedAudioContext.state === "suspended") {
      void sharedAudioContext.resume().catch(() => {});
    }
    return sharedAudioContext;
  } catch {
    return null;
  }
}

function getOrCreateNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (cachedNoiseBuffer && cachedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return cachedNoiseBuffer;
  }

  const durationSec = 1.4;
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const channel = buffer.getChannelData(0);

  // Subtle pink-weighted noise (warmer & more tactile than harsh white noise)
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i += 1) {
    const white = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + white * 0.029;
    b1 = 0.985 * b1 + white * 0.032;
    b2 = 0.95 * b2 + white * 0.048;
    channel[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.14) * 1.6));
  }

  cachedNoiseBuffer = buffer;
  return buffer;
}

function scheduleLatchClick(
  ctx: AudioContext,
  startTime: number,
  fromHz: number,
  toHz: number,
  durationSec: number,
  peakGain: number,
): void {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = "triangle";
  osc.frequency.setValueAtTime(fromHz, startTime);
  osc.frequency.exponentialRampToValueAtTime(
    Math.max(40, toHz),
    startTime + durationSec,
  );

  filter.type = "bandpass";
  filter.frequency.setValueAtTime((fromHz + toHz) * 0.5, startTime);
  filter.Q.setValueAtTime(2.2, startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + durationSec + 0.01);
}

function scheduleWeightedThud(
  ctx: AudioContext,
  startTime: number,
  fromHz: number,
  toHz: number,
  durationSec: number,
  peakGain: number,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(fromHz, startTime);
  osc.frequency.exponentialRampToValueAtTime(
    Math.max(24, toHz),
    startTime + durationSec,
  );

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + durationSec + 0.02);
}

function scheduleRailGlide(
  ctx: AudioContext,
  startTime: number,
  durationSec: number,
  startFreqHz: number,
  midFreqHz: number,
  endFreqHz: number,
  peakGain: number,
): void {
  const source = ctx.createBufferSource();
  source.buffer = getOrCreateNoiseBuffer(ctx);

  const bandpass = ctx.createBiquadFilter();
  bandpass.type = "bandpass";
  bandpass.Q.setValueAtTime(1.6, startTime);
  bandpass.frequency.setValueAtTime(startFreqHz, startTime);
  bandpass.frequency.linearRampToValueAtTime(
    midFreqHz,
    startTime + durationSec * 0.45,
  );
  bandpass.frequency.linearRampToValueAtTime(endFreqHz, startTime + durationSec);

  const lowpass = ctx.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.setValueAtTime(1100, startTime);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(peakGain, startTime + durationSec * 0.22);
  gain.gain.setValueAtTime(peakGain * 0.85, startTime + durationSec * 0.72);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

  source.connect(bandpass);
  bandpass.connect(lowpass);
  lowpass.connect(gain);
  gain.connect(ctx.destination);

  source.start(startTime);
  source.stop(startTime + durationSec + 0.02);
}

/**
 * Synthesizes subtle physical cinema-booth foley matching each Option 5 Optical Gate transition.
 * Respects mute/volume state and finishes cleanly before SILENCE settles.
 */
export function playCinemaTransitionSound(
  transitionKind: PhaseTransitionKind,
  options: CinemaSoundOptions = {},
): boolean {
  if (transitionKind === "none" || options.muted) {
    return false;
  }

  const rawVolume =
    typeof options.volume === "number" && Number.isFinite(options.volume)
      ? Math.max(0, Math.min(1, options.volume))
      : 0.8;
  if (rawVolume <= 0.01) {
    return false;
  }

  const ctx = options.audioContext ?? unlockCinemaTransitionAudio();
  if (!ctx || ctx.state === "closed") {
    return false;
  }

  // Keep foley refined and subordinate to the film audio.
  const master = 0.28 + rawVolume * 0.72;
  const now = ctx.currentTime;

  try {
    if (transitionKind === "to-live") {
      // 1) Mechanical brass latch release on the projector gate
      scheduleLatchClick(ctx, now, 1750, 560, 0.045, 0.08 * master);
      // 2) Weighted matte masking panels sliding apart along steel rails
      scheduleRailGlide(ctx, now + 0.04, 0.92, 165, 340, 210, 0.095 * master);
      // 3) Subtle low projector motor settle + damped open end-stop thud
      scheduleWeightedThud(ctx, now + 0.06, 68, 52, 0.42, 0.045 * master);
      scheduleWeightedThud(ctx, now + 0.92, 82, 42, 0.22, 0.075 * master);
      return true;
    }

    if (transitionKind === "to-silence") {
      // 1) Crisp 35mm reel-end changeover cue click
      scheduleLatchClick(ctx, now, 2400, 920, 0.028, 0.06 * master);
      // 2) Heavy masking panels gliding shut inward (downward resonance)
      scheduleRailGlide(ctx, now + 0.05, 0.86, 350, 220, 125, 0.095 * master);
      // 3) Soft damped airtight seal thump, finishing cleanly before SILENCE settles
      scheduleWeightedThud(ctx, now + 0.88, 92, 34, 0.28, 0.085 * master);
      return true;
    }

    if (transitionKind === "to-discussion") {
      // 1) Overhead museum sconce dimmer relay click
      scheduleLatchClick(ctx, now, 1280, 480, 0.036, 0.065 * master);
      // 2) Lighter half-width alcove panel glide
      scheduleRailGlide(ctx, now + 0.05, 0.62, 190, 290, 200, 0.068 * master);
      // 3) Gentle damped alcove stop + warm lamp filament settle
      scheduleWeightedThud(ctx, now + 0.64, 76, 46, 0.2, 0.05 * master);
      return true;
    }

    if (transitionKind === "to-closed") {
      // 1) Gentle masking panels easing slightly inward
      scheduleRailGlide(ctx, now, 0.58, 240, 175, 115, 0.06 * master);
      // 2) Quiet dimmer switch-off latch
      scheduleLatchClick(ctx, now + 0.54, 980, 390, 0.04, 0.05 * master);
      scheduleWeightedThud(ctx, now + 0.55, 74, 38, 0.22, 0.05 * master);
      return true;
    }

    return false;
  } catch {
    return false;
  }
}
