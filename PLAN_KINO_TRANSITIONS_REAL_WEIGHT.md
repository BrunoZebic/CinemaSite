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

---

## Addendum 2026-12-30: entering the room instead of pressing play

**Goal (owner's words):** "make the play button less like a standard play button and more like something entering the room ... as though you click to enter the projection room, while still being clear you need to click it". The owner also confirmed the curtain timings above; they stay locked.

1. **Same control, new meaning.** `gesture-play-cta` keeps its test id, its handler (`coordinator.handleOverlayPlaybackTap` plus audio unlock), and the conditions under which it is shown. Only its look, copy and dismissal length change. The brass iris and play triangle are removed.
2. **Doors.** The button fills the frame: padded double doors standing ajar with light behind them, and a lit brass plate that says what a tap does. On tap the doors swing inward and the viewer moves through them (120 ms accept + 1580 ms exit; it was 80 + 240 ms). Playback work starts on the tap, as before, not after the animation.
3. **Copy per state** (`doorwayCopy` in `lib/video/hlsPresentationState.ts`). The visible label is the accessible name.

| State | Sign | Label |
|---|---|---|
| WAITING | Doors Open | Enter the projection room |
| LIVE, first entry (late join, autoplay blocked) | Film Running | Slip into the projection room |
| LIVE, had entered, browser stopped playback | Film Running | Return to your seat |

4. **After the tap in WAITING** the lobby says you are inside, counts down to the film, and says it starts on its own. The status line under the frame matches.
5. **Sound.** One more recorded cue, `enter` (latch, door, cinema seat), started by the tap. It never cuts off a running projector. It follows mute and volume like the others.
6. **Reduced motion:** the doors disappear at once.

SILENCE precedence, priming, sync and film start are unchanged.

---

## Addendum 2026-12-30 (second): one ticket, signed by the viewer

**Goal (owner's words):** "i dont like having two differenr screens when entering, maybe adding another field to the ticket screen, like a your signature, which serves as your nickname".

1. **One entry screen.** `IdentityModal` is removed. The ticket (`InviteGateModal`) has a required "Your Signature" field; its value is the nickname. The rules in `lib/identity.ts` and on the server stay as they are.
2. **When the ticket is shown:**

| Access | Saved nickname | Viewer sees |
|---|---|---|
| no | no | ticket with "The Word" and an empty signature |
| no | yes | ticket with "The Word" and the saved signature filled in |
| yes (valid cookie, or room without invite) | no | the same ticket with only the signature; no request is sent |
| yes | yes | no ticket |

3. **Order.** The signature is checked before the code is sent. It is saved only after the usher accepts the code.
4. **Identity is owned by `PremiereShell`** and passed to `ChatPanel`. Storage key and format do not change, so saved nicknames keep working. An unchanged signature keeps the same `avatarSeed`; a changed one makes a new identity, as before. If the phone cannot save it (storage full), the signature lasts for that visit.
5. **Phone keyboard.** The ticket layer follows the visible area (`visualViewport`) and scrolls, so both fields and the button can be reached. The invite word is no longer auto-capitalised or auto-corrected.

The access API, tokens, cookies, film start and sync are unchanged.
