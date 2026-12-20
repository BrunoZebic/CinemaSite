# PLAN_SECURITY_AND_CHAT_INTEGRITY.md

**Status:** Implemented (lint, build, and 64/64 unit tests passed; live E2E gates blocked by unreachable Supabase project hostname in `.env.local`)
**Branch:** feat/security-chat-and-hls-coordinator
**Revision:** 2026-12-20

---

## Context

An architectural audit identified critical auth/security vulnerabilities and chat data-integrity bugs across session cookies, room bootstrap serialization, Supabase Realtime broadcasting, and chat persistence/moderation:

1. **Guest-to-host privilege escalation (`lib/server/session.ts`):** `createRoomAccessToken()` and `createHostToken()` sign the exact same `{ room, exp }` payload with the same secret and no `role` claim. Any guest with `premiere_access_<room>` can copy that cookie value into `premiere_host_<room>` and gain host moderation access.
2. **Invite/host hash leakage (`lib/server/screenings.ts`):** `sanitizeScreeningForClient()` spreads `...screening` without removing `inviteCodeHash` and `hostPassphraseHash`, leaking both unsalted SHA-256 hashes in unauthenticated `GET /api/rooms/[room]/bootstrap` responses.
3. **Non-constant-time hash comparison (`access/route.ts`, `host-auth/route.ts`):** Uses `!==` instead of `crypto.timingSafeEqual`.
4. **Client-forged Realtime broadcasts & missing RLS (`lib/chat/realtime.ts`, `components/Chat/ChatPanel.tsx`, `supabase/schema.sql`):** Messages and moderation events are broadcast directly from browsers using the public anon key, and `supabase/schema.sql` has no RLS policies restricting direct PostgREST access.
5. **Host moderation vanishes on reload/late join (`messages/route.ts`):** `host_actions` are persisted but never read or applied on `GET /api/rooms/[room]/messages`, and muted signatures are not blocked on `POST /api/rooms/[room]/messages`.
6. **Chat history & write integrity (`messages/route.ts`, `ChatPanel.tsx`):**
   - `GET /messages` orders `ASC` + `.limit(limit)`, truncating the newest messages once a room exceeds 80–100 messages.
   - `POST /messages` does not enforce `slowModeSeconds`, trusts client-supplied message `id`s, and ignores Supabase insert errors.
   - Reconnecting Realtime does not refetch missed messages, while initial `SUBSCRIBED` fires a redundant `refreshBootstrap()` + `resyncToCanonicalTime()` right after SSR.
7. **Clock sync & debug timing (`app/api/time/route.ts`, `PremiereShell.tsx`, `lib/premiere/presentation.ts`):**
   - `/api/time` lacks `Cache-Control: no-store`, and client offset calculation ignores round-trip latency `(t1 - t0) / 2`.
   - `PLAYER_PHASE_TRANSITION_DURATION_MS` is still `5000` (left over from the UI verification branch).

---

## Stop-and-Ask Triggers Covered by This Plan

Per `AGENTS.md` §8, this plan explicitly requests approval for:
- **Auth/session token format change** (adding `role` claim to signed cookies; existing pre-upgrade cookies will cleanly fail verification and prompt re-entry).
- **Server API response shape extension** (`GET /api/rooms/[room]/messages` adds `mutedSignatures` and `removedMessageIds` alongside `messages`, backwards-compatible for existing readers; `GET /api/rooms/[room]/bootstrap` removes leaked `inviteCodeHash` / `hostPassphraseHash`).
- **DB schema / RLS migration** (`supabase/migrations/20261220_rls_hardening.sql` enabling RLS on `screenings`, `room_messages`, `host_actions` with deny-all for `anon`/`authenticated`; server uses service role).

---

## Scope & Non-Goals

### In Scope
- Session token role binding (`access` vs `host`) and constant-time hash comparison.
- Explicit client allowlist in `sanitizeScreeningForClient()` and `PublicScreeningConfig` type separation.
- RLS migration + updated `supabase/schema.sql`.
- Server-side Supabase Realtime broadcasts from `POST /messages` and `POST /host-actions` (removing client-side broadcast writes), plus per-instance Realtime client controller (removing module-level globals in `lib/chat/realtime.ts`).
- Persistent host moderation replay (`GET /messages`), latest-N message ordering, server-side slow-mode + mute enforcement + server-generated message IDs + error checking on inserts.
- Reconnect message catch-up and suppression of redundant initial-subscribe bootstrap churn.
- `/api/time` `Cache-Control: no-store` + RTT-adjusted offset calculation in `PremiereShell.tsx`.
- Unit tests covering session role isolation, bootstrap sanitization, moderation replay, and chat ordering.

