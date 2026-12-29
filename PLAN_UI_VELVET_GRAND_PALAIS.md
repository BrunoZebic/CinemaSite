# PLAN_UI_VELVET_GRAND_PALAIS.md

**Status:** Completed — all mandatory gates passed (lint, build, 64/64 unit, bunny smoke, 3/3 room E2E, 4/4 phase E2E)
**Branch:** feat/velvet-grand-palais-cinema-ui
**Revision:** 2026-12-24

---

## Context

Transform the screening room from a conventional dark web video-player + boxed chatroom layout into an architectural **Velvet Grand Palais** screening hall where every UI element feels like a physical, natural part of a cinema space while preserving 100% of the synchronized ritual invariants, product doctrine (`AGENTS.md` §0), and Level 4/5 E2E test contracts.

---

## Locked Visual & Spatial Architecture

### 1. The Room & Lighting (`PremiereShell.tsx`, `app/globals.css`)
- **Deep oxblood-obsidian base** (`#080406` / `#13090D`) with brushed champagne (`#E2C38D`), warm ivory (`#F4ECE3`), and muted rose-taupe (`#9D868E`) tokens.
- **Physical Overhead House Sconces (`.hall-sconces`):** Phase-reactive lighting wash — warm inviting velvet wash in `WAITING`, dimmed low with subtle screen spill in `LIVE`, extinguished to true `#000000` in `SILENCE`, raised to warm champagne lamplight in `DISCUSSION`, subdued archival glow in `CLOSED`.
- **Velvet Wall Draping (`.hall-curtain-l`, `.hall-curtain-r`) & 35mm Optical Grain (`.hall-grain`):** Subtle non-interactive framing depth that disappears completely in `SILENCE`.
- **Breathing Room Geometry (`.premiere-main`):** During `LIVE`, the projection wall commands ~72–76% of the width beside a quiet narrow Whisper Margin; during `DISCUSSION`, the layout smoothly transitions so the Salon Ledger widens (~50–54%) beside the recessed gallery poster frame; during `SILENCE`, the margin collapses completely to full stillness.
- **Optional Whisper Margin Collapse on Desktop (`LIVE`):** Viewers can collapse the margin during `LIVE` for pure screen immersion; a faint vertical champagne edge glint (`.margin-glint`) pulses subtly when new notes arrive while collapsed (no unread counters or red badges).

### 2. Phase & Time Header — 5-Act Brass Rail (`PremiereShell.tsx`, `Countdown.tsx`, `app/layout.tsx`)
- **Typography (`app/layout.tsx`):** `Fraunces` (editorial serif for titles/ceremonial copy), `Inter` (clean calm sans for marginalia), `JetBrains_Mono` (tabular timecodes and optical bench labels).
- **Single-row borderless architectural rail (`.premiere-header`):** No boxed card; separated only by a fine champagne bottom hairline. Gently dims during `LIVE` and brightens on pointer hover.
- **5-Act Roman Progression (`.act-rail-steps`):** `I` (`WAITING`) — `II` (`LIVE`) — `III` (`SILENCE`) — `IV` (`DISCUSSION`) — `V` (`CLOSED`) with glowing champagne underline beneath the active act, paired with `[data-testid="phase-badge"]` (`data-phase={phase}`).
- **Smart Theater Clock (`Countdown.tsx`):** Omits `00d` when remaining time `< 24h` (renders `HH : MM : SS` in `tabular-nums`), preserves `data-testid="phase-countdown"` and `data-countdown-label`.
- **Usher / Projectionist Key (`HostAuthInline.tsx`):** Discreet key icon + `Host` trigger tucked at the right end of the rail; unfolds an inline champagne underline passphrase entry without modal disruption.

### 3. Projection Aperture & Optical Bench Controls (`HlsSyncPlayer.tsx`, `HlsPlayerOverlays.tsx`, `HlsPlayerControls.tsx`, `VideoSyncPlayer.tsx`)
- **No visible `"Screen"` heading:** Visually hide `.video-heading` via `.sr-only` so the projection aperture is the undisputed hero.
- **35mm Corner Registration Marks (`.aperture-reg`):** Hairline `┌ ┐ └ ┘` marks at the four corners of the frame that fade nearly invisible during `LIVE` and disappear in `SILENCE`.
- **Ambient Screen Light Spill:** Soft warm projection glow behind `.video-presentation-shell` during `LIVE`, collapsing to zero shadow in `SILENCE`.
- **Light-Slit Optical Bench (`.video-controls`):** No rounded web player box — a soft dark floor gradient rises on pointer activity with hairline typographic controls (`SOUND`/`MUTED` | **16-tick etched brass lens-ring volume fader** `.optical-fader` with accessible hidden/overlay range input | `CAPTIONS` | `FULL`).
- *(Superseded by the cinema doors in `PLAN_KINO_TRANSITIONS_REAL_WEIGHT.md`, addendum.)* **Brass Aperture Iris CTA (`[data-testid="gesture-play-cta"]`):** Concentric engraved brass iris medallion that rotates/expands smoothly during `.is-accepting` / `.is-exiting` dismissal.
- **Gallery Print Recess (`DISCUSSION` / `CLOSED`):** Poster sits inside a museum mat border with an engraved champagne rule and exhibition placard (`Plate I · <Title>`).
- **Choreographed `SILENCE` Extinguish (`PLAYER_PHASE_TRANSITION_DURATION_MS = 1400`, `ROOM_PHASE_TRANSITION_DURATION_MS = 750`):** Sequenced curtain dim across margin, frame, and house sconces to pure `#000000` with understated serif `Silence`.

