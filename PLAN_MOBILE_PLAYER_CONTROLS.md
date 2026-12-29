# PLAN_MOBILE_PLAYER_CONTROLS.md

**Status:** Locked for implementation (owner approved the start; review of this file waived by the owner)
**Branch:** `dirigent/mobile-controls` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-30

## Goal (owner's words)

"meanwhile work on controls for the video on the mobile, its a bit unintuitive because you need tk hold the screen, its probably fine on pc when you just hover, also, would you be able to go full screen while the curtains are still closed? If not, disable and dont show it then until you can"

## Findings

1. **Why holding was needed.** Touching the player showed the controls on `pointerdown`. A finger has no hover, so the browser reports `pointerleave` the moment it lifts, and the player treated that like a mouse leaving: it hid the controls at once.
2. **Accidental presses.** The controls appeared under the finger while it was still down, so the click that followed a tap could land on a button that was invisible when the tap began.
3. **Full screen.** Two different things hide behind the one button:

| Browser | What goes full screen | Closed curtain, countdown, later acts |
|---|---|---|
| Desktop, Android, iPad | our whole player (Fullscreen API on the element) | all shown, works at any time |
| iPhone | only the bare `<video>`, in Apple's own player (`webkitEnterFullscreen`) | dropped: a viewer would see the still film behind the curtain |
| In-app browsers without either | nothing | button was dead |

## Locked decisions

### Tap

1. On touch and pen, one tap on the picture shows the controls and the next tap hides them. The toggle runs on `click`, so scrolling, pinching and long presses do nothing, and a control can only be pressed if it was visible when the tap began.
2. `pointerleave` hides the controls for a mouse only.
3. Controls fade after the existing 3 s without use. The countdown pauses while a finger is down, so a slow volume drag does not lose its slider.
4. A tap on the control bar never hides it.
5. A second tap within 350 ms of the first does not hide the controls again (existing cooldown, kept).
6. A tap while the doors are still opening shows the controls once they are open. The tap on the doors themselves only opens the doors.
7. Focus left on a control by a touch does not pin the controls open; keyboard focus still does. After leaving full screen by touch the fade restarts.
8. Mouse and keyboard behaviour is unchanged.
9. On touch the player drops the grey tap flash and double-tap zoom. Page scroll and pinch zoom keep working.

### Full screen button

10. Whole player can go full screen: button offered whenever the controls are, including the waiting room, countdown and closed curtain.
11. Only the bare video can (iPhone): button exists only during LIVE, once the curtain has finished opening and the video has loaded its metadata. Before that it is not rendered at all.
12. Neither can: button is never rendered.
13. If the film ends (or the curtain closes) while an iPhone is in Apple's full screen, the player leaves it, so SILENCE is not hidden behind it.
14. In front of the doors there are no controls at all, as before.

## Non-goals

Film start, phase timing, sync, drift correction, priming, API, schema, auth, dependencies. Replacing Apple's full screen on iPhone with an imitation. Any change to the look of the controls.

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit` with new tests for the full screen rules.
- New touch test in `tests/hls/room-playback.spec.ts`; `test:hls:room` and `test:hls:phase` against the local app with a stand-in backend and generated film.
- Local real-touch runs before and after the change, in Chromium, and with the iPhone's missing APIs simulated. A real iPhone is not available.
- `test:hls:bunny` needs the real CDN token and is not run locally.

## Measured, before and after

Production builds, local film, real touch input in a phone-size window:

| Check | Before | After |
|---|---|---|
| Tap on the picture, finger lifted (Chromium and WebKit) | controls gone again | controls stay, next tap hides them |
| Tap where the hidden Full button lies | went full screen by accident | only shows the controls |
| Volume slider held still for 3.6 s | – | stays; fades 3 s after lifting |
| Whole player full screen from closed curtain through countdown, opening and film (Chromium) | – | curtain, countdown and film all shown |
| iPhone's missing APIs simulated: button | – | absent until the curtain is fully open (about 6 s into the film), gone again at SILENCE, which also ends Apple's full screen |
