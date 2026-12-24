import { NextRequest, NextResponse } from "next/server";
import type { PremierePhase } from "@/lib/premiere/types";
import { buildRoomBootstrap } from "@/lib/server/screenings";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

const DEMO_ROOM_SLUG = "demo";
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

type RouteContext = {
  params: Promise<{
    room: string;
  }>;
};

function isPremierePhase(value: unknown): value is PremierePhase {
  return (
    value === "WAITING" ||
    value === "LIVE" ||
    value === "SILENCE" ||
    value === "DISCUSSION" ||
    value === "CLOSED"
  );
}

function computeDemoStartUnixMs(
  targetPhase: PremierePhase,
  nowUnixMs: number,
  filmDurationSec: number,
  silenceDurationSec: number,
  discussionDurationMin: number,
): number {
  const filmMs = filmDurationSec * SECOND_MS;
  const silenceMs = silenceDurationSec * SECOND_MS;
  const discussionMs = discussionDurationMin * MINUTE_MS;

  if (targetPhase === "WAITING") {
    return nowUnixMs + 60 * SECOND_MS;
  }
  if (targetPhase === "LIVE") {
    return nowUnixMs - 90 * SECOND_MS;
  }
  if (targetPhase === "SILENCE") {
    return nowUnixMs - (filmMs + 2 * SECOND_MS);
  }
  if (targetPhase === "DISCUSSION") {
    return nowUnixMs - (filmMs + silenceMs + 5 * SECOND_MS);
  }
  return nowUnixMs - (filmMs + silenceMs + discussionMs + 5 * SECOND_MS);
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { room } = await context.params;
  const normalizedRoom = room.trim().toLowerCase();

  if (normalizedRoom !== DEMO_ROOM_SLUG) {
    return NextResponse.json(
      { error: "Demo phase switching is only enabled for the demo room." },
      { status: 403 },
    );
  }

  const cookieValues: Record<string, string | undefined> = {};
  for (const cookie of request.cookies.getAll()) {
    cookieValues[cookie.name] = cookie.value;
  }

  const bootstrap = await buildRoomBootstrap(normalizedRoom, cookieValues);
  if (!bootstrap.screening) {
    return NextResponse.json({ error: "Room not found." }, { status: 404 });
  }
  if (!bootstrap.hasAccess) {
    return NextResponse.json(
      { error: "Invite access required." },
      { status: 403 },
    );
  }

  const body = (await request.json().catch(() => null)) as
    | { phase?: unknown }
    | null;
  if (!isPremierePhase(body?.phase)) {
    return NextResponse.json({ error: "Invalid phase." }, { status: 400 });
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Supabase admin is not configured." },
      { status: 503 },
    );
  }

  const nowUnixMs = Date.now();
  const nextStartUnixMs = computeDemoStartUnixMs(
    body.phase,
    nowUnixMs,
    bootstrap.screening.filmDurationSec,
    bootstrap.screening.silenceDurationSec,
    bootstrap.screening.discussionDurationMin,
  );

  const { error } = await admin
    .from("screenings")
    .update({
      premiere_start_unix_ms: nextStartUnixMs,
      updated_at: new Date(nowUnixMs).toISOString(),
    })
    .eq("room_slug", DEMO_ROOM_SLUG);

  if (error) {
    return NextResponse.json(
      { error: "Failed to update demo phase." },
      { status: 500 },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      phase: body.phase,
      premiereStartUnixMs: nextStartUnixMs,
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
