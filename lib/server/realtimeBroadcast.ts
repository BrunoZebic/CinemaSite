import type { ChatMessage, HostActionEvent } from "@/lib/chat/types";

type RoomBroadcastEventMap = {
  message: ChatMessage;
  moderation: HostActionEvent;
};

export type RoomBroadcastEventName = keyof RoomBroadcastEventMap;

const BROADCAST_TIMEOUT_MS = 5_000;

export function buildRealtimeBroadcastUrl(supabaseUrl: string): string {
  const normalizedBase = supabaseUrl.trim().replace(/\/+$/, "");
  return `${normalizedBase}/realtime/v1/api/broadcast`;
}

export function buildRealtimeBroadcastBody<E extends RoomBroadcastEventName>(
  room: string,
  event: E,
  payload: RoomBroadcastEventMap[E],
) {
  return {
    messages: [
      {
        topic: `premiere:${room}`,
        event,
        payload,
        private: false,
      },
    ],
  };
}

export async function broadcastRoomEvent<E extends RoomBroadcastEventName>(
  room: string,
  event: E,
  payload: RoomBroadcastEventMap[E],
): Promise<boolean> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl || !serviceRoleKey) {
    return false;
  }

  const endpoint = buildRealtimeBroadcastUrl(supabaseUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BROADCAST_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildRealtimeBroadcastBody(room, event, payload)),
      signal: controller.signal,
    });

    if (!response.ok) {
      console.error(
        `[realtimeBroadcast] Broadcast failed for room "${room}" event "${event}" (status ${response.status}).`,
      );
      return false;
    }

    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    console.error(
      `[realtimeBroadcast] Broadcast error for room "${room}" event "${event}": ${reason}`,
    );
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
