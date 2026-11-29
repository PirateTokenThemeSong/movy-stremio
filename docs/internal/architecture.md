# Internal: architecture

How the addon is put together, and what it had to reverse-engineer to work.

## Shape

```
movy-stremio/
  index.ts              Bun.serve: router, config page, request ids
  src/addon.ts          manifest, id parsing, provider→stream mapping, budget
  src/movy.ts           backend client: TMDB mirror, /seed, /<city>/sources, caches
  src/crypto.ts         decoder for the encrypted sources payload (mvm1)
  src/logger.ts         levelled logger, request-scoped child loggers
  tools/probe.ts        CLI to hit the backend without Stremio
  tests/                unit + crypto regression tests, real captured fixtures
  docs/                 user docs; docs/internal/ for this
  brand/                logo exports
  .github/workflows/    docker (branches) + release (tags)
```

The `src/` modules are runtime-neutral ESM: tests import them without booting
`Bun.serve`, and `index.ts` is the only file that touches HTTP.

## Request flow

`GET /stream/:type/:id.json` (or `/:config/…`) →

1. **Parse the id** (`parseId`) — `tt…`, `tt…:season:episode`, `tmdb:id`,
   `tmdb:id:season:episode`. Anything else answers `{"streams":[]}`.
2. **Resolve to TMDB** (`findByImdb`, `getDetails`) — the site keys everything by
   TMDB id, Stremio speaks IMDb, so an `tt…` id is looked up on the TMDB mirror
   the site uses. Details give title, year, season count and the canonical
   IMDb id (used in the `/sources` call).
3. **Pick providers** — the per-install config (`{"providers":[…]}`) filtered to
   the site's own order; empty or unknown means all 18.
4. **Scrape in parallel** (`fetchAllSources`, `MOVY_CONCURRENCY`) — one
   `/<city>/sources` call per provider, all sharing one seed per title.
5. **Answer inside the budget** — the sweep is raced against
   `MOVY_REQUEST_BUDGET_MS`. Whatever finished is mapped to streams and returned;
   the rest keeps running, logs its result and warms the cache.
6. **Map to the response** (`makeStream`) — `name` is `📕 Movy · <City>`, `title` is
   the quality, CDN `Referer` goes in `behaviorHints.proxyHeaders.request`, and
   the provider's `master.m3u8` is appended as an adaptive row when it is not
   already in the list. Qualities sort 2160p → 480p → unknown.

A client disconnect (`req.signal`) aborts the sweep: no point scraping for a
request nobody is waiting for.

## Protocol surface (Stremio and Nuvio)

