import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  computeModerationState,
  type ModerationActionRecord,
} from "@/lib/chat/moderationState";
import type { ChatMessage } from "@/lib/chat/types";
import {
  identitySignature,
  isValidNickname,
  normalizeNickname,
} from "@/lib/identity";
import { computePremierePhase, isChatOpenForPhase } from "@/lib/premiere/phase";
import { broadcastRoomEvent } from "@/lib/server/realtimeBroadcast";
import { buildRoomBootstrap, getScreeningConfig } from "@/lib/server/screenings";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type MessageRow = {
  id: string;
  room_slug: string;
  nickname: string;
  avatar_seed: string;
  text: string;
  ts_unix_ms: number | string;
  phase: string | null;
  signature: string | null;
};

type HostActionRow = {
  action_type: string;
  target_signature: string | null;
  target_message_id: string | null;
  ts_unix_ms: number | string;
};

type RouteContext = {
  params: Promise<{
    room: string;
  }>;
};

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

function toMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    room: row.room_slug,
    nickname: row.nickname,
    avatarSeed: row.avatar_seed,
    text: row.text,
    ts: Number(row.ts_unix_ms),
    phase:
      row.phase === "WAITING" ||
      row.phase === "LIVE" ||
      row.phase === "SILENCE" ||
      row.phase === "DISCUSSION" ||
      row.phase === "CLOSED"
        ? row.phase
        : undefined,
    signature: row.signature ?? undefined,
  };
}

function toModerationActions(
  rows: HostActionRow[] | null | undefined,
): ModerationActionRecord[] {
  if (!Array.isArray(rows)) {
    return [];
  }

  const actions: ModerationActionRecord[] = [];
  for (const row of rows) {
    if (
      row.action_type !== "mute_signature" &&
      row.action_type !== "unmute_signature" &&
      row.action_type !== "remove_message"
    ) {
      continue;
    }

    const ts = Number(row.ts_unix_ms);
    if (!Number.isFinite(ts)) {
      continue;
    }

    actions.push({
      actionType: row.action_type,
      targetSignature: row.target_signature ?? undefined,
      targetMessageId: row.target_message_id ?? undefined,
      ts,
    });
  }

  return actions;
}

function effectiveSignatureForMessage(message: ChatMessage): string {
  return (
    message.signature ??
    identitySignature({
      nickname: message.nickname,
      avatarSeed: message.avatarSeed,
    })
  );
}

async function parseBootstrapFromRequest(
  request: NextRequest,
  room: string,
) {
  const cookieValues: Record<string, string | undefined> = {};
  for (const cookie of request.cookies.getAll()) {
    cookieValues[cookie.name] = cookie.value;
  }

  return buildRoomBootstrap(room, cookieValues);
}

