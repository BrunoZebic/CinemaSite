import type { HostActionEvent } from "@/lib/chat/types";

export interface ModerationState {
  mutedSignatures: string[];
  removedMessageIds: string[];
}

export type ModerationActionRecord = Pick<
  HostActionEvent,
  "actionType" | "targetSignature" | "targetMessageId" | "ts"
>;

export function computeModerationState(
  actions: readonly ModerationActionRecord[],
): ModerationState {
  const ordered = [...actions].sort((a, b) => a.ts - b.ts);
  const muted = new Set<string>();
  const removed = new Set<string>();

  for (const action of ordered) {
    if (action.actionType === "mute_signature" && action.targetSignature) {
      muted.add(action.targetSignature);
      continue;
    }

    if (action.actionType === "unmute_signature" && action.targetSignature) {
      muted.delete(action.targetSignature);
      continue;
    }

    if (action.actionType === "remove_message" && action.targetMessageId) {
      removed.add(action.targetMessageId);
    }
  }

  return {
    mutedSignatures: Array.from(muted),
    removedMessageIds: Array.from(removed),
  };
}
