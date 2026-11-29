/**
 * movy.sx -> Stremio addon (Bun + TypeScript)
 *
 * Routes
 *   GET /                                    redirect to /configure
 *   GET /configure                           configuration UI
 *   GET /manifest.json                       default manifest
 *   GET /stream/:type/:id.json               default streams
 *   GET /:config/manifest.json               manifest with an encoded config
 *   GET /:config/stream/:type/:id.json       streams with an encoded config
 *
 * Logging: MOVY_LOG=debug|info|warn|error (default info)
 */

import { buildManifest, getStreams, REQUEST_BUDGET_MS, VERSION, type AddonConfig, type StreamResponse } from './src/addon.ts';
import { createLogger, isLevelEnabled, timer, type Logger } from './src/logger.ts';
import { PROVIDERS, STREAM_API, TMDB_API } from './src/movy.ts';

const PORT = Number(Bun.env.PORT || 7000);
const HOST = Bun.env.HOST || '0.0.0.0';

const baseLog = createLogger('movy:http');
let requestCounter = 0;

/* ------------------------------------------------------------------ *
 * responses
 * ------------------------------------------------------------------ */

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
};

function json(status: number, body: unknown, cacheSeconds = 0): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...JSON_HEADERS,
      'Cache-Control': cacheSeconds ? `public, max-age=${cacheSeconds}` : 'no-store',
    },
  });
}

function html(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * Stream replies: `{ streams }` and nothing else. The cache hint rides on the
 * `Cache-Control` header (Stremio derives it from `cacheMaxAge`, Nuvio only
 * reads the header), so it never appears in the JSON body.
 */
function streamResponse(out: StreamResponse): Response {
  return json(200, { streams: out.streams }, out.cacheSeconds ?? 0);
}

/* ------------------------------------------------------------------ *
 * config helpers
 * ------------------------------------------------------------------ */

function decodeConfig(segment: string): AddonConfig {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (parsed && typeof parsed === 'object') return parsed as AddonConfig;
  } catch {
    /* ignore malformed config */
  }
  return {};
}

/* ------------------------------------------------------------------ *
 * configuration page
 * ------------------------------------------------------------------ */