### Non-Goals
- No new auth accounts, profiles, or user login system (preserve anonymous nickname ritual).
- No password-hashing schema migration (`invite_code_hash` / `host_passphrase_hash` remain SHA-256 hex for compatibility with existing seeded Supabase rows and CI helpers).
- No changes to Bunny CDN token signing or HLS manifest path validation.
- No changes to phase machine rules (`lib/premiere/phase.ts`) or `SILENCE` precedence.

---

## Detailed Design

### Step 1 — Session Role Isolation & Constant-Time Auth (`lib/server/session.ts`, `access/route.ts`, `host-auth/route.ts`)
- Extend `SignedPayload` in `lib/server/session.ts`:
  ```ts
  type SessionRole = "access" | "host";
  type SignedPayload = {
    room: string;
    role: SessionRole;
    exp: number;
  };
  ```
- `createRoomAccessToken(room)` sets `role: "access"`.
- `createHostToken(room)` sets `role: "host"`.
- `verifyToken(token, room, expectedRole)` verifies HMAC with `timingSafeEqual`, checks `payload.room === sanitizeRoom(room)`, `payload.role === expectedRole`, and `payload.exp > Date.now()`.
- Export `hasValidHostCookie(cookieValue, room)` alongside `hasValidAccessCookie(cookieValue, room)` and update `hasRequestHostAccess` and `lib/server/screenings.ts` (`buildRoomBootstrap`) to call `hasValidHostCookie`.
- Add `constantTimeHexEqual(a: string, b: string): boolean` in `lib/server/screenings.ts` (using `crypto.timingSafeEqual` on UTF-8 buffers with length check) and use it in `app/api/rooms/[room]/access/route.ts` and `app/api/rooms/[room]/host-auth/route.ts`.

### Step 2 — Bootstrap Sanitization (`lib/server/screenings.ts`, `lib/premiere/types.ts`)
- Replace the `...screening` spread in `sanitizeScreeningForClient()` with an explicit allowlist of client-safe fields:
  - `roomSlug`, `title`, `premiereNumber`, `premiereStartUnixMs`, `filmDurationSec`, `silenceDurationSec`, `discussionDurationMin`, `slowModeSeconds`, `maxMessageChars`, `videoProvider`, `videoAssetId` (only for `"vimeo"`, else `""`), `posterImageUrl`.
  - Explicitly omit `inviteCodeHash`, `hostPassphraseHash`, `videoManifestPath`, `videoManifestUrl`.
- Keep `ScreeningConfig` compatible with existing client components while ensuring those four sensitive fields are never present on client payloads.

### Step 3 — Persistent Moderation, Latest-N History, & Server Enforcement (`lib/chat/moderationState.ts`, `messages/route.ts`, `host-actions/route.ts`)
- Create pure helper `lib/chat/moderationState.ts`:
  - `computeModerationState(actions: HostActionEvent[]): { mutedSignatures: string[]; removedMessageIds: string[] }`
  - Replays actions in ascending `ts` order: `mute_signature` adds, `unmute_signature` removes, `remove_message` adds `targetMessageId`.
- **`GET /api/rooms/[room]/messages`:**
  - Query `room_messages` ordered by `ts_unix_ms DESC` with `.limit(limit)`, then reverse in memory so messages return chronologically (`ASC`) representing the **latest** `limit` messages.
  - Query `host_actions` for `room_slug = bootstrap.room` ordered by `ts_unix_ms ASC`.
  - Compute active `{ mutedSignatures, removedMessageIds }` via `computeModerationState`.
  - Filter out messages whose `id` is in `removedMessageIds` or whose effective signature (`message.signature ?? identitySignature(...)`) is in `mutedSignatures`.
  - Return `{ messages, mutedSignatures, removedMessageIds }` with `Cache-Control: no-store`.
- **`POST /api/rooms/[room]/messages`:**
  - Always generate `id` server-side via `randomUUID()` (ignore client-provided `id`).
  - Derive canonical sender signature server-side (`identitySignature({ nickname, avatarSeed })`) so clients cannot spoof a different signature than their nickname/avatarSeed.
  - When Supabase admin client is available:
    1. Replay `host_actions` for `normalizedRoom` and return `403` (`"You have been muted by the host."`) if sender signature is currently muted.
    2. Enforce `screening.slowModeSeconds`: query the latest message from `room_messages` for `(room_slug, signature)` and return `429` (`"Slow mode active."`) if `nowUnixMs - lastTs < screening.slowModeSeconds * 1000`.
    3. Check `{ error }` from `.insert(...)`; if persistence fails, return `500` instead of returning a fake accepted message.
