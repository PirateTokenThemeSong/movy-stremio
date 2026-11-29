# Internal: build, test, CI

Everything here is for people changing the code. Users want
[Getting started](../getting-started.md).

## Prerequisites

- [Bun](https://bun.sh) **1.1+** — there is no compiler step, `bun` runs the
  `.ts` files directly.
- Node is not required; the only dev dependencies are `typescript` (for
  `tsc --noEmit`) and `@types/bun`.

```bash
bun install
```

## Run

```bash
bun start                 # http://localhost:7000
bun run dev               # same, with --watch
PORT=7100 MOVY_LOG=debug bun start
```

`test`, `typecheck` and `probe` are the three scripts worth knowing:

```bash
bun test                  # 25 tests
bun run typecheck         # tsc --noEmit, strict, covers src/ tools/ tests/
bun run probe movie tt38672588
```

## Tests

`bun test` runs both suites:

- `tests/crypto.test.ts` — decodes two real captured responses from
  `tests/fixtures/` and asserts that a wrong seed or a wrong `mediaId` fails the
  `mvm1` magic check. The fixtures pin the exact keystream, so a refactor of
  `src/crypto.ts` cannot quietly "still work".
- `tests/addon.test.ts` — id parsing, manifest shape, provider selection order,
  quality ordering, subtitle mapping, the CDN `Referer` and `notWebReady` in
  `behaviorHints`, and the URL filtering that keeps one malformed provider URL
  from failing a whole reply.

The fixtures are expired captures: the seeds have a 30 s TTL upstream, so
nothing in them is a working credential. Do not add fresh ones with anything
identifying in them.

## Probe tool

Talks to the backend without Stremio — the fastest way to tell "the addon is
broken" from "the provider is having a bad day":

```bash
bun run probe movie  tt38672588
bun run probe series tt0121955 29 3
bun run probe movie  tmdb:1561726 --provider miami --streams
bun run probe --list-providers
```

| Flag | Meaning |
| --- | --- |
| `--provider <name\|slug>` | limit to one or more providers (repeatable) |
| `--streams` | also print the final Stremio stream objects |
| `--list-providers` | print the provider table |

It prints the resolution, each provider's timing and result, the decoded sources
and the summary the addon would log.

## Docker

```bash
docker build -t movy-stremio .
docker run --rm -p 7000:7000 movy-stremio
```

The image is `oven/bun:1-alpine`, copies `package.json`, `tsconfig.json`,
`index.ts` and `src/`, and runs `bun run index.ts` as the `bun` user. There are no
runtime dependencies, so there is no install step and the image stays ~90 MB.
`tests/`, `tools/` and the docs are excluded by `.dockerignore`.

## CI

Two workflows, both on Ubuntu runners:

- **`.github/workflows/docker.yml`** — every push to `main`/`master` and every
  pull request. Runs `bun test` + `bun run typecheck`, then builds
  `linux/amd64` + `linux/arm64` and pushes to GHCR on branch pushes (branch
  name, `sha-…`, and `latest` on the default branch). Pull requests build only.
- **`.github/workflows/release.yml`** — on tags `v*`. Verifies that the tag,
  `package.json` and `VERSION` in `src/addon.ts` agree, runs the tests, pushes
  the image with `1.2.0`, `1.2`, `1`, `latest` and `sha-…` tags, attaches the
  build provenance attestation, then publishes a GitHub Release with generated
  notes.

The image name is lowercased in a step (`${GITHUB_REPOSITORY,,}`) because the
owner login is `PirateTokenThemeSong` and Docker references must be lowercase.

## Releasing

1. Bump the version in `package.json` **and** `src/addon.ts` (`VERSION`, which is
   what Stremio shows) — CI refuses the release if they disagree with the tag.
2. Commit, then tag and push:

   ```bash
   git tag v1.2.1
   git push origin v1.2.1
   ```

3. The workflow publishes the image and the GitHub Release with generated notes.
   Edit the notes afterwards if the commits are not self-explanatory.

## Repo hygiene

- Never commit `.env`, tokens or anything from a private deployment; the addon
  needs no credentials at all.
- The addon's runtime does not read a config file — environment variables only
  (see [configuration](../configuration.md)).
- `brand/` holds the logo exports; `brand/movy-stremio.svg` is the source.
- Keep the docs split (see [`AGENTS.md`](../../AGENTS.md)): README is a landing
  page, `docs/` is the manual, `docs/internal/` is for contributors.
