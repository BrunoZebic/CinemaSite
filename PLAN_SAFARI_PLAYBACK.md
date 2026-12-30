# PLAN_SAFARI_PLAYBACK.md

**Status:** Locked for implementation (owner approved the start, including a change to how video links are signed; review of this file waived by the owner)
**Branch:** `dirigent/safari-playback` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-30

## Goal

Real films play in Safari on iPhone, iPad and Mac, and keep playing everywhere else.

## Finding

Checked in the code and in Bunny's documentation, not against a real Bunny zone (no keys here):

1. `createSignedBunnyManifestUrl` puts the signature in the query: `/screenings/x/master.m3u8?token=…`. A relative address inside a playlist does not inherit a query, so the parts are requested without a signature. In Chrome and others our `hls.js` loader adds it to each request. Safari uses Apple's own player, where nothing can add it: every part is refused.
2. Bunny: the path form "is required for HLS/DASH video delivery, where the player resolves relative segment URLs against the manifest path" ([Advanced Token Authentication](https://bunny.net/docs/cdn/security/token-authentication/advanced.md)).
3. The formula is outdated too. The site uses a plain SHA-256 over key and path. Bunny now documents only HMAC-SHA256 with the prefix `HS256-`, and changed all its own signers to it in April 2026.

## Locked decisions

1. **Link form:** `https://<zone>/bcdn_token=HS256-…&token_path=%2Fscreenings%2F<film>%2F&expires=…/screenings/<film>/master.m3u8`, with Bunny's documented HMAC. Every relative address in it stays below the signature, in every player, for picture, sound and subtitles.
2. **One form for all browsers.** No browser detection on the server.
3. **Access is not weakened:** still signed on the server only, only after the invite check, same expiry, same key, limited to the film's own folder with a trailing slash (Bunny compares by prefix).
4. **The player is not changed.** The `hls.js` loader copies signature parameters from a link's query; the new link has none, so it does nothing. It stays for links in the old form (`pnpm test:hls:url`).
5. **Token refresh is unchanged:** a refresh gives a new link, and the player loads it as before.
6. **Redaction** covers a signature in the path, also when the link is itself encoded inside another one. The token guard removes it from the path when it checks that unsigned links are refused.
7. **`pnpm kino:prepare`** signs its own requests the new way, and follows the site's link the way Apple's player does: each address in each playlist as written, nothing added. If a part is refused it says that Safari can't play the film.

## Non-goals

No change to schema, invite checks, sessions, expiry, start time, sync, player lifecycle or dependencies.

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit`, `pnpm test:kino`.
- The signature is compared with the output of Bunny's own Node.js signer.
- `pnpm test:safari` (new): the site in WebKit, with its own HLS player as in Safari, and in Chromium, against a stand-in CDN that applies Bunny's documented rules to every request: playback, subtitles, refresh, and the old link form as the counter-check. Sound cannot leave the test browsers.
- `test:hls:bunny`, `test:hls:room` and `test:hls:phase` need real keys and are not run.

## What this cannot prove

- That a real Bunny zone accepts the link. `pnpm kino:prepare --confirm` checks that before it selects a film.
- Apple's own player. WebKit on Linux has the same page engine but a different media player, and that one ignores subtitles in a stream. There the test only checks that their addresses work.
- That sound is heard. The test browsers have none.
