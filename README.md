# movy-stremio

A [Stremio](https://www.stremio.com/) addon that plays movies and series from
[movy.sx](https://www.movy.sx) by talking directly to the backend the site's player uses.

Paste a Movy link and you get the same sources in Stremio:

| Movy URL | Stremio id |
| --- | --- |
| `https://www.movy.sx/movie/1561726` | `tt38672588` |
| `https://www.movy.sx/tv/2190/29/3` | `tt0121955:29:3` |

Media ids are TMDB ids on Movy and IMDb ids in Stremio, so the addon resolves
`tt…` → TMDB via the same TMDB mirror the site uses.

## How the player was reversed

Everything below was recovered from the site's Turbopack chunks.

1. **Stream API** — `STREAM_API_URL = https://api.wecollege.net` (chunk `2d1q9yg8mj0zb.js`).

2. **Sources call** — one request per provider, named after a US/foreign city:

   ```
   GET https://api.wecollege.net/<city>/sources
       ?title=<encodeURIComponent(title)>   # note: the site double-encodes this
       &mediaType=movie|tv
       &year=<release year / first air year>
       &totalSeasons=<tv only>
       &seasonId=<season number>            # `Number(x) || 1`, so 1 for movies
       &episodeId=<episode number>          # `Number(x) || 1`, so 1 for movies
       &tmdbId=<tmdb id>
       &imdbId=<tt id>
       &enc=2
       &seed=<seed>
   ```

   Providers, in the order the player lists them:
   Miami, Boise, Vegas, Reno, Oakland, Seattle, Phoenix, Atlanta, Portland, Austin,
   Dallas, Tampa, Orlando (original audio), Munich, Berlin (German), Paris (French),
   Delhi (Hindi), Cancun (Spanish).

3. **Seed** — `GET https://api.wecollege.net/seed?mediaId=<tmdbId>` returns
   `{ seed, ttlMs }` (30 s TTL). It is rate limited, so it is fetched once per title
   and reused for every provider, exactly like the web player does.

4. **Payload encryption** — the response body is base64url of an XOR-encrypted JSON
   blob with the ASCII prefix `mvm1`. The keystream is produced by a small custom
   PRNG seeded with `(seed, tmdbId)`; `src/crypto.ts` is a faithful port of the
   player's decode routine (bundle module `8311`).

   Decrypted payload:

   ```json
   {
     "sources":    [{ "quality": "2160p", "url": "https://…/index-s2160p-v1-a1.m3u8" }],
     "subtitles":  [{ "url": "https://….vtt", "lang": "English" }],
     "thumbnail":  "https://…/thumbs/thumbs.vtt",
     "playlist":   "https://…/master.m3u8"
   }
   ```

5. **CDN guard** — every stream CDN (`moon.zenoak.top`, `sun.paleoak.top`, …) answers
   **403** unless the request carries `Referer: https://www.movy.sx/`. The addon
   forwards that through Stremio's `behaviorHints.proxyHeaders.request`.

## Run it

Requires [Bun](https://bun.sh) ≥ 1.1. It is plain TypeScript — Bun runs the `.ts`
files directly, there is no build step.

```bash
bun install
bun start            # http://localhost:7000
bun test             # 20 unit + crypto regression tests
bun run typecheck    # tsc --noEmit, strict
bun run dev          # same as start, with --watch
```

The HTTP server is `Bun.serve` (`index.ts`); the `src/` modules are runtime-neutral
ESM so they can be imported from tests without booting the server.

### Docker

```bash
docker build -t movy-stremio .
docker run --rm -p 7000:7000 movy-stremio
```

Images are published to GitHub Container Registry on every push to `main`/`master`
and on version tags (`v*`):

```bash
docker pull ghcr.io/piratetokenthemesong/movy-stremio:latest
docker pull ghcr.io/piratetokenthemesong/movy-stremio:v1.2.0
```

Then install in Stremio:

* Configurable (recommended): open <http://localhost:7000/configure>, pick your
  providers, and click **Install in Stremio**.
* All providers, no config: `http://localhost:7000/manifest.json`.

Local Stremio (desktop/mobile) can reach `http://localhost:7000`. For Stremio Web or
another device, expose the port (e.g. `cloudflared tunnel --url http://localhost:7000`)
and use the public URL.

## Endpoints

| Route | Purpose |
| --- | --- |
| `/configure` | Provider picker that generates a config-prefixed manifest URL |
| `/manifest.json` | Manifest (all providers) |
| `/stream/:type/:id.json` | Streams (all providers) |
| `/:config/manifest.json` | Manifest for a base64url-encoded `{"providers":[…]}` config |
| `/:config/stream/:type/:id.json` | Streams for that config |

`idPrefixes` accepts `tt…` and `tmdb:…` ids, so `tmdb:1561726` and
`tmdb:2190:29:3` work too.

## Configuration

| Env var | Default | Meaning |
| --- | --- | --- |
| `PORT` | `7000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `MOVY_LOG` | `info` | Log level: `debug`, `info`, `warn`, `error` |
| `MOVY_REQUEST_BUDGET_MS` | `12000` | How long a stream request may take before it answers with what it has |
| `MOVY_PROVIDER_TIMEOUT_MS` | `9000` | Per-provider timeout for `/sources` |
| `MOVY_TIMEOUT_MS` | `15000` | Timeout for TMDB `/seed` requests |
| `MOVY_STREAM_API` | `https://api.wecollege.net` | Stream backend |
| `MOVY_TMDB_API` | `https://db.wecollege.net/3` | TMDB mirror used for id lookups |
| `MOVY_REFERER` | `https://www.movy.sx/` | Referer sent to the API (Cloudflare 403s without it) and to the CDNs |
| `MOVY_ORIGIN` | `https://www.movy.sx` | Origin sent to the API |
| `MOVY_CONCURRENCY` | `14` | Providers queried in parallel |
| `MOVY_SOURCES_TTL_MS` | `900000` | Sources cache TTL |
| `MOVY_TMDB_TTL_MS` | `43200000` | Id/details cache TTL |
| `MOVY_SEED_SPACING_MS` | `1200` | Minimum gap between `/seed` calls |
| `MOVY_SEED_ATTEMPTS` | `3` | `/seed` attempts before giving up |
| `MOVY_DEBUG_STREAMS` | – | `1` appends per-provider errors as fake stream rows |

## Logging

Every request gets an id and everything it touches is tagged with it, so one
stream request reads as a single story:

```bash
MOVY_LOG=debug bun start
```

```
19:32:56.216 DEBUG movy:http:#0001 request method=GET path=/stream/series/tt0121955:29:3.json
19:32:56.487 INFO  movy:http:#0001 resolving title="South Park" tmdbId=2190 imdbId=tt0121955 mediaType=tv season=29 episode=3 providers=18 tmdbMs=267
19:32:57.864 DEBUG movy:http:#0001:miami seed fetched mediaId=2190 ttlMs=30000 ms=171
19:32:57.965 INFO  movy:http:#0001:miami provider ok sources=3 subtitles=0 qualities=["1080p","720p","480p"] ms=1478
19:33:06.867 WARN  movy:http:#0001 provider failed provider=reno reason="timed out after 9000ms" ms=10379
19:33:06.869 INFO  movy:http:#0001 streams ready streams=19 providersOk=10/18 subtitles=2 ms=10649 budgetMs=12000 failures={"timed out after 9000ms":5}
```

* `MOVY_LOG=info` (default) logs the resolution, one line per provider that
  answered, every failure, and a final summary with the stream count, how many
  providers answered and the grouped failure reasons.
* `MOVY_LOG=debug` adds per-hop timings, cache hits/stores, seed fetches and
  response lines. `MOVY_LOG=warn` keeps only failures.

Because providers are scrapers, some of them are routinely slow: the request
never waits longer than `MOVY_REQUEST_BUDGET_MS`, and whatever answered in time
is returned. Providers that miss the window keep working in the background and
warm the 15 minute sources cache, so the same episode is instant on the next
request.

## Probe tool

Talk to the backend without Stremio:

```bash
bun run probe movie  tt38672588
bun run probe series tt0121955 29 3
bun run probe movie  tmdb:1561726 --provider miami --streams
bun run probe --list-providers
```

## Tests

`tests/fixtures/` holds real encrypted responses captured from the API, so the suite
pins the exact keystream rather than re-deriving it:

```bash
bun test
```

* `tests/crypto.test.ts` — decodes both fixtures, and asserts that a wrong seed or a
  wrong `mediaId` fails the `mvm1` magic check.
* `tests/addon.test.ts` — id parsing, manifest shape, provider selection order,
  quality ordering, subtitle mapping, and the CDN `Referer`.

`bun run typecheck` runs `tsc --noEmit` over `index.ts`, `src/`, `tools/` and
`tests/` in strict mode.

## Notes and caveats

* `/seed` is rate limited server-side. Ask for too many titles in a burst and you get
  `{"error":"rate_limited"}`; the addon backs off, caches seeds for their TTL and caches
  sources for 15 minutes, so normal browsing is fine.
* Some providers fail routinely for some titles (`title not found on …`, `429`, `timed
  out after 9000ms`, …); the addon simply returns the providers that worked. Watch
  `MOVY_LOG=info` to see which ones and why.
* Subtitles are attached to each stream. The addon does not verify them.
* Season `0` (specials) is mapped to season 1, matching the behaviour of Movy's own player.
* This is an unofficial client. It does not host anything; it only talks to the same
  endpoints the website does.
