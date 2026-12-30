# PLAN_SYNC_CORRECTION.md

**Status:** Locked for implementation (owner approved the start and the change in sync behaviour; review of this file waived by the owner)
**Branch:** `dirigent/sync-correction` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-30

## Goal (owner's words)

"you can investigate the sync issue", then "yes" to "Should I start a Kino job to fix the sync correction?", and "do some extensive testing on real life effects of the state before and after the change"

## Findings

1. **Correction often never starts.** Browsers send `play` and `timeupdate` before `play()` resolves. `maybeMarkStartupProgressReached` then ended the start attempt, `startPlaybackFromCanonical` returned early, and `playbackStartState` stayed at `STARTING` or `CANONICAL_SEEKED`. The correction loop and the token refresh ahead of expiry only run in `PLAYING`. After a late join `currentTime` is already far past 0.25 s, so the `play` event alone is enough.
2. **Reaching `PLAYING` exposes a seek loop.** A seek during playback makes the browser send `waiting`, then `canplay` and `playing`. `onRecovered` answered with another forced seek, without end. The old player already falls into this whenever it stalls in `STARTING` or `PLAYING`. With the fix for finding 1 alone, every late join in Chromium did.
3. **`stalled` is not always a stall.** WebKit sends it after 3 s without download progress, also while the film runs on from its buffer. No `playing` follows, so a player in `PLAYING` would stay in `BUFFERING`, with correction and the stall watchdog off.

## Locked decisions

1. A start attempt ends as `progress_reached` only once the state is `PLAYING`.
2. After buffering, the player aligns with the existing first-alignment threshold (0.5 s) instead of a forced seek, at most twice after a start or until the film has run for one correction interval. After that the normal thresholds apply. Normal thresholds alone also ended the loop, but left late viewers in WebKit about 1.6 s behind, where the old player ended 0.2 s off.
3. `stalled` counts as buffering only when the film has no data to continue (`readyState < 3`), in the coordinator and the adapter. This narrows the adapter contract in `PLAN_WEEK_4_4_ADAPTER_CONTRACT_TESTS.md`.
4. The forced seek at the end of a start stays. Without it, late viewers began about 1.2 s behind and watched a sped-up film for over 10 s.

## Behaviour change

- Viewers who start late, stall or resume are brought back to the room clock: more than 2 s off, or more than 0.5 s right after buffering, means a visible jump; otherwise 0.5 to 2 s means a speed change of 3 %.
- The token refresh ahead of expiry now also runs for viewers it skipped before.

## Seen, not changed

- If the browser refuses the film start of a viewer who already tapped in, the film stands still and no new tap is offered. Same before and after.
- In the Linux WebKit build the sound sometimes stays off after a pause and automatic resume. Also seen before the change.

## Non-goals

Film start time, correction thresholds and speeds, phase machine, API, auth, token rules, dependencies.

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit`. New unit tests use the browser's event order.
- Old and new production builds compared in Chromium and WebKit against a stand-in backend with a generated film and a controlled network. Results are in the pull request.
- `test:hls:phase` and `test:hls:room` locally against the same stand-in backend. `test:hls:bunny` needs the real CDN token and is not run locally.
