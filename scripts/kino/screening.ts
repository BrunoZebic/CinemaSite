import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { computePremierePhase } from "@/lib/premiere/phase";
import { KinoError } from "./errors";
import type { Keys } from "./keys";
import { formatShowtime } from "./request";

const ABOUT_TO_START_MS = 2 * 60 * 60 * 1000;

export type ScreeningRow = {
  room_slug: string;
  title: string;
  premiere_start_unix_ms: number;
  film_duration_sec: number;
  silence_duration_sec: number | null;
  discussion_duration_min: number | null;
  video_provider: string | null;
  video_manifest_path: string | null;
  video_manifest_url?: string | null;
  poster_image_url?: string | null;
  invite_code_hash: string | null;
  host_passphrase_hash: string | null;
  is_active: boolean;
};

export type Selection = {
  room: string;
  title: string;
  startUnixMs: number;
  durationSec: number;
  manifestPath: string;
  inviteCode: string | null;
  hostPassphrase: string | null;
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function connect(keys: Keys) {
  return createClient(
    keys.NEXT_PUBLIC_SUPABASE_URL,
    keys.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

function databaseError(message: string): KinoError {
  return new KinoError(
    `The database did not accept the request: ${message}. Check NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the keys file.`,
  );
}

export async function readScreening(
  keys: Keys,
  room: string,
): Promise<ScreeningRow | null> {
  const { data, error } = await connect(keys)
    .from("screenings")
    .select("*")
    .eq("room_slug", room)
    .maybeSingle<ScreeningRow>();
  if (error) {
    throw databaseError(error.message);
  }
  return data;
}

function phaseOf(row: ScreeningRow, now: number) {
  return computePremierePhase(now, {
    roomSlug: row.room_slug,
    title: row.title,
    premiereStartUnixMs: row.premiere_start_unix_ms,
    filmDurationSec: row.film_duration_sec,
    silenceDurationSec: row.silence_duration_sec ?? 20,
    discussionDurationMin: row.discussion_duration_min ?? 45,
    slowModeSeconds: 0,
    maxMessageChars: 0,
    videoProvider: "none",
    videoAssetId: "",
  });
}

export type RoomReview = {
  /** Why this room must not be changed right now. */
  blocker: string | null;
  notes: string[];
};

export function reviewRoom(
  current: ScreeningRow | null,
  wanted: Pick<
    Selection,
    "room" | "startUnixMs" | "inviteCode" | "manifestPath"
  >,
  replaceRunning: boolean,
  now: number = Date.now(),
): RoomReview {
  if (!current?.invite_code_hash && !wanted.inviteCode) {
    return {
      blocker: `Room "${wanted.room}" has no invite code, so anyone could watch. Fill in SCREENING_INVITE_CODE in the keys file.`,
      notes: [],
    };
  }
  if (!current) {
    return { blocker: null, notes: [`Room "${wanted.room}" is new.`] };
  }

  if (
    current.is_active &&
    current.video_manifest_path === wanted.manifestPath &&
    current.premiere_start_unix_ms === wanted.startUnixMs
  ) {
    return {
      blocker: null,
      notes: ["This film is already selected for this time."],
    };
  }

  const notes: string[] = [];
  const phase = phaseOf(current, now);
  const startsIn = current.premiere_start_unix_ms - now;
  const planned = `"${current.title}", ${formatShowtime(new Date(current.premiere_start_unix_ms))}`;
  if (current.is_active && phase !== "CLOSED") {
    const isBusy = phase !== "WAITING" || startsIn <= ABOUT_TO_START_MS;
    const state = phase === "WAITING" ? "about to start" : "running";
    if (isBusy && !replaceRunning) {
      return {
        blocker: `The screening in room "${wanted.room}" is ${state}: ${planned}. Wait until it is over, use another --room, or add --replace-running.`,
        notes,
      };
    }
    notes.push(
      isBusy
        ? `WARNING: this replaces a screening that is ${state}: ${planned}.`
        : `This replaces the planned screening ${planned}.`,
    );
  } else {
    notes.push(`The last screening in this room is over: ${planned}.`);
  }
  if (wanted.inviteCode && sha256(wanted.inviteCode) !== current.invite_code_hash) {
    notes.push("The invite code changes to the one in your keys file.");
  }
  if (current.video_manifest_path !== wanted.manifestPath) {
    if (current.poster_image_url) {
      notes.push("The old film's poster is removed.");
    }
    notes.push("The room keeps its chat history.");
  }
  return { blocker: null, notes };
}

export function buildRow(
  current: ScreeningRow | null,
  selection: Selection,
): Record<string, unknown> {
  const filmChanges = current?.video_manifest_path !== selection.manifestPath;
  return {
    room_slug: selection.room,
    title: selection.title,
    premiere_start_unix_ms: selection.startUnixMs,
    film_duration_sec: Math.ceil(selection.durationSec),
    video_provider: "hls",
    video_manifest_path: selection.manifestPath,
    is_active: true,
    updated_at: new Date().toISOString(),
    // Older databases may lack these two columns.
    ...(current?.video_manifest_url ? { video_manifest_url: null } : {}),
    ...(filmChanges && current?.poster_image_url
      ? { poster_image_url: null }
      : {}),
    ...(selection.inviteCode
      ? { invite_code_hash: sha256(selection.inviteCode) }
      : {}),
    ...(selection.hostPassphrase
      ? { host_passphrase_hash: sha256(selection.hostPassphrase) }
      : {}),
  };
}

/** Writes only if the room is still as `current` describes it. */
export async function selectFilm(
  keys: Keys,
  current: ScreeningRow | null,
  selection: Selection,
): Promise<void> {
  const table = connect(keys).from("screenings");
  const row = buildRow(current, selection);
  const changedMeanwhile = new KinoError(
    `Room "${selection.room}" was changed by someone else a moment ago, so nothing was selected. Run the same command again.`,
  );

  if (!current) {
    const { error } = await table.insert(row);
    if (error?.code === "23505") {
      throw changedMeanwhile;
    }
    if (error) {
      throw databaseError(error.message);
    }
    return;
  }

  let update = table
    .update(row)
    .eq("room_slug", selection.room)
    .eq("premiere_start_unix_ms", current.premiere_start_unix_ms)
    .eq("is_active", current.is_active);
  update = current.video_manifest_path
    ? update.eq("video_manifest_path", current.video_manifest_path)
    : update.is("video_manifest_path", null);
  const { data, error } = await update.select("room_slug");
  if (error) {
    throw databaseError(error.message);
  }
  if (!data?.length) {
    throw changedMeanwhile;
  }
}