Stremio and Nuvio share the same manifest/resource protocol, but they read
responses differently, so the wire format is kept to the intersection of the two
documents ([Nuvio](https://nuvio.tv/docs/addon-protocol),
[Stremio](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md))
and to the fields each client actually parses. A strict client must never have to
skip something it cannot type:

- **Manifest** — only fields both sides know: `id`, `version`, `name`,
  `description`, `logo`, `background`, `types`, `idPrefixes`, `resources`,
  `catalogs: []`, `behaviorHints.configurable`. Stremio requires `catalogs` even
  for a stream-only addon; Nuvio requires `types`, `resources` and `catalogs`.
  `resources` stays a plain string (`["stream"]`) so both clients apply the
  manifest `types` and `idPrefixes` to it.
- **Stream body** — `{ "streams": [...] }` and nothing else. `cacheMaxAge` is
  not a wire field: Stremio's SDK turns a handler's `cacheMaxAge` into a
  `Cache-Control` header, and Nuvio ignores it in bodies and reads the header.
  So `getStreams` returns a `cacheSeconds` hint and `index.ts` writes
  `Cache-Control: public, max-age=…` (empty lists are `no-store`).
- **Stream objects** — `name`, `title`, `url`, `behaviorHints`, `subtitles`, all
  of which both clients parse (`title` is the current name; Stremio aliases it to
  `description`, Nuvio falls back to it).
- **`behaviorHints.notWebReady: true`** ships with every `proxyHeaders` — the
  Stremio protocol requires the flag when proxy headers are used, and without it
  Stremio Web plays the URL itself, drops the `Referer`, and the CDN answers 403.
  Nuvio derives the same flag from the presence of `proxyHeaders`.
- **URLs are filtered** (`isHttpUrl`) for both streams and subtitles. Stremio
  deserialises them into `Url`, so one relative or mangled provider URL would
  otherwise fail the whole reply; Nuvio drops unplayable items individually.
- **Paths are decoded** (`decodeURIComponent` per segment). Nuvio sends episode
  ids percent-encoded (`tt…%3A1%3A2`), Stremio sends them raw; both split on `:`.
- **Subtitles** stay `{ id, url, lang }`. `lang` carries Movy's display name
  (`"English - English SDH"`): Stremio shows the text when it is not an ISO
  639-2 code, Nuvio normalises language names to codes itself. Nuvio's docs also
  document an optional `label`, which this addon does not need.
- **CORS and errors** — `Access-Control-Allow-Origin: *` on every response
  (required by Nuvio), JSON `{ "streams": [] }` with a 200 for "nothing found"
  (Nuvio treats non-2xx and empty bodies as failures).

## What was reversed

Everything below was recovered from the site's Turbopack chunks; the file and
module names are the ones in the bundle.

1. **Stream API** — `STREAM_API_URL = https://api.wecollege.net`
   (chunk `2d1q9yg8mj0zb.js`).

2. **Sources call** — one request per provider, each named after a US or foreign
   city:

   ```
   GET https://api.wecollege.net/<city>/sources
       ?title=<encodeURIComponent(title)>   # the site double-encodes this
       &mediaType=movie|tv
       &year=<release year / first air year>
       &totalSeasons=<tv only>
       &seasonId=<season number>            # `Number(x) || 1`, so 1 for movies
       &episodeId=<episode number>          # `Number(x) || 1`, so 1 for movies
       &tmdbId=<tmdb id>
       &imdbId=<tt id>
       &enc=2
       &seed=<seed>
       &language=<german|french|…>          # only on the non-English providers
   ```

3. **Seed** — `GET https://api.wecollege.net/seed?mediaId=<tmdbId>` returns
   `{ seed, ttlMs }` with a 30 s TTL. It is rate limited, so it is fetched once
   per title and reused for every provider, exactly like the web player does
   (`MOVY_SEED_SPACING_MS`, `MOVY_SEED_ATTEMPTS`).

4. **Payload encryption** — the response body is base64url of an XOR-encrypted
   JSON blob with the ASCII prefix `mvm1`. The keystream comes from a small
   custom generator seeded with `(seed, tmdbId)`: a fixed table of SHA-256 round
   constants, a Murmur3-style finalizer, 32-bit rotations and an RC4-style key
   schedule. `src/crypto.ts` is a faithful port of the player's decode routine
   (bundle module `8311`), quirks included.

   Decrypted payload:

   ```json
   {
     "sources":    [{ "quality": "2160p", "url": "https://…/index-s2160p-v1-a1.m3u8" }],
     "subtitles":  [{ "url": "https://….vtt", "lang": "English" }],
     "thumbnail":  "https://…/thumbs/thumbs.vtt",
     "playlist":   "https://…/master.m3u8"
   }
   ```

   A wrong seed or a wrong `mediaId` fails the `mvm1` magic check — that is what
   `tests/crypto.test.ts` pins, against two real captured responses.

5. **CDN guard** — every stream CDN (`moon.zenoak.top`, `sun.paleoak.top`, …)
   answers **403** unless the request carries `Referer: https://www.movy.sx/`,
   so the addon forwards it through `behaviorHints.proxyHeaders.request`.

6. **API guard** — the API itself now sits behind a Cloudflare rule that rejects
   requests without the same `Referer` (`403 Attention Required`), which is why
   every backend request sends `Referer`, `Origin` and an `Accept-Language`
   header, and why a block is reported as `blocked by Cloudflare` instead of a
   bare `403`.

## Providers

Listed in the order the player lists them. The city is the endpoint slug; the
note is what the site says about the release.

| # | Provider | Audio | Notes |
| --- | --- | --- | --- |
| 1 | Miami | original | may have 4K |
| 2 | Boise | original | may have 4K |
| 3–13 | Vegas, Reno, Oakland, Seattle, Phoenix, Atlanta, Portland, Austin, Dallas, Tampa, Orlando | original | |
| 14 | Munich | German | `language=german` |
| 15 | Berlin | German | |
| 16 | Paris | French | `language=french` |
| 17 | Delhi | Hindi | `language=hindi` |
| 18 | Cancun | Spanish | `language=spanish` |

## Caches

| Cache | Key | TTL | Variable |
| --- | --- | --- | --- |
| Decoded sources | `provider:type:tmdbId:season:episode` | 15 min | `MOVY_SOURCES_TTL_MS` |
| TMDB find/details | `find:<imdb>:<type>` / `details:<tmdb>:<type>` | 12 h | `MOVY_TMDB_TTL_MS` |
| Seeds | `tmdbId` | the `ttlMs` the API returned (30 s) | – |

Concurrent identical work is de-duplicated (`inflight()`), so ten Stremio retries
for the same episode share one scrape. The caches are in-process `Map`s: restart
to clear them, and there is no cross-process sharing — run one instance per
addon URL.

## Budget, timeouts, and why the list is sometimes short

`MOVY_REQUEST_BUDGET_MS` (12 s) is a **waiting** deadline, not an abort: when it
fires the addon answers with what it has, the sweep continues, late results land
in the cache, and the next request for that episode is instant and complete.
Per-provider (`MOVY_PROVIDER_TIMEOUT_MS`, 5 s) and per-request
(`MOVY_TIMEOUT_MS`, 10 s) timeouts bound the individual hops.

That is the whole reason the addon does not simply `Promise.all` everything: a
single dead scraper would blow Stremio's own timeout and lose the good rows too.

`Bun.serve` runs with `idleTimeout: 120` for the same reason. Its 10 s default
closed the connection before a cold TMDB lookup plus the budget could answer, and
the client saw an empty reply instead of `{"streams":[…]}` — a failure in both
Stremio and Nuvio. The socket now outlives the budget; answering is still the
budget's call.

## Logging

`src/logger.ts` writes levelled, timestamped lines; `createLogger('movy:http')`
plus a per-request child (`#0001`) and a per-provider grandchild
(`#0001:miami`) tag every hop, so one request greps as one story.
`groupMessages()` folds recurring failure reasons into the closing summary line
(`failures={"timed out after 5000ms":5}`).

Error codes carried in provider failures:

| Code | Meaning |
| --- | --- |
| `seed_blocked` | Cloudflare rejected the API call (missing/stale `Referer`) |
| `rate_limited` | `/seed` or the provider throttled the request |
| `not_found` | the provider does not have that title |
| `timeout` / `cancelled` | per-hop deadline or client hang-up |

## Known limitations

- Only streams: no catalogs, no metadata, no subtitles addon — the manifest
  advertises `resources: ["stream"]`.
- One shared upstream: if movy.sx changes its API, the crypto or the CDN guard,
  the addon returns nothing until it is updated.
- Provider list is static (compiled in `src/movy.ts`); a new city on the site
  needs a code change.
- Subtitles are passed through unverified.
- 403s from the CDN reach the player as playback failures if the player ignores
  `proxyHeaders` (external players do).
- Season `0` (specials) is mapped to season 1, matching Movy's own player.
