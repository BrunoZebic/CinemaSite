# PLAN_FILM_AND_CURTAIN_SOUND.md

**Status:** Locked for implementation (owner approved the start; review of this file waived by the owner)
**Branch:** `dirigent/sound-and-ci` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-30
**Supersedes:** "Muted-until-explicit-unmute policy remains" in `PLAN_WEEK_3_6_UI_ADJUSTMENTS.md`. "Muted-on-gesture-start" (`AGENTS.md` 5.3) stays.

## Goal (owner's words)

"the video self mutes when sound effects from curtains come in, could we combine both sounds at the same time, and if not, revert the sound settings to what they were once the animation is finished"

## Finding

The curtain sound does not mute the film. Our own player did, on every device:

- `HlsPlaybackCoordinator` mutes the film for each start, because browsers always allow a muted start. It did so on the door tap and again when the film goes LIVE, and it never undid it.
- The curtain opens on the first moving picture, so its sound begins right after that mute. That is why the two looked connected.
- Reproduced in Chromium: sound switched on in the lobby, film start mutes it, curtain cue plays over a silent film, film still muted after the curtain.

## Can both play together?

| Platform | Both at once | Basis |
|---|---|---|
| Chromium (desktop, Android) | yes | measured in desktop Chromium at phone size, default autoplay policy |
| WebKit engine (Linux build) | yes | measured the same way |
| Safari, iPhone included | expected | the measurement above, and WebKit source for iOS (Safari 18 and 26 branches, `main`); not tried on a device |

WebKit details:

- `PlatformMediaSession::canPlayConcurrently`: an audible video only pauses other *media elements*. Web Audio, which plays the curtain, is not affected.
- `HTMLMediaElement::play()` called inside a tap lifts the sound restriction for that video element. The door tap does this, so the film may unmute later without another tap.
- If WebKit or Chromium refuses anyway, it pauses the film at the moment it is unmuted. The player detects that.
- Video volume is fixed on iPhone (hardware buttons only). Nothing here changes volume.

## Locked decisions

1. **The start stays muted.** Start time, seeking and sync are unchanged.
2. **The viewer's choice is remembered apart from the start mute** and restored as soon as `play()` succeeds, before the curtain moves. This covers the first start, late entry, resume, stall recovery and token refresh.
3. **Only the viewer changes that choice:** the sound button, the volume control, or the mute button of the phone's own full-screen player. Muted by the viewer stays muted, also when pressed during a start.
4. **Visible change:** a viewer who never touched the sound button now hears the film after walking in. Before, everyone had to press "Muted" first.
5. **Button.** It shows the viewer's choice during a start, so it does not flicker.
6. **Fallback.** If the browser refuses sound, the film runs on muted, the button says "Muted", one tap brings the sound, and each later start tries again.
7. **No tap, no sound.** A film started without a tap on the player stays muted.

## CI: the "chromium" check

The log of run 52637249784 ends in `Playwright does not support chromium on ubuntu26.04-x64` (Playwright 1.58.2, runner image `ubuntu-26.04`), before any test. `ubuntu-latest` has moved to 26.04. Playwright is updated to 1.61.1, the first version that supports it. The nightly WebKit job has the same installer and gets the same fix. No test is skipped or weakened.

Pinning the runner to `ubuntu-24.04` would be smaller, but it changes workflow files, and the login used for this work may not push those.

## Non-goals

Phase machine, sync, API, auth, token, runtime dependency or sound file changes.

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit` (new: restore, viewer mute, mute during start, recovery, refusal, no tap, native mute button).
- `test:hls:phase` now also requires an audible film while the curtain opens. `test:hls:phase` and `test:hls:room` run locally against a stand-in backend with a generated film.
- `test:hls:bunny` needs the real CDN token and is not run locally.
