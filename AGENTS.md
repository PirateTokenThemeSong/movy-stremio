# AGENTS.md

## What this is

`movy-stremio` — a Stremio addon for movy.sx. Bun + TypeScript, no build step, no
runtime dependencies, no credentials: it calls the same backend the website's
player calls and decodes the response.

## Layout

- `index.ts` — `Bun.serve`: router, config page, request ids. The only file that
  touches HTTP.
- `src/addon.ts` — id parsing, TMDB resolution, provider→stream mapping, the
  request budget.
- `src/movy.ts` — backend client: TMDB mirror, `/seed`, `/<city>/sources`,
  caches, provider table.
- `src/crypto.ts` — the `mvm1` payload decoder; a port of the player's own
  routine, not a reconstruction.
- `src/logger.ts` — levelled logger with per-request child loggers.
- `tools/probe.ts` — CLI against the backend, no Stremio needed.
- `tests/` — unit + crypto regression tests; `tests/fixtures/` holds real
  captured responses that pin the keystream.
- `docs/` — user docs; `docs/internal/` for contributors. `brand/` holds the logo.

## Build & test

```bash
bun install
bun test                  # 20 tests
bun run typecheck         # tsc --noEmit, strict
bun start                 # http://localhost:7000
bun run probe movie tt38672588
```

There is nothing to compile and nothing to bundle: `bun run index.ts` is the
whole build.

## Conventions

- **TypeScript strict** — the typecheck covers `index.ts`, `src/`, `tools/`,
  `tests/`. No `any` escapes, no `@ts-ignore`.
- **No new runtime dependencies.** The addon is `Bun.serve` + `fetch` on purpose;
  a dependency has to earn its place.
- **The budget never aborts.** `MOVY_REQUEST_BUDGET_MS` stops *waiting*, so slow
  providers keep warming the cache. Do not turn it into an abort.
- **Crypto stays pinned.** Any change to `src/crypto.ts` must still decode both
  fixtures in `tests/crypto.test.ts`; if the upstream format changes, capture a
  new response and replace the fixture, never re-derive the keystream in the
  test.
- **Provider list is compiled in** (`src/movy.ts`, in the site's own order). The
  order is user-visible; do not sort it.
- **Logging** — one request id, one story. New hops take a child logger
  (`logger.child('miami')`) instead of a new tag format.
- **Secrets** — there are none to commit. Never add `.env`, tokens, a real
  deployment URL or a working seed/source URL to the repo or to a fixture.

## Documentation (keep it split)

- `README.md` is a landing page: what it is, what it does, links. No instructions,
  no env tables, no protocol details.
- `docs/` is the user manual (`getting-started`, `configuration`,
  `troubleshooting`).
- `docs/internal/` is for contributors (`architecture` — including the reverse
  engineering notes — and `build`, CI and releases).
- Update the matching doc when behaviour changes; do not grow the README.

## Workflow (required)

After **every** change:

1. run `bun test` and `bun run typecheck`,
2. commit with a short imperative message,
3. push to `origin master`.

Do not batch unrelated work; do not leave the tree dirty when you stop.
