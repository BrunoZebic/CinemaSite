# PLAN_TYPESCRIPT_7.md

**Status:** Implemented as a trial (requested by the owner)
**Branch:** `chore/typescript-7`, based on `feat/velvet-grand-palais-cinema-ui`
**Revision:** 2026-12-31

## Goal (owner's words)

"yes, try the TypeScript 7 upgrade on a separate branch"

The reason is a faster check after every edit, mostly for coding agents.

## Findings

- TypeScript 7 no longer offers the JavaScript API that Next.js 16.1 (`next build`) and `typescript-eslint` load from the `typescript` package. Microsoft's answer is to install TypeScript 6 beside it.
- `next build` ignores type errors in `*.test.*` and `*.spec.*` files, so nothing reported the two that existed.
- One of them was a real test bug: the subtitle room test passed its label to `assertPlaybackNotStuck` where the gesture context belongs, so the check never saw how the start gesture went.

## Decisions

1. `@typescript/native` is TypeScript 7 and provides `tsc`. `typescript` is Microsoft's TypeScript 6 compatibility package, for Next.js, ESLint and other tools that load it.
2. `pnpm typecheck` runs TypeScript 7 over the whole repo, tests included.
3. `typescript-eslint` moves within its existing range to a version that supports TypeScript 6.
4. `global.d.ts` declares plain `.css` imports, which TypeScript 6 and 7 check.
5. Both type errors are fixed in the tests. No application code changes.

## Non-goals

Next.js, React or ESLint upgrades, `tsconfig.json` changes, a new CI job, `package-lock.json` (CI and `packageManager` use pnpm).

## Validation

- `pnpm lint`, `pnpm build`, `pnpm typecheck`
- `pnpm test:hls:unit`, `pnpm test:kino`, `pnpm test:safari`

`test:hls:room` and `test:hls:phase` need a running room and credentials. The change to `room-playback.spec.ts` should be confirmed there.

## Removing the second package

Once Next.js and `typescript-eslint` support TypeScript 7 directly, replace both entries with `"typescript": "^7"`.
