# PLAN_PREPARE_MOVIE_FIXES.md

**Status:** Locked for implementation (owner approved the start; review of this file waived by the owner)
**Branch:** `dirigent/prepare-movie-fixes` → draft PR into `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-30
**Builds on:** `PLAN_PREPARE_MOVIE.md`; its decisions stay

## Goal

Check the findings of a read-only review of `pnpm kino:prepare`, and fix the ones that are real.

## Findings and decisions

1. **Playlists of both picture sizes are compared as text.** The feared rounding difference did not occur: not with real Stalker parts joined to 160 minutes, not in 20 short clips at four frame rates. Still, nothing guarantees identical text, and the comparison comes after hours of work. So piece count and the length of every piece are compared, with less than half a frame of tolerance, and the total of each size with the film (0.5 s, as before).
   What does occur: a finished part that is damaged on the disk, for example by a power cut, fails this check on every rerun. A rerun now counts the frames of finished parts and converts damaged ones again.
2. **Same film, same time skips the room check.** Real. If title, invite code or host passphrase would change, the changes are named, and within 2 hours of the start they need `--replace-running`. If nothing changes, a rerun is still always allowed. A new host passphrase is now also named when the film changes.
3. **An empty lock file blocks forever.** Real, also for `0` and negative numbers. Only a whole positive number of a living process holds the lock. The message names the file.
4. **No patience with the CDN.** Real. No answer, 404, 429 and 5xx are asked again for about half a minute; a refusal (401, 403) is final. Bunny documents no figure for the delay after an upload. A server error on the unsigned request is no longer reported as an unprotected film.
5. **The early check tries only the subtitle playlist.** Real. It now tries the smallest file of every kind (playlist, picture, subtitles), never the master.
6. **Disk estimate shrinks to nothing on a nearly finished run.** Real. The finished stream is written next to the parts, so its full size is always counted until the picture is done.
7. **A copied keys file is not ignored by git.** Real. `*.env`, `*.env.*` and `*.env~` are ignored; the two empty examples are not.

## Non-goals

No change to the stream, the addresses, the keys, the site, the schema or token rules. No new dependency.

## Validation

- `pnpm lint`, `pnpm build`, `pnpm test:hls:unit`, `pnpm test:kino`, `pnpm test:safari`. Each real finding has a test that failed before.
- By hand: clips of a real film in a temporary folder, removed afterwards.
- `test:hls:bunny` needs the real CDN token and is not run.
