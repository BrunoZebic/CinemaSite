# Live Cinema Premiere Platform (Screening #1 Readiness)

This build implements:
- invite-code room access
- host passphrase controls
- HLS playback with native Safari support + `hls.js` fallback
- Bunny CDN advanced token signing (server-side only, in the path of the link so that Safari can play it)
- custom video controls, iOS priming flow, and reconnect-safe resync
- 5-phase room flow (`WAITING`, `LIVE`, `SILENCE`, `DISCUSSION`, `CLOSED`)
- persisted chat archive (`room_messages`)
- persisted host moderation actions (`host_actions`)
- realtime reconnect watchdog + post-reconnect bootstrap re-fetch/resync

## Setup

0. Use Node.js `>=20.9.0`.

1. Install dependencies:
```bash
pnpm install
```

2. Configure environment:
```bash
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
ROOM_COOKIE_SECRET=...
NEXT_PUBLIC_SYNC_DEBUG=false
REHEARSAL_SCRUB_ENABLED=false
BUNNY_CDN_BASE_URL=...
BUNNY_TOKEN_AUTH_KEY=...
BUNNY_TOKEN_AUTH_MODE=advanced
BUNNY_TOKEN_EXPIRY_SEC=...
```

3. Apply database schema in Supabase SQL editor:
```sql
-- run file:
-- supabase/schema.sql
```

4. Seed a screening row in `screenings` with:
- `room_slug`
- `premiere_start_unix_ms` (UTC ms)
- `film_duration_sec`
- `silence_duration_sec` (default 20)
- `discussion_duration_min`
- `video_provider` = `hls`
- `video_manifest_path` = canonical relative path (example: `/screenings/film-slug/master.m3u8`)
- `video_asset_id` is optional legacy for Vimeo rooms only
- `invite_code_hash` = SHA-256 hex of invite code
- `host_passphrase_hash` = SHA-256 hex of host passphrase

Manifest hardening notes:
- store path only (not full URL) in `video_manifest_path`
- no protocol/hostname/query/`..` allowed
- signed manifest URL is minted in bootstrap only after invite-cookie validation
- unsigned manifest URLs are never returned in production bootstrap responses

## Prepare a Film

One command converts a film, uploads it to Bunny, selects it for the room and checks that it plays:

```bash
pnpm kino:prepare stalker "2027-01-02 20:30"             # checks and estimates only
pnpm kino:prepare stalker "2027-01-02 20:30" --confirm   # does it
```

(`corepack pnpm ...` if `pnpm` is not installed. Run `pnpm install` once first.)

- The film is a file, or part of its name in `~/Movies`. The showtime is your local time. The room is `demo` unless you give `--room`.
- Croatian subtitles come from `<film>.hr.srt` next to the film, or from inside it.
- Without `--confirm`, nothing is uploaded and the screening is not touched.
- Stop it with Ctrl+C; the same command continues where it stopped. The original film is only read.
- Within two hours of the start, replacing the film or changing its title, invite code or host passphrase needs `--replace-running`.
- Converted films stay in `~/.local/share/kino`. Delete a folder there once its screening is over.
- `pnpm kino:prepare --help` lists all options.

**Once, before the first film:** the command reads its keys from `~/.config/kino/keys.env`, outside this repository.

```bash
mkdir -p ~/.config/kino
cp kino-keys.example.env ~/.config/kino/keys.env
chmod 600 ~/.config/kino/keys.env
```

Fill in that copy. [kino-keys.example.env](kino-keys.example.env) says where each key is found. Uploading needs the password of the Bunny *storage zone*; the token key alone is not enough.

ffmpeg and the silent browser for the playback check are taken from the system or, if missing, from a temporary `nix` package. `pnpm test:kino` tests the command with a generated film and stand-ins for Bunny, the database and the site.

## Bunny HLS Checklist

- MIME types:
  - `.m3u8` -> `application/vnd.apple.mpegurl`
  - `.ts` -> `video/mp2t`
  - `.m4s` -> `video/iso.segment`
  - `.vtt` -> `text/vtt`
- byte-range requests enabled
- CORS allows your Vercel origin(s), for `.m3u8`, `.ts` and `.vtt`
- CDN caching enabled for segments and playlists
- Security > Token Authentication: on. Its key is `BUNNY_TOKEN_AUTH_KEY`.
- Security > Token IP Validation: off. The links are not tied to an IP address.
- Security > Block Direct URL File Access: off. Players may ask without a referrer.
- playlists name their parts with relative addresses, which inherit the signature

5. Start development server:
```bash
pnpm dev
```

6. Open:
```text
http://localhost:3000/premiere/demo
```

## API Endpoints
- `GET /api/time`
- `GET /api/rooms/[room]/bootstrap`
- `POST /api/rooms/[room]/access`
- `POST /api/rooms/[room]/host-auth`
- `GET /api/rooms/[room]/messages`
- `POST /api/rooms/[room]/messages`
- `POST /api/rooms/[room]/host-actions`

## Scripts
- `pnpm dev`
- `pnpm lint`
- `pnpm build`
- `pnpm test:hls:unit`
- `pnpm kino:prepare <film> "<showtime>"`
- `pnpm test:kino`
- `pnpm test:safari`: plays a generated film in the site, in WebKit and Chromium, from a stand-in with Bunny's token rules (nix, or ffmpeg and Playwright's browsers; no sound)
- `pnpm start`
- `pnpm test:hls:url -- --url "<manifest-url>"`
- `pnpm test:hls:bunny -- --room demo`
- `pnpm test:hls:guard -- --url "<signed-manifest-url>"`
- `pnpm test:hls:room -- --base-url http://localhost:3100 --room demo --invite-code "<code>"`
- `pnpm test:hls:phase -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium`
- `pnpm test:hls:room -- --base-url https://preview.example.vercel.app --room ci-room --invite-code "<code>" --project room-e2e-chromium`

