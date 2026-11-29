# Troubleshooting

Start with the logs — `MOVY_LOG=info` already says which providers answered and
why the others failed:

```bash
docker logs -f movy-stremio          # Docker
MOVY_LOG=debug bun start             # from source
```

## No streams at all

The addon answers `{"streams":[]}` when every provider failed. Look at the
summary line of that request:

```
streams ready streams=0 providersOk=0/18 failures={"blocked by Cloudflare (HTTP 403)…":18}
```

- **`blocked by Cloudflare (HTTP 403)`** — the API wants a movy.sx `Referer` and
  yours is missing or stale. Leave `MOVY_REFERER` at its default, or update it if
  the site changed domain.
- **`rate_limited`** — `/seed` is throttled. Wait a minute; raising
  `MOVY_SEED_SPACING_MS` (default 1200) and lowering `MOVY_CONCURRENCY` helps on
  a busy instance.
- **`title not found on …`** — the provider does not have that title (common for
  new or obscure releases). Nothing to fix; the others still answer.
- **`timed out after 5000ms`** — see [only a few providers answer](#only-a-few-providers-answer).

## The stream list is there but nothing plays

Stremio needs the CDN `Referer` to fetch the playlist. The addon sets
`behaviorHints.proxyHeaders.request.Referer` on every stream, plus
`behaviorHints.notWebReady: true` — the protocol requires that flag whenever
proxy headers are used, and it is what makes Stremio route playback through its
streaming server. Players that ignore proxy headers (some external players, some
Android TV builds) will still get 403 from the CDN.

- Use Stremio's own player (desktop, mobile, web) or Nuvio where possible.
- In the log, `proxyHeaders` next to `notWebReady: true` means the client is
  expected to proxy the request; if playback still fails, the CDN is refusing the
  proxy too — retry later or pick another provider.

## Only a few providers answer

Providers are scrapers: some are slow, some rate-limit, some are down for days.
The addon never waits longer than `MOVY_REQUEST_BUDGET_MS` (12 s) and returns
whatever replied in time.

- Pick fewer providers in the [config page](getting-started.md#2-install-it-in-stremio)
  if you only ever use a couple — a request is faster and hits the slow ones less.
- Raise `MOVY_PROVIDER_TIMEOUT_MS` (default `5000`) on a slow connection; lower
  `MOVY_REQUEST_BUDGET_MS` if you would rather get a short list quickly.
- A provider that misses the budget keeps working in the background and warms the
  15-minute cache, so the same episode is usually complete on the next request.

## The same old result comes back

Decoded sources are cached for `MOVY_SOURCES_TTL_MS` (15 min) and id lookups for
`MOVY_TMDB_TTL_MS` (12 h). Restart the addon to clear both.

## Wrong title, or nothing matches the id

Ids are IMDb-based in Stremio and TMDB-based on Movy, so the addon resolves
`tt…` → TMDB through the site's own mirror.

- Try the TMDB id directly: `tmdb:1561726` (movie) or `tmdb:2190:29:3`
  (series, season, episode).
- Season `0` (specials) is mapped to season 1, matching Movy's player.
- If a title exists on Movy but not in the TMDB mirror, the id cannot be
  resolved — install the addon on the exact episode instead of a whole series.

## Subtitles are missing or wrong

Subtitles come from the provider that returned the stream; the addon passes them
through without checking them. A provider that returns no tracks means no
subtitles for that stream — switch to another row.

## Stremio on another device says the addon is unreachable

`localhost` inside a manifest URL means "the device itself". Install the addon
from an address the other device can reach:

- LAN: `http://<host-ip>:7000/manifest.json`;
- remote: a tunnel or reverse proxy (see
  [getting started](getting-started.md#3-reach-it-from-other-devices)).

Behind a proxy the config page builds links from `X-Forwarded-Host` and
`X-Forwarded-Proto`; if the proxy does not forward them, set `HOST`/`PORT`
correctly or install with the public manifest URL by hand.

## Docker: the port answers locally but not on the network

- Publish the port on all interfaces: `-p 7000:7000`, not `-p 127.0.0.1:7000:7000`.
- Keep `HOST=0.0.0.0` inside the container; `HOST=127.0.0.1` makes the server
  invisible to the Docker port mapping.
- `MOVY_LOG=info docker logs -f movy-stremio` should print `movy-stremio started`
  and the two endpoint lines at boot — if it does not, the container is not
  running the command you think.

## The Install button does nothing

The button opens a `stremio://` URL; the browser needs the Stremio app registered
for that scheme. Use **Copy manifest URL** and paste it into **Addons → Install
from URL** instead.

## Diagnose without Stremio

The bundled probe talks to the same code paths the addon uses:

```bash
bun run probe movie  tt38672588
bun run probe series tt0121955 29 3
bun run probe movie  tmdb:1561726 --provider miami --streams
bun run probe --list-providers
```

It prints the resolution, each provider's result and the decoded sources — see
[build and test](internal/build.md#probe-tool).
