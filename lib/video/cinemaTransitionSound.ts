import {
  PLAYER_TRANSITION_CHOREOGRAPHY,
  PROJECTOR_PREROLL_MS,
  type PhaseTransitionKind,
} from "@/lib/premiere/presentation";

/**
 * Plays recorded cinema machinery for the player transitions. The files are
 * mixed from real recordings by scripts/sound/buildCinemaFoley.ts; sources and
 * licences are in public/sounds/cinema/CREDITS.md.
 */

export type CinemaCue = Exclude<PhaseTransitionKind, "none"> | "preroll" | "enter";

type CinemaSoundLevel = {
  muted?: boolean;
  volume?: number;
};

type CinemaSoundOptions = CinemaSoundLevel & {
  audioContext?: AudioContext | null;
};

type ActiveCue = {
  source: AudioBufferSourceNode;
  gain: GainNode;
};

/** Length of the door and seat recording played when a viewer walks in. */
export const ENTER_CUE_MS = 3000;

export const CINEMA_CUES: Record<
  CinemaCue,
  { url: string; maxDurationMs: number }
> = {
  // Runs up before the film, then fades out underneath its opening seconds.
  preroll: {
    url: "/sounds/cinema/projector-start.mp3",
    maxDurationMs: PROJECTOR_PREROLL_MS + 4500,
  },
  "to-live": {
    url: "/sounds/cinema/curtain-open.mp3",
    maxDurationMs: PLAYER_TRANSITION_CHOREOGRAPHY["to-live"].durationMs,
  },
  "to-silence": {
    url: "/sounds/cinema/curtain-close.mp3",
    maxDurationMs: PLAYER_TRANSITION_CHOREOGRAPHY["to-silence"].durationMs,
  },
  "to-discussion": {
    url: "/sounds/cinema/house-open.mp3",
    maxDurationMs: PLAYER_TRANSITION_CHOREOGRAPHY["to-discussion"].durationMs,
  },
  "to-closed": {
    url: "/sounds/cinema/house-close.mp3",
    maxDurationMs: PLAYER_TRANSITION_CHOREOGRAPHY["to-closed"].durationMs,
  },
  enter: { url: "/sounds/cinema/enter.mp3", maxDurationMs: ENTER_CUE_MS },
};

const CUE_NAMES = Object.keys(CINEMA_CUES) as CinemaCue[];
/** Headroom so the machinery stays below the film's own sound. */
const MASTER_GAIN = 0.8;
const FADE_OUT_SEC = 0.35;
const LEVEL_RAMP_SEC = 0.05;
/** Starting later than this skips into the recording to stay on the picture. */
const LATE_START_TOLERANCE_MS = 60;
/** The tap also unlocks audio, so give the latch time to be heard in full. */
const ENTER_LATE_START_TOLERANCE_MS = 400;

let sharedAudioContext: AudioContext | null = null;
let currentLevel = 0;
let generation = 0;
let prerollRequestedAtMs = Number.NEGATIVE_INFINITY;
const activeCues = new Set<ActiveCue>();
const encodedCues = new Map<CinemaCue, Promise<ArrayBuffer | null>>();
const decodedCues = new WeakMap<
  AudioContext,
  Map<CinemaCue, Promise<AudioBuffer | null>>
>();

function getAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as Window & {
    webkitAudioContext?: new () => AudioContext;
  };
  return window.AudioContext ?? win.webkitAudioContext ?? null;
}

function resolveLevel({ muted, volume }: CinemaSoundLevel): number {
  if (muted) {
    return 0;
  }
  const safeVolume =
    typeof volume === "number" && Number.isFinite(volume)
      ? Math.max(0, Math.min(1, volume))
      : 1;
  return safeVolume <= 0.01 ? 0 : safeVolume * MASTER_GAIN;
}

function fetchCue(cue: CinemaCue): Promise<ArrayBuffer | null> {
  const cached = encodedCues.get(cue);
  if (cached) {
    return cached;
  }
  const request = fetch(CINEMA_CUES[cue].url)
    .then((response) => (response.ok ? response.arrayBuffer() : null))
    .catch(() => null)
    .then((bytes) => {
      if (!bytes) {
        encodedCues.delete(cue);
      }
      return bytes;
    });
  encodedCues.set(cue, request);
  return request;
}

function decodeCue(
  ctx: AudioContext,
  cue: CinemaCue,
): Promise<AudioBuffer | null> {
  let buffers = decodedCues.get(ctx);
  if (!buffers) {
    buffers = new Map();
    decodedCues.set(ctx, buffers);
  }
  const cached = buffers.get(cue);
  if (cached) {
    return cached;
  }
  const cache = buffers;
  const decoding = fetchCue(cue)
    // decodeAudioData detaches its input, so hand it a copy.
    .then((bytes) => (bytes ? ctx.decodeAudioData(bytes.slice(0)) : null))
    .catch(() => null)
    .then((buffer) => {
      if (!buffer) {
        cache.delete(cue);
      }
      return buffer;
    });
  cache.set(cue, decoding);
  return decoding;
}

