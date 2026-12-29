# PLAN_CINEMATIC_COUNTDOWN.md

**Status:** Locked for implementation (owner approved the start; review of this file waived by the owner)
**Branch:** `dirigent/cinematic-countdown` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-29
**Changes:** decision 2 of `PLAN_KINO_TRANSITIONS_REAL_WEIGHT.md` for `to-live` only (when the opening starts). Its durations, easing and sounds stay locked.

## Goal (owner's words)

- "could have the timer be a bit more cinematic instead of a basic numeral timer?"
- "did the timing of the animation change? I thought that last time the curtains were still being opened when wb logo showed up, this time it was already fully open?"

## Finding: why the curtain was already open

The curtain ran on the clock, not on the picture. Measured in the real app with a local film, counted from the moment the room turns LIVE:

| Case | Curtain moves | Curtain open | Picture starts | Curtain at first picture |
|---|---|---|---|---|
| Inside before the start | 0.9 s | 4.2 s | 0.0 s | 8 % (resting gap) |
| Doors tapped about 4 s after the start | 0.9 s | 4.2 s | 4.4 s | 96 % |
| Stream never delivers | 0.9 s | 4.2 s | never | – |

The animation itself did not change. Whenever the picture came later than the clock (doors tapped after the start, or a slow phone or network), the curtain had opened without it. Which of these the owner hit cannot be known afterwards.

## Locked decisions

### Curtain

1. **The opening waits for the picture.** On WAITING → LIVE the player stays in its waiting look (`data-curtain="held"`, lamp burning behind the cloth) until the film picture is moving. Then the existing `to-live` choreography and its sound run, with unchanged speed and durations.
2. **"Moving" means** 0.2 s of film shown on screen while playing (`requestVideoFrameCallback`), or 1 s of advancing playback time for browsers that do not report frames.
3. **Nobody is left behind a closed curtain.** The hold ends, whatever happens, on the first of:

| Situation | Result |
|---|---|
| Picture is moving | curtain opens with the picture |
| No picture 10 s after the room turned LIVE (slow stream, autoplay blocked, doors not opened) | curtain opens anyway |
| Player gave up (`DEGRADED`) or has no usable stream | curtain opens at once, so the retry button and message are in view |
| Page opened while the film runs (late join, reload) | curtain is already open, as in a real hall |
| Doors tapped within 10 s of the start | curtain opens with that viewer's picture |
| Doors tapped later than that | curtain is already open; it does not cover a running film |
| SILENCE or any later phase | the hold is dropped; blackout precedence is unchanged |

4. **Presentation only.** No change to `lib/premiere/phase.ts`, the coordinator, sync, priming, API, or film start. `data-phase` on the player keeps telling the truth. `data-player-transition-kind="to-live"` now starts when the curtain is released, so it can begin later than the room's own transition; the phase E2E checks them one after the other.

### Countdown (WAITING only)

5. **Marquee sign.** Split-flap digits in days, hours, minutes and seconds. Leading units that are zero are left out, but minutes always stay. A small version replaces the header timer; a large one with running bulbs hangs in the lobby.
6. **Film leader.** For the last 10 seconds the lobby gives way to a film leader thrown on the closed curtain: rings, cross, a hand that sweeps once per second, and one big number. It is dim at first. At 4.2 s the existing pre-roll strikes the lamp and the leader comes up to full light with it.
7. **Clock.** Both follow the server-corrected clock that also decides the phase, and change on the exact second. The old timer used the uncorrected device clock.
8. **Doors.** The leader is only drawn for viewers who are inside. Doors stay on top and tappable; the header sign keeps counting for people outside.
9. **Accessibility.** Digits are hidden from assistive technology. The sign is a `role="timer"` with a spoken name such as "Starts in 2 hours 5 minutes". It never announces by itself; two short announcements are made, at one minute and at ten seconds. The old timer announced every second, in every phase; the plain timer kept for later phases becomes a silent `role="timer"` too.
10. **Reduced motion.** Digits change without flapping, bulbs are steady, the leader shows rings and number without sweep, flicker or lamp strike. The curtain still waits for the picture and then stands open at once, as before.

## Non-goals

Schema, API, auth, token, dependency, phase-machine or coordinator changes. New sounds or images: everything here is drawn with CSS and SVG. A cinematic timer in LIVE, SILENCE or DISCUSSION. The legacy Vimeo player has no curtain to hold.

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit`, with new unit tests for countdown maths and wording, picture detection and hold rules.
- `test:hls:phase` and `test:hls:room` against the local app with a stand-in backend and a generated test film (no secrets, no live database).
- The table under "Finding" measured again after the change, plus phone-size screenshots of each state.
- `test:hls:bunny` needs the real CDN token and is not run locally.

## Measured after the change

Production build, local film, counted from the moment the room turns LIVE:

| Case | Picture starts | Curtain moves | Curtain open | Curtain at first picture |
|---|---|---|---|---|
| Inside before the start | 0.0 s | 1.3 s | 4.5 s | 8 % |
| Slow stream | 1.4 s | 2.7 s | 5.9 s | 8 % |
| Doors tapped about 4 s after the start | 3.6 s | 4.9 s | 8.1 s | 8 % |
| Doors tapped about 12 s after the start | 11.1 s | 10.9 s | 14.2 s | 11 % (opened by the 10 s limit) |
| Doors never opened, or no picture | never | 10.9 s | 14.2 s | – |
| Page opened 30 s into the film | 0.9 s | – | at once | 97 % |

The curtain needs the same 3.2 s from first visible movement to open as before.
