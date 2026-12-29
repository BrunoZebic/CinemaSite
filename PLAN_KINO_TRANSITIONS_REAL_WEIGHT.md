# PLAN_KINO_TRANSITIONS_REAL_WEIGHT.md

**Status:** Locked for implementation (owner approved the start; review of this file waived by the owner)
**Branch:** `dirigent/kino-transitions` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-29
**Supersedes:** the "Option 5 Player Transitions" and "Physical Cinema-Booth Foley Audio" bullets of `PLAN_UI_VELVET_GRAND_PALAIS.md` (timings, easing, sound source). Everything else there stays locked.

## Goal (owner's words)

"Make kino transitions for video look much more smooth, real, incorporating real sound, and with each animation having real weight to it, longer duration, and believable animation speed of what it would look like in real life."

## Locked decisions

1. **One system.** The Option 5 panels, overlay, spotlight and `cinemaTransitionSound.ts` are improved in place. The synthesised oscillators/noise are removed, not kept beside the recordings.
2. **Playback timing is untouched.** No change to `lib/premiere/phase.ts`, the coordinator, drift correction, priming, API routes, or bootstrap. Animations are presentation only:
   - *Projector pre-roll* uses the already-known start time: during the last 4.2 s of `WAITING` the lamp strikes and the projector runs up. Phase stays `WAITING`, and `data-player-transition-kind` stays `none`; only `data-projector-preroll="true"` is added.
   - Everything else plays over the first seconds of the new phase, while the film (if any) is already running on canonical time.
3. **SILENCE stays absolute.** The film picture is fully black within 1.2 s of the phase change (it was 1.4 s before). Only the curtain is still visible after that; the blackout is opaque at 5.3 s and all sound ends inside the 5.6 s transition. Controls, chat and CTAs disappear exactly as before. Reduced motion: blackout immediately.
4. **Choreography lives once**, in `lib/premiere/presentation.ts`. CSS receives it as custom properties and the sound build script imports it, so picture and sound cannot drift apart.

| Transition | Total | Curtain starts | Curtain travel | Before |
|---|---|---|---|---|
| (pre-roll) | 4.2 s before LIVE | – | – | none |
| `to-live` | 5.2 s | 0.5 s | 4.2 s | 1.4 s / 1.15 s |
| `to-silence` | 5.6 s | 0.7 s | 3.9 s | 1.4 s / 1.15 s |
| `to-discussion` | 6.0 s | 0.7 s | 3.4 s | 1.4 s / 1.15 s |
| `to-closed` | 4.6 s | 0.3 s | 2.0 s | 1.4 s / 1.15 s |

   Rationale: a motorised traveller curtain runs at about 1 m/s, so half of a 9 m screen takes 4–5 s.
5. **Weight.** The curtain follows a motor profile (accelerate, constant speed, brake) through CSS `linear()` with a `cubic-bezier` fallback. Pleats gather while it opens, the hem lags behind the track and swings out after the stop, and the right half starts 90 ms after the left. Lamps warm up and cool down on filament-like curves. House lights take 3.2 s; the chat/layout transition stays at 750 ms.
6. **No first-frame flash.** `usePhaseTransition` derives the transition in the same render as the phase. Before, it published one tick later, so SILENCE could flash black before its fade.
7. **Real sound.** Recordings only, mixed offline into five short MP3 files in `public/sounds/cinema/`, with source, author, licence and edits in `public/sounds/cinema/CREDITS.md`. `scripts/sound/buildCinemaFoley.ts` rebuilds them (needs a local `ffmpeg`; no new package dependency).
   - Sounds follow player mute/volume, also mid-cue; a new transition fades out the previous one.
   - A cue that becomes ready late starts at the matching offset; it is never replayed late.
   - If audio is locked or a file fails to load, the transition runs silently.

## Non-goals

Schema, API, auth, token, dependency, or phase-machine changes. Curtain for the legacy Vimeo player (it only inherits the longer fades).

## Validation

`pnpm lint`, `pnpm build`, `pnpm test:hls:unit`. The bunny/room/phase E2E gates need secrets and a live database; they run only if the preview workflow runs them on GitHub. New unit tests: transition durations and picture-out budget, sound scheduling, late start, muting, supersession, asset presence.
