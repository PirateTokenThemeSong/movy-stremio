# Getting started

One process, no build step, no account. You run the addon, Stremio asks it for
streams.

## 1. Run it

### Docker

```bash
docker run -d --name movy-stremio -p 7000:7000 \
  --restart unless-stopped \
  ghcr.io/piratetokenthemesong/movy-stremio:latest
```

Or with Compose:

```yaml
services:
  movy-stremio:
    image: ghcr.io/piratetokenthemesong/movy-stremio:latest
    container_name: movy-stremio
    ports: ["7000:7000"]
    restart: unless-stopped
    environment:
      MOVY_LOG: info
```

Images are published for `linux/amd64` and `linux/arm64`, tagged `latest`,
`<version>` and `<major>.<minor>` (e.g. `1.2.0`, `1.2`).

### Bun

Requires [Bun](https://bun.sh) **1.1+**. The `.ts` files run directly.

```bash
git clone https://github.com/PirateTokenThemeSong/movy-stremio.git
cd movy-stremio
bun install
bun start            # http://localhost:7000
```

## 2. Install it in Stremio

Open **<http://localhost:7000/configure>**, untick the providers you never use,
then press **Install in Stremio**. The page builds a manifest URL and hands it to
the `stremio://` protocol handler.

The same manifest URL works in [Nuvio](https://nuvio.tv): **Settings → Content &
Discovery → Addons → Add from URL** (or **Account → Addons** on nuvio.tv). Both
clients speak the same addon protocol, and the addon answers with the fields they
both parse.

Manual install: in Stremio go to **Addons → Install from URL** and paste one of

- `http://localhost:7000/manifest.json` — all providers, nothing to configure;
- `http://localhost:7000/<base64url config>/manifest.json` — what the config
  page generates for a subset of providers.

Then open any movie or episode: the sources show up under **Streams**, labelled
with the provider (`📕 Movy · Miami`) and the quality.

## 3. Reach it from other devices

`localhost` only works where the addon runs. For the Stremio **web** player, a
phone or a TV on the network, the addon needs an address they can reach:

- **Same LAN** — use the host's address, e.g. `http://192.168.1.50:7000`. On a
  desktop install, `localhost` is usually enough.
- **Elsewhere** — put it behind a tunnel or a reverse proxy and install the
  addon from the public URL:

  ```bash
  cloudflared tunnel --url http://localhost:7000
  ```

  The config page builds its links from `X-Forwarded-Host` /
  `X-Forwarded-Proto`, so behind a proxy the generated manifest URL is already
  the public one.

## 4. Check it works

```bash
curl -s http://localhost:7000/manifest.json | head -c 200
curl -s http://localhost:7000/stream/movie/tt38672588.json | head -c 300
```

The second one returns a `streams` array (empty only if every provider is
having a bad day — see [troubleshooting](troubleshooting.md)).

## Updating

```bash
docker pull ghcr.io/piratetokenthemesong/movy-stremio:latest
docker stop movy-stremio && docker rm movy-stremio
# then re-run the docker run command above
```

A new version only needs a Stremio restart (or an addon reinstall) so the
manifest version is re-read; installed streams keep working in the meantime.

## Next

- [Configuration](configuration.md) — environment variables, logging
- [Troubleshooting](troubleshooting.md) — no streams, 403s, rate limits
