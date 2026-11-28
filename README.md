<p align="center">
  <img src="brand/movy-stremio-rounded-512.png" width="104" alt="movy-stremio">
</p>

<h1 align="center">movy-stremio</h1>

<p align="center">movy.sx, inside Stremio.</p>

A Stremio addon for [movy.sx](https://www.movy.sx): paste a Movy link, watch it in
Stremio. It does not scrape the website — it talks to the same backend the site's
own player uses, one request per source, so you get the same qualities the site
offers instead of whatever a crawler can guess.

## What it does

- **18 sources per title** — original/English audio, plus German, French, Hindi
  and Spanish releases, listed in the same order the site uses.
- **Qualities as the site has them** — 2160p down to 480p, plus the provider's
  own `master.m3u8` when there is one.
- **Subtitles attached** — each stream carries the subtitle tracks the provider
  returned, in Stremio's own subtitle picker.
- **Works with IMDb and TMDB ids** — `tt38672588`, `tmdb:1561726` and
  `tmdb:2190:29:3` all resolve.
- **Pick your providers** — the config page builds a manifest URL with only the
  sources you want, so a request only waits for those.
- **Starts without a browser** — the CDN `Referer` is forwarded through
  Stremio's proxy headers, so playback works from the desktop and mobile apps.

| Movy URL | Stremio id |
| --- | --- |
| `https://www.movy.sx/movie/1561726` | `tt38672588` |
| `https://www.movy.sx/tv/2190/29/3` | `tt0121955:29:3` |

## Get started

Run it with Docker or with Bun, then install it in Stremio from
`http://localhost:7000/configure`.

→ [Getting started](docs/getting-started.md)

## Documentation

- [Getting started](docs/getting-started.md) — run it, install it, point Stremio at it
- [Configuration](docs/configuration.md) — environment variables, per-install
  provider selection, logging
- [Troubleshooting](docs/troubleshooting.md) — empty stream lists, 403s, slow titles
- [Internal docs](docs/internal/architecture.md) — how the player was reversed,
  request flow, caches (see also [build, test and releases](docs/internal/build.md))

## Status

**v1.2.0** — movies and series both come from the same backend, so if a title
plays on movy.sx it should play here. Movy's scrapers are slow and
occasionally rate-limited; the addon answers with whatever replied inside its
budget and keeps the slow ones warm in the background.

## License

[MIT](LICENSE). Unofficial client: it hosts nothing and only talks to the same
endpoints the website does.