### 4. Whisper Margin → Salon Ledger (`ChatPanel.tsx`, `MessageList.tsx`, `Composer.tsx`, `lib/identity.ts`)
- **Zero chat boxes / zero bubbles / zero circular avatars:**
  - Separated from the projection wall only by a single vertical champagne hair-rule.
  - Compact 1-row editorial top line (`Whisper Margin` during `LIVE` / `Salon Ledger` during `DISCUSSION` / `Archived Ledger` during `CLOSED`, subtle live sage status dot, `Seated · <Nickname>`).
  - Messages (`MessageList.tsx`) render as printed marginalia: a `2px` vertical speaker hair-bar colored from a curated 8-tone muted velvet/jewel palette (`lib/identity.ts`), small-caps speaker name, quiet mono timestamp, and subtle hover/focus-only text actions (`flag` · `mute` · `host mute` · `remove`).
  - Soft top fade mask (`mask-image`) so older notes dissolve organically into the dark velvet.
- **The Ink Baseline (`Composer.tsx`):**
  - Single borderless auto-growing baseline (`[data-testid="chat-composer-input"]`) directly on the velvet with a quiet champagne `↵` return glyph.
  - A razor-thin bottom champagne hairline gauge (`.ink-gauge-fill`) along the underline reflects character usage or slow-mode cooldown smoothly alongside quiet accessible helper status text.

### 5. Entry Artifacts & Landing (`InviteGateModal.tsx`, `IdentityModal.tsx`, `app/page.tsx`)
- **Old-School Vintage Movie Ticket (`InviteGateModal.tsx`):** Authentic warm aged parchment/ivory theater ticket (`.admission-ticket`) floating on the dark velvet hall, with scalloped punch-notches, vintage crimson/sepia double-rule inner border, `"★ ADMIT ONE ★"` header, perforated tear-off stub (`№ 004182 · GRAND PALAIS · ROW A · SEAT 07`), and fountain-pen handwriting input (`[data-testid="invite-code-input"]`, `[data-testid="invite-submit"]`).
- **Fountain-Pen Handwriting (`app/layout.tsx`, `InviteGateModal.tsx`, `IdentityModal.tsx`, `Composer.tsx`, `MessageList.tsx`):** Load `La_Belle_Aurore` (`--font-handwriting`) so what the viewer writes — ticket code, seating card signature, Ink Baseline draft, and their own notes (`.message-item.is-self`) — appears in authentic old-school fountain-pen handwriting.
- *(Superseded: the seating card is gone; the viewer signs the ticket instead. See `PLAN_KINO_TRANSITIONS_REAL_WEIGHT.md`, second addendum.)* **Letterpress Seating Card (`IdentityModal.tsx`):** Tactile place card (`.seating-card`) with corner registration ticks, handwritten underline nickname field (`[data-testid="identity-nickname-input"]`), and `"Take Your Seat"` button (`[data-testid="identity-submit"]`).
- **Festival Programme Landing (`app/page.tsx`):** Minimalist Grand Palais velvet admission programme card leading into `/premiere/demo`.
- **Collapsible Sync Debug Pill (`PremiereShell.tsx`):** Starts collapsed as a discreet bottom-left `Debug · <PHASE>` toggle when `NEXT_PUBLIC_SYNC_DEBUG=true` so it never obscures the Optical Bench.
- **Roleplay Projector Status Copy (`lib/video/hlsPresentationState.ts`, `tests/hls/room-playback.spec.ts`):** Update video status lines (`Warming the lamp...`, `Matching the projector...`, `Catching the next reel...`, `Rolling in lockstep with the hall.`, `Touch the brass seal to open the lens.`, etc.) while preserving `data-footer-display-state` semantics and E2E assertions.
- **Mobile Controls Auto-Fade (`components/Video/hooks/usePlayerChromeAutoHide.ts`):** Enable 3-second auto-fade on touch devices (not only desktop hover pointers); tapping the video frame reveals the Optical Bench for 3 seconds (or toggles it off on a second tap on bare video).
- **Demo-Only Clickable 5-Act Phase Switcher (`app/api/rooms/[room]/demo-phase/route.ts`, `components/PremiereShell.tsx`):** Strictly restricted to `room === "demo"` with valid access cookie. Clicking Roman acts `I`–`V` in the top rail updates `screenings.premiere_start_unix_ms` server-side and resyncs bootstrap/video so all 5 phases can be previewed authoritatively on `demo`. Non-demo rooms always render non-interactive `<span>` acts and reject `POST /demo-phase` with `403`.
- *(Timings, easing and sound source of the next two bullets are superseded by `PLAN_KINO_TRANSITIONS_REAL_WEIGHT.md`.)*
- **Option 5 Player Transitions & Static States — "The Grand Palais Optical Gate" (`HlsPlayerOverlays.tsx`, `HlsSyncPlayer.tsx`, `VideoSyncPlayer.tsx`, `app/globals.css`):**
  - `WAITING` static: Nearly-closed matte architectural masking panels with a warm center seam glow + subtle 35mm optical gate reticle & `24 FPS · 35MM GATE` stamp behind the waiting lobby copy.
  - `WAITING → LIVE`: Masking panels glide smoothly apart (`1200ms`), live video racks cleanly into focus (`blur → sharp`), and a subtle 35mm top-right changeover cue dot flashes briefly.
  - `LIVE → SILENCE`: Brief changeover cue dot → weighted masking panels glide smoothly shut into pure `#000` `Silence`.
  - `SILENCE → DISCUSSION`: Masking panels part to exhibition alcove width + overhead museum spotlight cone fades down + film poster develops from silver-monochrome into full warm tone.
  - `DISCUSSION → CLOSED`: Panels ease gently inward, spotlight dims to resting afterglow, and poster tones into a muted archival plate.
