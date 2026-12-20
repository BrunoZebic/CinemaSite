import assert from "node:assert/strict";
import test from "node:test";
import { computeModerationState } from "../../../lib/chat/moderationState";
import type { ScreeningConfig } from "../../../lib/premiere/types";
import {
  buildRealtimeBroadcastBody,
  buildRealtimeBroadcastUrl,
} from "../../../lib/server/realtimeBroadcast";
import {
  constantTimeHexEqual,
  sanitizeScreeningForClient,
  sha256Hex,
} from "../../../lib/server/screenings";
import {
  createHostToken,
  createRoomAccessToken,
  hasValidAccessCookie,
  hasValidHostCookie,
} from "../../../lib/server/session";

test("session tokens enforce role isolation between access and host cookies", () => {
  const accessToken = createRoomAccessToken("demo");
  const hostToken = createHostToken("demo");

  assert.equal(hasValidAccessCookie(accessToken, "demo"), true);
  assert.equal(hasValidHostCookie(accessToken, "demo"), false);

  assert.equal(hasValidHostCookie(hostToken, "demo"), true);
  assert.equal(hasValidAccessCookie(hostToken, "demo"), false);
});

test("session tokens reject cross-room, expired, and tampered tokens", () => {
  const accessToken = createRoomAccessToken("demo");
  const hostToken = createHostToken("demo");

  assert.equal(hasValidAccessCookie(accessToken, "other-room"), false);
  assert.equal(hasValidHostCookie(hostToken, "other-room"), false);

  const expiredAccess = createRoomAccessToken("demo", -1_000);
  const expiredHost = createHostToken("demo", -1_000);
  assert.equal(hasValidAccessCookie(expiredAccess, "demo"), false);
  assert.equal(hasValidHostCookie(expiredHost, "demo"), false);

  const tampered = `${accessToken.slice(0, -1)}${accessToken.endsWith("a") ? "b" : "a"}`;
  assert.equal(hasValidAccessCookie(tampered, "demo"), false);
  assert.equal(hasValidAccessCookie("not.a.valid.token", "demo"), false);
  assert.equal(hasValidHostCookie(undefined, "demo"), false);
});

test("constantTimeHexEqual matches valid hashes and rejects mismatches or empty values", () => {
  const hash = sha256Hex("example-secret");
  assert.equal(constantTimeHexEqual(hash, hash), true);
  assert.equal(constantTimeHexEqual(hash, hash.toUpperCase()), true);
  assert.equal(constantTimeHexEqual(hash, sha256Hex("wrong-secret")), false);
  assert.equal(constantTimeHexEqual(hash, hash.slice(0, 10)), false);
  assert.equal(constantTimeHexEqual("", ""), false);
});

test("sanitizeScreeningForClient strips secret hashes and manifest paths via explicit allowlist", () => {
  const hlsScreening: ScreeningConfig = {
    roomSlug: "demo",
    title: "Midnight Premiere",
    premiereNumber: 7,
    premiereStartUnixMs: 1_750_000_000_000,
    filmDurationSec: 1800,
    silenceDurationSec: 20,
    discussionDurationMin: 45,
    slowModeSeconds: 60,
    maxMessageChars: 320,
    videoProvider: "hls",
    videoAssetId: "internal-asset-id",
    posterImageUrl: "https://cdn.example.com/poster.jpg",
    videoManifestPath: "/private/demo/master.m3u8",
    videoManifestUrl: "https://cdn.example.com/private/demo/master.m3u8",
    inviteCodeHash: sha256Hex("invite-secret"),
    hostPassphraseHash: sha256Hex("host-secret"),
  };

  const sanitizedHls = sanitizeScreeningForClient(hlsScreening);

  assert.equal("inviteCodeHash" in sanitizedHls, false);
  assert.equal("hostPassphraseHash" in sanitizedHls, false);
  assert.equal("videoManifestPath" in sanitizedHls, false);
  assert.equal("videoManifestUrl" in sanitizedHls, false);
  assert.equal(sanitizedHls.videoAssetId, "");
  assert.equal(sanitizedHls.roomSlug, "demo");
  assert.equal(sanitizedHls.title, "Midnight Premiere");
  assert.equal(sanitizedHls.premiereNumber, 7);
  assert.equal(sanitizedHls.posterImageUrl, "https://cdn.example.com/poster.jpg");

  const serialized = JSON.stringify(sanitizedHls);
  assert.equal(serialized.includes("inviteCodeHash"), false);
  assert.equal(serialized.includes("hostPassphraseHash"), false);
  assert.equal(serialized.includes("videoManifestPath"), false);
  assert.equal(serialized.includes("videoManifestUrl"), false);

  const vimeoScreening: ScreeningConfig = {
    ...hlsScreening,
    videoProvider: "vimeo",
    videoAssetId: "123456789",
  };
  const sanitizedVimeo = sanitizeScreeningForClient(vimeoScreening);
  assert.equal(sanitizedVimeo.videoAssetId, "123456789");
  assert.equal("inviteCodeHash" in sanitizedVimeo, false);
  assert.equal("hostPassphraseHash" in sanitizedVimeo, false);
});

test("computeModerationState replays mute, unmute, re-mute, and remove_message in timestamp order", () => {
  const result = computeModerationState([
    // Intentionally out-of-order timestamps to verify ascending replay
    {
      actionType: "unmute_signature",
      targetSignature: "alice::seed-1",
      ts: 200,
    },
    {
      actionType: "mute_signature",
      targetSignature: "alice::seed-1",
      ts: 100,
    },
    {
      actionType: "mute_signature",
      targetSignature: "bob::seed-2",
      ts: 150,
    },
    {
      actionType: "mute_signature",
      targetSignature: "alice::seed-1",
      ts: 300,
    },
    {
      actionType: "unmute_signature",
      targetSignature: "bob::seed-2",
      ts: 250,
    },
    {
      actionType: "remove_message",
      targetMessageId: "msg-1",
      ts: 180,
    },
    {
      actionType: "remove_message",
      targetMessageId: "msg-2",
      ts: 220,
    },
    {
      actionType: "remove_message",
      targetMessageId: "msg-1",
      ts: 260,
    },
  ]);

  assert.deepEqual(result.mutedSignatures, ["alice::seed-1"]);
  assert.deepEqual(result.removedMessageIds, ["msg-1", "msg-2"]);
});

test("realtimeBroadcast helpers format Supabase HTTP broadcast URL and subtopic payload", () => {
  assert.equal(
    buildRealtimeBroadcastUrl("https://project.supabase.co///"),
    "https://project.supabase.co/realtime/v1/api/broadcast",
  );

  const payload = {
    id: "msg-42",
    room: "demo",
    nickname: "Alice",
    avatarSeed: "seed-a",
    text: "Hello cinema",
    ts: 1_750_000_000_000,
    phase: "LIVE" as const,
    signature: "alice::seed-a",
  };

  assert.deepEqual(buildRealtimeBroadcastBody("demo", "message", payload), {
    messages: [
      {
        topic: "premiere:demo",
        event: "message",
        payload,
        private: false,
      },
    ],
  });
});
