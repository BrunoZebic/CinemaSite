import { type RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseClient } from "@/lib/supabaseClient";
import {
  isChatMessage,
  isHostActionEvent,
  type ChatMessage,
  type HostActionEvent,
} from "@/lib/chat/types";

export type ChannelHealthStatus =
  | "SUBSCRIBED"
  | "CHANNEL_ERROR"
  | "TIMED_OUT"
  | "CLOSED"
  | "DISCONNECTED";

export type ConnectRoomOptions = {
  room: string;
  onMessage: (message: ChatMessage) => void;
  onModeration: (event: HostActionEvent) => void;
  onStatusChange?: (status: ChannelHealthStatus) => void;
  onHealthy?: () => void;
};

export type RoomRealtimeClient = {
  connect: (options: ConnectRoomOptions) => void;
  reconnect: () => void;
  disconnect: () => void;
  getStatus: () => ChannelHealthStatus;
};

export function createRoomRealtimeClient(): RoomRealtimeClient {
  let activeChannel: RealtimeChannel | null = null;
  let latestOptions: ConnectRoomOptions | null = null;
  let activeStatus: ChannelHealthStatus = "DISCONNECTED";

  function updateStatus(
    status: ChannelHealthStatus,
    options: ConnectRoomOptions | null,
  ) {
    activeStatus = status;
    options?.onStatusChange?.(status);
  }

  function disconnect(): void {
    if (!activeChannel) {
      activeStatus = "DISCONNECTED";
      return;
    }

    const channel = activeChannel;
    activeChannel = null;
    activeStatus = "DISCONNECTED";

    const supabase = getSupabaseClient();
    if (!supabase) {
      void channel.unsubscribe();
      return;
    }

    void supabase.removeChannel(channel);
  }

  function connect(options: ConnectRoomOptions): void {
    disconnect();
    latestOptions = options;

    const supabase = getSupabaseClient();
    if (!supabase) {
      updateStatus("DISCONNECTED", options);
      return;
    }

    const channelName = `premiere:${options.room}`;
    const channel = supabase.channel(channelName);
    activeChannel = channel;

    channel.on("broadcast", { event: "message" }, ({ payload }) => {
      if (activeChannel !== channel || !isChatMessage(payload)) {
        return;
      }
      options.onMessage(payload);
    });

    channel.on("broadcast", { event: "moderation" }, ({ payload }) => {
      if (activeChannel !== channel || !isHostActionEvent(payload)) {
        return;
      }
      options.onModeration(payload);
    });

    channel.subscribe((status) => {
      if (activeChannel !== channel) {
        return;
      }

      if (status === "SUBSCRIBED") {
        updateStatus("SUBSCRIBED", options);
        options.onHealthy?.();
        return;
      }

      if (
        status === "CHANNEL_ERROR" ||
        status === "TIMED_OUT" ||
        status === "CLOSED"
      ) {
        updateStatus(status, options);
        return;
      }

      updateStatus("DISCONNECTED", options);
    });
  }

  function reconnect(): void {
    if (!latestOptions) {
      return;
    }

    connect(latestOptions);
  }

  function getStatus(): ChannelHealthStatus {
    return activeStatus;
  }

  return {
    connect,
    reconnect,
    disconnect,
    getStatus,
  };
}
