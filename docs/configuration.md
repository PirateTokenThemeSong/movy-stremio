# Configuration

Everything is environment variables. Set them in `docker run -e …`, in a compose
`environment:` block, or in the shell before `bun start`.

## Server

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `7000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address — set `127.0.0.1` behind a reverse proxy |
| `MOVY_LOG` | `info` | Log level: `debug`, `info`, `warn`, `error` (`LOG_LEVEL` is read as a fallback) |
| `MOVY_LOGO_URL` | movy.sx icon via wsrv.nl | Logo and background the addon reports in its manifest |

## Backend

Override these only if the site moves.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MOVY_STREAM_API` | `https://api.wecollege.net` | Stream backend the site's player calls |
| `MOVY_TMDB_API` | `https://db.wecollege.net/3` | TMDB mirror used for `tt…` → TMDB id lookups |
| `MOVY_REFERER` | `https://www.movy.sx/` | `Referer` sent to the API and forwarded to the stream CDNs |
| `MOVY_ORIGIN` | `https://www.movy.sx` | `Origin` sent to the API |
| `MOVY_USER_AGENT` | current Chrome on Windows | User agent for every backend request |

The API sits behind a Cloudflare rule that rejects requests without a movy.sx
`Referer` (`403 Attention Required`). Both the API and the CDNs are reached with
it; the CDNs also get it through Stremio's `proxyHeaders`, otherwise playback
returns 403.

## Timing

Providers are scrapers and some of them are routinely slow, so every request has
a deadline and answers with whatever has replied by then.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MOVY_REQUEST_BUDGET_MS` | `12000` | Total time a stream request may take before answering with what it has |
| `MOVY_PROVIDER_TIMEOUT_MS` | `5000` | Per-provider timeout for `/sources` |
| `MOVY_TIMEOUT_MS` | `10000` | Timeout for the seed call and TMDB lookups |

## Caching and rate limits

`/seed` is rate limited server-side, so the addon fetches one seed per title and
reuses it for every provider.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MOVY_CONCURRENCY` | `14` | Providers queried in parallel |
| `MOVY_SOURCES_TTL_MS` | `900000` (15 min) | How long decoded provider results are reused |
| `MOVY_TMDB_TTL_MS` | `43200000` (12 h) | How long id/detail lookups are reused |
| `MOVY_SEED_SPACING_MS` | `1200` | Minimum gap between two `/seed` calls |
| `MOVY_SEED_ATTEMPTS` | `3` | Seed attempts before giving up |

## Debugging

| Variable | Default | Meaning |
| --- | --- | --- |
| `MOVY_DEBUG_STREAMS` | – | `1` appends per-provider failures to the stream list as fake rows |

## Per-install configuration

The config page encodes the chosen providers into the manifest URL:

```
{"providers":["Miami","Atlanta","Paris"]}
→ base64url → eyJwcm92aWRlcnMiOlsiTWlhbWkiLCJBdGxhbnRhIiwiUGFyaXMiXX0
```

so `http://localhost:7000/eyJw…/manifest.json` is an addon that only queries
those three. Provider names are case-insensitive and can be names (`Miami`) or
slugs (`miami`); unknown names are ignored, and an empty or missing config means
all 18. The order in the response always follows the site's own order, not the
order you typed.

Choosing all providers is the same as `/manifest.json`, so the config page links
to that address directly when everything is ticked.

## Logging

Every request gets a short id and everything it touches is tagged with it, so one
stream request reads as a single story:

```bash
MOVY_LOG=debug bun start
```

```
19:32:56.216 DEBUG movy:http:#0001 request method=GET path=/stream/series/tt0121955:29:3.json
19:32:56.487 INFO  movy:http:#0001 resolving title="South Park" tmdbId=2190 imdbId=tt0121955 mediaType=tv season=29 episode=3 providers=18 tmdbMs=267
19:32:57.864 DEBUG movy:http:#0001:miami seed fetched mediaId=2190 ttlMs=30000 ms=171
19:32:57.965 INFO  movy:http:#0001:miami provider ok sources=3 subtitles=0 qualities=["1080p","720p","480p"] ms=1478
19:33:06.867 WARN  movy:http:#0001 provider failed provider=reno reason="timed out after 5000ms" ms=5109
19:33:06.869 INFO  movy:http:#0001 streams ready streams=19 providersOk=10/18 subtitles=2 ms=10649 budgetMs=12000 failures={"timed out after 5000ms":5}
```

- `info` (default) — one line per provider that answered, every failure, and the
  final summary (stream count, how many providers answered, grouped reasons).
- `debug` — adds per-hop timings, cache hits and stores, seed fetches, response
  lines.
- `warn` — failures only.