function configurePage(baseUrl: string): string {
  const rows = PROVIDERS.map(
    (provider, index) => `
      <label class="row">
        <input type="checkbox" name="provider" value="${provider.name}" checked />
        <span class="flag">${provider.flag.toUpperCase()}</span>
        <span class="meta"><strong>${provider.name}</strong><em>${provider.note}</em></span>
        <span class="idx">${index + 1}</span>
      </label>`,
  ).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Movy for Stremio - configure</title>
<style>
  :root { color-scheme: dark; --bg:#0b0d12; --card:#141822; --line:#232838; --fg:#e8ecf5; --mut:#93a0bb; --acc:#7c5cff; }
  * { box-sizing: border-box; }
  body { margin:0; background:radial-gradient(1200px 600px at 50% -10%, #1b1f31, var(--bg)); color:var(--fg);
         font:15px/1.5 system-ui, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 820px; margin: 0 auto; padding: 40px 20px 80px; }
  h1 { font-size: 30px; margin: 0 0 6px; }
  p.sub { color: var(--mut); margin: 0 0 28px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 18px; margin-bottom: 18px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 8px; }
  .row { display: flex; align-items: center; gap: 10px; padding: 9px 11px; border: 1px solid var(--line);
         border-radius: 11px; cursor: pointer; background: #10131c; }
  .row:hover { border-color: var(--acc); }
  .row input { accent-color: var(--acc); width: 16px; height: 16px; }
  .flag { font-size: 11px; font-weight: 700; letter-spacing: .06em; color: var(--mut); }
  .meta { display: flex; flex-direction: column; line-height: 1.25; }
  .meta em { font-style: normal; font-size: 11.5px; color: var(--mut); }
  .idx { margin-left: auto; font-size: 11px; color: #4c5773; }
  .tools { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
  button { background:#1b2130; color:var(--fg); border:1px solid var(--line); border-radius: 9px; padding: 7px 12px; cursor:pointer; }
  button:hover { border-color: var(--acc); }
  .url { display:flex; gap:8px; align-items:center; background:#0c0f16; border:1px solid var(--line);
         border-radius: 10px; padding: 8px 10px; word-break: break-all; font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; }
  .actions { display:flex; gap:10px; flex-wrap:wrap; margin-top: 14px; }
  a.btn { display:inline-block; background:var(--acc); color:#fff; text-decoration:none; padding:10px 16px; border-radius:10px; font-weight:600; }
  a.btn.ghost { background:#1b2130; border:1px solid var(--line); color:var(--fg); }
  small.hint { color: var(--mut); display:block; margin-top:10px; }
</style>
</head>
<body>
<main>
  <h1>Movy for Stremio</h1>
  <p class="sub">Pick which movy.sx providers the addon should query. More providers means more chances of a working source, but slower responses.</p>

  <div class="card">
    <div class="tools">
      <button type="button" id="all">Select all</button>
      <button type="button" id="none">Select none</button>
      <button type="button" id="us">Original audio only</button>
    </div>
    <div class="grid">${rows}</div>
  </div>

  <div class="card">
    <div class="url" id="url"></div>
    <div class="actions">
      <a class="btn" id="install" href="#">Install in Stremio</a>
      <a class="btn ghost" id="copy" href="#">Copy manifest URL</a>
      <a class="btn ghost" href="/manifest.json" target="_blank" rel="noreferrer">Raw manifest</a>
    </div>
    <small class="hint">In Stremio: Addons &rarr; Install from URL &rarr; paste the manifest URL. All providers selected uses the plain
    <code>/manifest.json</code> address, which needs no configuration.</small>
  </div>
</main>
<script>
  const apiBase = ${JSON.stringify(baseUrl)};
  const allBoxes = () => [...document.querySelectorAll('input[name=provider]')];
  const US = new Set(['Miami','Boise','Vegas','Reno','Oakland','Seattle','Phoenix','Atlanta','Portland','Austin','Dallas','Tampa','Orlando']);
  function selected() { return allBoxes().filter(b => b.checked).map(b => b.value); }
  function update() {
    const names = selected();
    const install = document.getElementById('install');
    const copy = document.getElementById('copy');
    if (!names.length) {
      document.getElementById('url').textContent = 'Select at least one provider.';
      install.href = '#'; install.style.opacity = .45; install.style.pointerEvents = 'none';
      copy.style.opacity = .45; copy.style.pointerEvents = 'none';
      return;
    }
    install.style.opacity = 1; install.style.pointerEvents = 'auto';
    copy.style.opacity = 1; copy.style.pointerEvents = 'auto';
    let manifest;
    if (names.length === allBoxes().length) {
      manifest = apiBase + '/manifest.json';
    } else {
      const json = JSON.stringify({ providers: names });
      const b64 = btoa(unescape(encodeURIComponent(json))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
      manifest = apiBase + '/' + b64 + '/manifest.json';
    }
    document.getElementById('url').textContent = manifest;
    install.href = manifest.replace(/^https?:/, 'stremio:');
  }
  document.getElementById('all').onclick = () => { allBoxes().forEach(b => b.checked = true); update(); };
  document.getElementById('none').onclick = () => { allBoxes().forEach(b => b.checked = false); update(); };
  document.getElementById('us').onclick = () => { allBoxes().forEach(b => b.checked = US.has(b.value)); update(); };
  document.getElementById('copy').onclick = (e) => { e.preventDefault();
    navigator.clipboard.writeText(document.getElementById('url').textContent); };
  allBoxes().forEach(b => b.addEventListener('change', update));
  update();
</script>
</body>
</html>`;
}

/* ------------------------------------------------------------------ *
 * router
 * ------------------------------------------------------------------ */

async function route(req: Request, baseUrl: string, logger: Logger): Promise<Response> {
  const seg = new URL(req.url).pathname.split('/').filter(Boolean).map(decodeURIComponent);

  if (seg.length === 0) return Response.redirect(`${baseUrl}/configure`, 302);
  if (seg.length === 1 && seg[0] === 'configure') return html(200, configurePage(baseUrl));
  if (seg.length === 1 && seg[0] === 'manifest.json') return json(200, buildManifest(null), 3600);

  // /stream/:type/:id.json
  if (seg.length === 3 && seg[0] === 'stream' && seg[2]!.endsWith('.json')) {
    const out = await getStreams(seg[1]!, seg[2]!.slice(0, -'.json'.length), {}, logger, req.signal);
    return streamResponse(out);
  }

  // /:config/manifest.json
  if (seg.length === 2 && seg[1] === 'manifest.json') {
    const config = decodeConfig(seg[0]!);
    logger.debug('manifest with config', { providers: config.providers?.length ?? PROVIDERS.length });
    return json(200, buildManifest(config), 3600);
  }

  // /:config/stream/:type/:id.json
  if (seg.length === 4 && seg[1] === 'stream' && seg[3]!.endsWith('.json')) {
    const config = decodeConfig(seg[0]!);
    const out = await getStreams(seg[2]!, seg[3]!.slice(0, -'.json'.length), config, logger, req.signal);
    return streamResponse(out);
  }

  if (seg.length === 2 && seg[1] === 'configure') return html(200, configurePage(baseUrl));

  return json(404, { error: 'not found' });
}

/* ------------------------------------------------------------------ *
 * server
 * ------------------------------------------------------------------ */

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  // Bun closes a request after 10s by default and the client sees an empty
  // reply, which both Stremio and Nuvio count as the addon failing. A request
  // can legitimately run for a cold TMDB lookup plus MOVY_REQUEST_BUDGET_MS, so
  // the socket lives longer than that and the addon's own budget decides when to
  // answer. The budget stops waiting, it never aborts, so late providers still
  // warm the cache.
  idleTimeout: 120,

  async fetch(req: Request): Promise<Response> {
    const started = timer();
    const requestId = String(++requestCounter).padStart(4, '0');
    const logger = baseLog.child(`#${requestId}`);
    const path = new URL(req.url).pathname;

    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
        },
      });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      logger.warn('method not allowed', { method: req.method, path });
      return json(405, { error: 'method not allowed' });
    }

    const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || `localhost:${PORT}`;
    const proto = req.headers.get('x-forwarded-proto') || 'http';

    logger.debug('request', { method: req.method, path });

    try {
      const response = await route(req, `${proto}://${host}`, logger);
      const ms = started();

      if (response.status >= 500) logger.error('response', { status: response.status, path, ms });
      else if (response.status >= 400) logger.warn('response', { status: response.status, path, ms });
      else logger.debug('response', { status: response.status, path, ms });

      return response;
    } catch (error) {
      logger.error('request failed', {
        path,
        ms: started(),
        reason: error instanceof Error ? error.message : String(error),
        stack: isLevelEnabled('debug') && error instanceof Error ? error.stack : undefined,
      });
      return json(500, { error: error instanceof Error ? error.message : 'internal error' });
    }
  },

  error(error: Error): Response {
    baseLog.error('unhandled server error', { reason: error.message, stack: error.stack });
    return json(500, { error: 'internal error' });
  },
});

baseLog.info('movy-stremio started', {
  version: VERSION,
  bun: Bun.version,
  url: `http://localhost:${server.port}`,
  host: HOST,
  logLevel: (Bun.env.MOVY_LOG ?? Bun.env.LOG_LEVEL ?? 'info').toString(),
  providers: PROVIDERS.length,
  streamApi: STREAM_API,
  tmdbApi: TMDB_API,
  budgetMs: REQUEST_BUDGET_MS,
});
baseLog.info('endpoints', {
  configure: `http://localhost:${server.port}/configure`,
  manifest: `http://localhost:${server.port}/manifest.json`,
});