/** Downloads the recordings early; needs no user gesture. */
export function preloadCinemaTransitionSounds(): void {
  for (const cue of CUE_NAMES) {
    void fetchCue(cue);
  }
}

/** Call from a user gesture: browsers keep audio locked until then. */
export function unlockCinemaTransitionAudio(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) {
    return null;
  }

  try {
    if (!sharedAudioContext || sharedAudioContext.state === "closed") {
      sharedAudioContext = new Ctor();
    }
    const ctx = sharedAudioContext;
    if (ctx.state !== "running") {
      void ctx.resume().catch(() => {});
    }
    for (const cue of CUE_NAMES) {
      void decodeCue(ctx, cue);
    }
    return ctx;
  } catch {
    return null;
  }
}

function fadeOutActiveCues(): void {
  for (const { source, gain } of activeCues) {
    const now = gain.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + FADE_OUT_SEC);
    source.stop(now + FADE_OUT_SEC);
  }
  activeCues.clear();
}

async function startCue(
  ctx: AudioContext,
  cue: CinemaCue,
  requestedAtMs: number,
  requestGeneration: number,
): Promise<void> {
  const buffer = await decodeCue(ctx, cue);
  if (!buffer) {
    return;
  }
  if (ctx.state !== "running") {
    await ctx.resume();
  }
  if (requestGeneration !== generation) {
    return;
  }

  const lateMs = performance.now() - requestedAtMs;
  const toleranceMs =
    cue === "enter" ? ENTER_LATE_START_TOLERANCE_MS : LATE_START_TOLERANCE_MS;
  const offsetSec = lateMs > toleranceMs ? lateMs / 1000 : 0;
  const durationSec = Math.min(
    buffer.duration,
    CINEMA_CUES[cue].maxDurationMs / 1000,
  );
  if (offsetSec >= durationSec) {
    return;
  }

  const now = ctx.currentTime;
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = buffer;
  if (offsetSec > 0) {
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(currentLevel, now + LEVEL_RAMP_SEC);
  } else {
    gain.gain.setValueAtTime(currentLevel, now);
  }
  source.connect(gain);
  gain.connect(ctx.destination);

  const active = { source, gain };
  activeCues.add(active);
  source.onended = () => {
    activeCues.delete(active);
    gain.disconnect();
  };
  source.start(now, offsetSec);
  source.stop(now + durationSec - offsetSec);
}

/**
 * Starts the recording that belongs to a transition, the projector pre-roll,
 * or walking in. Returns whether a sound was requested; it stays silent if audio is
 * still locked or the file cannot be loaded.
 */
export function playCinemaTransitionSound(
  kind: PhaseTransitionKind | "preroll" | "enter",
  options: CinemaSoundOptions = {},
): boolean {
  if (kind === "none") {
    return false;
  }

  // The projector keeps running while the curtain opens and while people walk
  // in; every other transition takes over from whatever is still sounding.
  if (kind !== "to-live" && kind !== "enter") {
    stopCinemaTransitionSound();
  }

  const level = resolveLevel(options);
  if (level === 0) {
    return false;
  }
  const ctx = options.audioContext ?? unlockCinemaTransitionAudio();
  if (!ctx || ctx.state === "closed") {
    return false;
  }
  currentLevel = level;

  const requestedAtMs = performance.now();
  const cues: CinemaCue[] = [kind];
  if (kind === "preroll") {
    prerollRequestedAtMs = requestedAtMs;
  } else if (
    kind === "to-live" &&
    requestedAtMs - prerollRequestedAtMs > CINEMA_CUES.preroll.maxDurationMs
  ) {
    // No pre-roll was heard (e.g. a demo jump): start the projector now.
    cues.push("preroll");
  }

  for (const cue of cues) {
    void startCue(ctx, cue, requestedAtMs, generation).catch(() => {});
  }
  return true;
}

/** Applies a mute or volume change to sounds that are already playing. */
export function setCinemaTransitionSoundLevel(level: CinemaSoundLevel): void {
  currentLevel = resolveLevel(level);
  for (const { gain } of activeCues) {
    const now = gain.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(currentLevel, now, LEVEL_RAMP_SEC);
  }
}

export function stopCinemaTransitionSound(): void {
  generation += 1;
  prerollRequestedAtMs = Number.NEGATIVE_INFINITY;
  fadeOutActiveCues();
}