- **`POST /api/rooms/[room]/host-actions`:**
  - Check `{ error }` from `.insert(...)`; return `500` on DB write failure.

### Step 4 — Server-Side Realtime Broadcasts & Instance-Scoped Client (`lib/server/realtimeBroadcast.ts`, `lib/chat/realtime.ts`, `components/Chat/ChatPanel.tsx`)
- Create `lib/server/realtimeBroadcast.ts`:
  - Uses Supabase Realtime HTTP Broadcast API (`POST ${NEXT_PUBLIC_SUPABASE_URL}/realtime/v1/api/broadcast` authenticated with `SUPABASE_SERVICE_ROLE_KEY`) to publish `{ topic: "premiere:<room>", event: "message" | "moderation", payload }` directly from `POST /messages` and `POST /host-actions`.
  - Best-effort with error logging (message/action is already persisted in Postgres; never log secrets or keys).
- Refactor `lib/chat/realtime.ts`:
  - Replace module-level mutable singletons (`activeChannel`, `activeRoom`, `latestOptions`, `activeStatus`) with a factory `createRoomRealtimeClient()` returning `{ connect, reconnect, disconnect, getStatus }`.
  - Remove client-side `sendMessageBroadcast` and `sendModerationBroadcast` (clients are subscribers only; server routes are the sole broadcast publishers).
- Update `components/Chat/ChatPanel.tsx`:
  - Own a `RoomRealtimeClient` instance via `useRef`.
  - Remove client calls to `sendMessageBroadcast` / `sendModerationBroadcast` (the API response already returns the persisted `message` / `event` for immediate optimistic local append, and server broadcast delivers to all peers; deduplication by `id` handles self-echo).
  - Hydrate `hostMutedSignatures` and `removedMessageIds` from `GET /messages`.
  - Track whether the channel was previously subscribed (`hasConnectedOnceRef`) so:
    - Initial `SUBSCRIBED` on mount does **not** trigger a redundant `refreshBootstrap()` + `resyncToCanonicalTime()`.
    - Subsequent reconnect `SUBSCRIBED` events trigger both `onChannelHealthy()` **and** a `loadMessages()` refetch so missed messages & moderation events are recovered.

### Step 5 — Supabase RLS Hardening (`supabase/schema.sql`, `supabase/migrations/20261220_rls_hardening.sql`)
- Add idempotent migration enabling Row Level Security on `screenings`, `room_messages`, and `host_actions` with no public `anon`/`authenticated` policies (default deny for client keys; server `service_role` bypasses RLS).
- Mirror the `alter table ... enable row level security;` statements in `supabase/schema.sql`.
- Note: Applying the migration in hosted Supabase is a manual SQL step (documented in final report); server behavior via service role is unaffected.

### Step 6 — Clock Sync & Presentation Timing (`app/api/time/route.ts`, `components/PremiereShell.tsx`, `lib/premiere/presentation.ts`)
- Add `Cache-Control: no-store` header to `GET /api/time`.
- In `PremiereShell.tsx` `refreshServerTime()`, measure `t0 = Date.now()` before `fetch` and `t1 = Date.now()` after response, computing `estimatedServerNow = payload.serverNowUnixMs + Math.round((t1 - t0) / 2)` and `serverOffsetMs = estimatedServerNow - t1`.
- **Open decision for review:** Confirm whether `PLAYER_PHASE_TRANSITION_DURATION_MS` in `lib/premiere/presentation.ts` should be reduced from `5000` (test-exaggerated value) back to a production value (e.g. `1200` ms) or kept at `5000` ms for now.

---

## Testing & Verification Plan

### New Unit Tests (Level 2)
- `tests/hls/unit/session-and-bootstrap.test.ts` (or dedicated `tests/unit/` runner wired into `package.json`):
  - Access token cannot verify as host token; host token cannot verify as access token.
  - Cross-room tokens and expired tokens are rejected.
  - `sanitizeScreeningForClient` strips `inviteCodeHash`, `hostPassphraseHash`, `videoManifestPath`, `videoManifestUrl`.
  - `computeModerationState` replays mute → unmute → re-mute and `remove_message` deterministically.

### Mandatory Gates (`AGENTS.md` §3)
Because this touches `app/api/rooms/`, `components/Chat/`, `components/PremiereShell.tsx`, and `lib/premiere/`:
1. `pnpm lint`
2. `pnpm build`
3. `pnpm test:hls:unit`
4. `pnpm test:hls:bunny -- --room demo`
5. `pnpm test:hls:room -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium`
6. `pnpm test:hls:phase -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium`
