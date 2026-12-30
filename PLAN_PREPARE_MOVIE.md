# PLAN_PREPARE_MOVIE.md

**Status:** Locked for implementation (owner approved the start; review of this file waived by the owner)
**Branch:** `dirigent/prepare-movie` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-30

## Goal (owner's words)

"i wanna automate that whole process of getting a movie ready for projection", with "mknimal input from me": "all the files will be in formst that needs to be transformed, that and the upload to bunny and then selection of that movie". First real run: Stalker.

## How a film is selected today

- A room is one row in `screenings`, keyed by `room_slug`. The film is that row's `video_manifest_path` (`/screenings/<dir>/master.m3u8`), the showtime is `premiere_start_unix_ms`, and `film_duration_sec` decides when SILENCE begins.
- The site signs the path when a viewer with an accepted invite code asks for the room. The landing page opens room `demo`.
- The player only looks for an **English** subtitle track, so a Croatian one would never be shown.

## Locked decisions

1. **One command:** `pnpm kino:prepare <film> "<showtime>"`. Film is a path or part of a file name in `~/Movies`. Showtime is local time. Room defaults to `demo`.
2. **Dry run by default.** It reads only: film, disk, room, storage key. It encodes a few seconds in a temporary folder to estimate size and time. Uploading and changing the screening need `--confirm`. `--convert-only` converts on this computer and stops.
3. **Stream:** H.264 High 8-bit plus stereo AAC in MPEG-TS HLS, 6 s segments, keyframe every 2 s. Up to 1080p (CRF 20, at most 6 Mbit/s), plus 480p (at most 1.2 Mbit/s) for slow connections. MPEG-TS because the existing subtitle segmenting is built for it.
4. **Resume:** the picture is converted in 2-minute parts that are kept once finished. Uploads skip files whose size and checksum Bunny already has. `master.m3u8` goes last. The original is only opened for reading.
5. **New address per version:** the Bunny folder name contains a hash of film, settings and subtitles, so no cached old file can mix with a new one.
6. **Subtitles:** `<film>.hr.srt` next to the film, else a Croatian text track inside it, else stop and ask (`--subtitles <file>` or `none`). Segmenting reuses `lib/subtitles/hlsVtt.ts`. Windows-1250 files are read correctly, and Croatian that was misread as Western European (æ è ð for ć č đ, as in the track inside Stalker) is repaired if none of the right letters occur.
7. **Player change (small):** an English track is still taken first; if there is none, a Croatian one is used. Nothing else changes.
8. **Keys** are read from `~/.config/kino/keys.env`, never from the repository, and are not passed to child processes. All output is redacted. The file must not be readable by others.
9. **Selection is last**, after storage was re-listed, the CDN delivered matching bytes, unsigned links were refused, and the stream decoded and played in a silent browser. The database write only applies if the row is still as it was read.
10. **Running screenings are protected:** if the room's screening is running or starts within 2 hours, the command stops unless `--replace-running` is given. Any other planned screening it replaces is named.
11. **Invite code:** a room without one is refused, so a film never ends up public by accident.
12. **Costs** use Bunny's published prices, with source and date.

## Changes from what a room does today

- When the film changes, the old film's poster is removed from the row. Chat history stays; it belongs to the room.

## Non-goals

No admin page, library, or schema, API, auth or token change. No new dependency: ffmpeg and the test browser come from the `PATH` or a temporary `nix` package. No HDR conversion (such films are refused).

## Seen, not changed

- Safari uses Apple's own player. The site signs with query parameters, which that player does not repeat for the parts of a stream; Bunny's documentation requires path-based tokens for that. The command checks this and says so. A fix would be a token change and needs the owner. (Done since: PLAN_SAFARI_PLAYBACK.md.)

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit` (new tests for all pure parts and the subtitle choice).
- `pnpm test:kino`: the whole command against stand-ins for Bunny, the database and the site, with a generated film.
- By hand: clips of real films in a temporary folder, removed afterwards.
- `test:hls:bunny` needs the real CDN token and is not run.
