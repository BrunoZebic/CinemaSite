# PLAN_BLOCKED_START_TAP.md

**Status:** Locked for implementation (owner approved the start; review of this file waived by the owner)
**Branch:** `dirigent/blocked-start-tap` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-30
**Amends:** locked decision 3 of `PLAN_WEEK_3_CODEX.md`

## Goal (owner's words)

Told "if the browser blocks the film after you've tapped in, the picture stays still with nothing to tap. I'd fix that next", the owner answered "Yes merge, and work on zhe fix".

## Finding

When the browser refuses `play()`, the player set `PRIMING_REQUIRED` in every room that asks for a first tap. The doors only show for `PRIMING_REQUIRED` while the viewer has *not* tapped in. A viewer who had tapped got the state without the doors: picture still, sync off, nothing to tap. The same happened when the browser refused the tap itself. Reproduced in Chromium and WebKit before the change.

A phone can do this after a tap, for example in Low Power Mode or after it paused the film in the background.

## Locked decisions

1. `PRIMING_REQUIRED` means only "has not walked in yet". After a refusal, a viewer who has tapped in gets `BLOCKED_AUTOPLAY`, which already shows the doors ("Film Running", "Return to your seat", "You pick up where the hall is now.").
2. A tap the browser refuses does not count as walking in, so the doors stay, before and during the film.
3. All refusals go through one place: start, resume, restart after recovery or token refresh, the correction loop, and the muted fallback after refused sound.
4. No automatic retries while blocked. The tap runs the normal start: room position, the viewer's own sound setting, sync correction.
5. If the film is started past the doors, e.g. with the play button of the phone's own full-screen player, it goes through the same start.
6. Doors, wording and styles are reused unchanged.

## Non-goals

Film start time, correction thresholds, phase machine, API, auth, token rules, dependencies, the Vimeo player.

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit` with new cases for each way in.
- Old and new production builds compared in Chromium and WebKit at phone size, against a stand-in backend with a generated film.
- `test:hls:phase` and `test:hls:room` against the same backend. `test:hls:bunny` needs the real CDN token and is not run locally.