## Week 4 HLS Self-Test Harness

Install Playwright Chromium once:
```bash
pnpm playwright:install
```

Smoke modes:
```bash
# direct URL smoke
pnpm test:hls:url -- --url "https://.../master.m3u8"

# Bunny room smoke (auto signs URL from DB + strict token guard)
pnpm test:hls:bunny -- --room demo
```

PowerShell note: quote full URLs in single quotes to keep `&` query params intact.

Optional full room E2E:
```bash
pnpm test:hls:room -- --base-url http://localhost:3100 --room demo --invite-code "..."
```

Recommended local validation order:
```bash
pnpm lint
pnpm build
pnpm test:hls:bunny -- --room demo
pnpm exec tsx scripts/hls/resetCiRoom.ts --room demo --start-offset-sec -90
pnpm test:hls:room -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium
pnpm test:hls:phase -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium
```

If `HLS_TEST_SUBTITLE_ROOM` is set locally, the room suite also runs the optional
subtitle-room coverage. Reset that room into `LIVE` before the room suite too:
```bash
pnpm exec tsx scripts/hls/resetCiRoom.ts --room "$HLS_TEST_SUBTITLE_ROOM" --start-offset-sec -90
```

Known local workflow caveats:
- `tests/hls/phase-transition-ui.spec.ts` intentionally mutates shared room timing. If you rerun `pnpm test:hls:room` after the phase suite, reset `demo` back into `LIVE` first.
- If `HLS_TEST_SUBTITLE_ROOM` is set in `.env.local`, your local room suite is stricter than CI workflows that only reset the main room. Reset the subtitle room as well before reruns.
- Do not run localhost-backed `test:hls:room` and `test:hls:phase` in parallel; both can try to manage the same local Playwright web server and collide on port `3100`.
- CI preview/nightly workflows reset the primary CI room before each job. Local reruns need the same manual reset discipline when using shared test rooms.

Remote room E2E note:
- `scripts/hls/runRoomE2E.ts` only starts a local `pnpm dev` server for `localhost` / `127.0.0.1` base URLs.
- Vercel preview and production URLs run directly against the deployed app.

Behavior highlights:
- smoke server binds to `127.0.0.1` and browser origin is always `http://localhost:4173` (or `HLS_SMOKE_PORT`)
- room E2E canonical origin is `http://localhost:3100` (or `HLS_TEST_BASE_URL`)
- strict token guard fails if unsigned URLs are public (`2xx`) or redirect (`3xx`)
- retry is one time only and only for timeout/network/5xx classes in Bunny smoke mode
- all test diagnostics redact auth params (`token`, `bcdn_token`, `expires`, `token_path`), in the query and in the path
- full suite requires Bunny CORS to allow both `http://localhost:4173` and `http://localhost:3100`
- if room Chromium E2E fails with `MEDIA_ERR_SRC_NOT_SUPPORTED` and video source points to `.m3u8`, treat it as engine-selection/native-path regression before CORS triage

Recommended Bunny CORS dev snippet:
- allow origins: `http://localhost:4173`, `http://localhost:3100`
- allow methods: `GET, HEAD, OPTIONS`
- allow request headers: `Range`

## GitHub Actions CI

This repo uses GitHub Actions for verification only. Vercel remains the only
deployment system.

Workflows:
- `PR Quality`: runs `pnpm lint` and `pnpm build` on PRs to `main`
- `Preview Room E2E`: runs Chromium room playback plus phase-transition UI E2E after a successful Vercel preview deployment
- `Nightly Room E2E`: runs WebKit room playback plus phase-transition UI E2E on a nightly schedule against production

Required GitHub repository variables:
- `CI_HLS_ROOM`
- `CI_HLS_PROD_BASE_URL`
- `CI_SUPABASE_URL`

Required GitHub repository secrets:
- `CI_HLS_INVITE_CODE`
- `CI_HLS_HOST_SECRET` (reserved for future host/auth flows; safe to set now)
- `CI_SUPABASE_SERVICE_ROLE_KEY`

Dedicated CI room requirements:
- create one active screening row reserved for CI
- point `CI_HLS_ROOM` at that room slug
- ensure the room uses a valid HLS manifest and invite code
- the CI workflows reset `premiere_start_unix_ms` before each job to force the room into `LIVE` for playback verification; the phase suite then applies its own deterministic offsets internally

Manual dispatch inputs:
- Preview Room E2E requires `base_url` and `git_ref`, with optional `room`
- Nightly Room E2E accepts optional `base_url`, `git_ref`, and `room`

Artifact policy:
- failing or cancelled room E2E workflows upload `test-results/**` and `playwright-report/**`
- artifacts are retained for 14 days

## Rehearsal Debug Overlay

Enable sync debug overlay:
```bash
NEXT_PUBLIC_SYNC_DEBUG=true
```

Overlay fields:
- `phase`
- `playerTime`
- `targetTime`
- `drift`
- `channelStatus`
- `isDriftLoopActive`
- `serverOffsetMs`
- `readyState`
- `buffering`
- `lastResyncAt`

Disable for public event builds.

## Third-Party Media

The transition sounds in `public/sounds/cinema/` are edited from Work With Sounds recordings (CC BY 4.0) and two public-domain door recordings. Sources, authors and changes: [public/sounds/cinema/CREDITS.md](public/sounds/cinema/CREDITS.md).