- **Physical Cinema-Booth Foley Audio (`lib/video/cinemaTransitionSound.ts`, `tests/hls/unit/cinema-transition-sound.test.ts`):** Pure Web Audio API synthesized mechanical foley imitating each physical action (brass latch release + weighted velvet rail glide + damped end-stop for `to-live`; changeover tick + downward rail glide + airtight seal thump finishing cleanly before `SILENCE` for `to-silence`; sconce relay click + half-alcove glide for `to-discussion`; soft ease-in + latch rest for `to-closed`). Respects player mute/volume state and audio-gesture unlock; zero audio plays during steady `SILENCE`.

---

## Non-Negotiable E2E & Contract Invariants

All existing `data-testid`, `data-*`, and ARIA contracts must remain 100% intact:
- `premiere-shell` (`data-phase`, `data-phase-visual-state`, `data-transition-kind`)
- `phase-badge` (visible, `data-phase={phase}`)
- `phase-countdown` (`data-countdown-label`)
- `player-presentation-shell` (`data-phase`, `data-screen-visual-state`, `data-player-phase-visual-state`, `data-player-transition-kind`, `data-player-fullscreen`, `data-player-chrome-visible`)
- `hls-video`, `gesture-play-cta`, `waiting-lobby-overlay`, `silence-blackout`, `recovery-retry`, `subtitle-toggle` (`aria-pressed`), `fullscreen-toggle`, `phase-poster-image`, `phase-static-treatment`, `video-status-note` (`data-footer-display-state`)
- `chat-panel` (`data-chat-open`, `data-chat-phase`, `data-chat-visual-state`), `chat-composer-input` (disabled in `SILENCE`/`CLOSED`, editable in `DISCUSSION`), `chat-toggle`
- `invite-code-input`, `invite-submit`, `identity-nickname-input` (now the signature field on the ticket; `identity-submit` is gone with the seating card)
- `SILENCE` absolute precedence: zero controls, zero CTAs, zero margin text peeking through.
- No changes to playback coordinator semantics, sync logic, API routes, or auth.

---

## Validation Gates (`AGENTS.md` §3)

Because this touches `lib/premiere/presentation.ts`, `components/PremiereShell.tsx`, `components/Video/`, `components/Chat/`, and `components/Access/`:
1. `corepack pnpm lint`
2. `corepack pnpm build`
3. `corepack pnpm test:hls:unit`
4. `corepack pnpm test:hls:bunny -- --room demo`
5. `corepack pnpm test:hls:room -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium`
6. `corepack pnpm test:hls:phase -- --base-url http://localhost:3100 --room demo --project room-e2e-chromium`