export async function GET(request: NextRequest, context: RouteContext) {
  const { room } = await context.params;
  const bootstrap = await parseBootstrapFromRequest(request, room);

  if (!bootstrap.screening) {
    return NextResponse.json(
      { error: "Room not found." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  if (!bootstrap.hasAccess) {
    return NextResponse.json(
      { error: "Invite access required." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json(
      {
        messages: [],
        mutedSignatures: [],
        removedMessageIds: [],
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  const limitParam = Number(request.nextUrl.searchParams.get("limit") ?? "80");
  const limit = Number.isFinite(limitParam)
    ? Math.min(200, Math.max(1, Math.floor(limitParam)))
    : 80;

  const [messagesResult, actionsResult] = await Promise.all([
    admin
      .from("room_messages")
      .select("id,room_slug,nickname,avatar_seed,text,ts_unix_ms,phase,signature")
      .eq("room_slug", bootstrap.room)
      .order("ts_unix_ms", { ascending: false })
      .limit(limit),
    admin
      .from("host_actions")
      .select("action_type,target_signature,target_message_id,ts_unix_ms")
      .eq("room_slug", bootstrap.room)
      .order("ts_unix_ms", { ascending: true }),
  ]);

  if (messagesResult.error || !messagesResult.data || actionsResult.error) {
    if (messagesResult.error) {
      console.error("Failed to load room messages:", messagesResult.error.message);
    }
    if (actionsResult.error) {
      console.error("Failed to load host actions:", actionsResult.error.message);
    }
    return NextResponse.json(
      { error: "Failed to load room messages." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }

  const moderation = computeModerationState(
    toModerationActions(actionsResult.data as HostActionRow[]),
  );
  const mutedSet = new Set(moderation.mutedSignatures);
  const removedSet = new Set(moderation.removedMessageIds);

  const chronologicalMessages = [...(messagesResult.data as MessageRow[])]
    .reverse()
    .map(toMessage)
    .filter((message) => {
      if (removedSet.has(message.id)) {
        return false;
      }
      return !mutedSet.has(effectiveSignatureForMessage(message));
    });

  return NextResponse.json(
    {
      messages: chronologicalMessages,
      mutedSignatures: moderation.mutedSignatures,
      removedMessageIds: moderation.removedMessageIds,
    },
    { headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { room } = await context.params;
  const normalizedRoom = room.trim().toLowerCase();
  const bootstrap = await parseBootstrapFromRequest(request, normalizedRoom);
  const screening = bootstrap.screening ?? (await getScreeningConfig(normalizedRoom));

  if (!screening) {
    return NextResponse.json({ error: "Room not found." }, { status: 404 });
  }

  if (!bootstrap.hasAccess) {
    return NextResponse.json({ error: "Invite access required." }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as
    | {
        nickname?: unknown;
        avatarSeed?: unknown;
        text?: unknown;
      }
    | null;

  const nickname =
    typeof body?.nickname === "string" ? normalizeNickname(body.nickname) : "";
  const avatarSeed =
    typeof body?.avatarSeed === "string" ? body.avatarSeed.trim() : "";
  const rawText = typeof body?.text === "string" ? body.text : "";
  const text = rawText.replace(/\s+/g, " ").trim();

  if (!isValidNickname(nickname)) {
    return NextResponse.json({ error: "Invalid nickname." }, { status: 400 });
  }

  if (!avatarSeed) {
    return NextResponse.json({ error: "Missing avatar seed." }, { status: 400 });
  }

  if (!text) {
    return NextResponse.json({ error: "Message is required." }, { status: 400 });
  }

  if (text.length > screening.maxMessageChars) {
    return NextResponse.json(
      { error: `Message too long (max ${screening.maxMessageChars}).` },
      { status: 400 },
    );
  }

  const nowUnixMs = Date.now();
  const phase = computePremierePhase(nowUnixMs, screening);
  if (!isChatOpenForPhase(phase)) {
    return NextResponse.json(
      { error: "Chat is currently locked for this phase." },
      { status: 403 },
    );
  }

  const signature = identitySignature({ nickname, avatarSeed });
  const message: ChatMessage = {
    id: randomUUID(),
    room: normalizedRoom,
    nickname,
    avatarSeed,
    text,
    ts: nowUnixMs,
    phase,
    signature,
  };

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data: actionRows, error: actionsError } = await admin
      .from("host_actions")
      .select("action_type,target_signature,target_message_id,ts_unix_ms")
      .eq("room_slug", normalizedRoom)
      .order("ts_unix_ms", { ascending: true });

    if (actionsError) {
      console.error("Failed to verify moderation state:", actionsError.message);
      return NextResponse.json(
        { error: "Unable to verify moderation status." },
        { status: 500 },
      );
    }

    const moderation = computeModerationState(
      toModerationActions(actionRows as HostActionRow[]),
    );
    if (moderation.mutedSignatures.includes(signature)) {
      return NextResponse.json(
        { error: "You have been muted by the host." },
        { status: 403 },
      );
    }

    if (screening.slowModeSeconds > 0) {
      const { data: latestRow, error: latestError } = await admin
        .from("room_messages")
        .select("ts_unix_ms")
        .eq("room_slug", normalizedRoom)
        .eq("signature", signature)
        .order("ts_unix_ms", { ascending: false })
        .limit(1)
        .maybeSingle<{ ts_unix_ms: number | string }>();

      if (latestError) {
        console.error("Failed to check slow mode state:", latestError.message);
        return NextResponse.json(
          { error: "Unable to verify slow mode status." },
          { status: 500 },
        );
      }

      const lastTs = latestRow ? Number(latestRow.ts_unix_ms) : Number.NaN;
      if (
        Number.isFinite(lastTs) &&
        nowUnixMs - lastTs < screening.slowModeSeconds * 1000
      ) {
        return NextResponse.json(
          { error: "Slow mode active." },
          { status: 429 },
        );
      }
    }

    const { error: insertError } = await admin.from("room_messages").insert({
      id: message.id,
      room_slug: normalizedRoom,
      nickname: message.nickname,
      avatar_seed: message.avatarSeed,
      text: message.text,
      ts_unix_ms: message.ts,
      phase: message.phase,
      signature: message.signature ?? null,
    });

    if (insertError) {
      console.error("Failed to persist chat message:", insertError.message);
      return NextResponse.json(
        { error: "Failed to save message." },
        { status: 500 },
      );
    }

    await broadcastRoomEvent(normalizedRoom, "message", message);
  }

  return NextResponse.json({ message });
}
