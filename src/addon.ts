/**
 * Stremio addon definition: manifest, request parsing and stream building.
 */

import {
  PROVIDERS,
  PROVIDER_INDEX,
  resolveProviders,
  findByImdb,
  getDetails,
  fetchAllSources,
  type MediaTarget,
  type MediaType,
  type ProviderError,
  type ProviderSources,
  type RawSubtitle,
} from "./movy.ts";
import { groupMessages, log as rootLog, timer, type Logger } from "./logger.ts";

export const VERSION = "1.2.0";
export const ADDON_ID = "org.movy.streams";

export const LOGO =
  Bun.env.MOVY_LOGO_URL ||
  "https://wsrv.nl/?url=https%3A%2F%2Fwww.movy.sx%2Fapple-touch-icon.png&output=webp&q=80";

/** Referer required by every movy CDN (verified: no Referer -> HTTP 403). */
export const CDN_REFERER = Bun.env.MOVY_REFERER || "https://www.movy.sx/";

/** How long a stream request may take before we answer with what we already have. */
export const REQUEST_BUDGET_MS = Number(Bun.env.MOVY_REQUEST_BUDGET_MS || 12000);

/* ------------------------------------------------------------------ *
 * types
 * ------------------------------------------------------------------ */

export interface AddonConfig {
  providers?: string[];
}

export interface StremioSubtitle {
  id: string;
  url: string;
  lang: string;
}

export interface StremioStream {
  name?: string;
  title?: string;
  url?: string;
  externalUrl?: string;
  behaviorHints?: {
    notWebReady?: boolean;
    proxyHeaders?: { request?: Record<string, string> };
  };
  subtitles?: StremioSubtitle[];
}

export interface StreamResponse {
  streams: StremioStream[];
  /**
   * Seconds the HTTP layer may cache this reply (0 = don't).
   *
   * Both clients read caching from the `Cache-Control` header: Stremio turns a
   * handler's `cacheMaxAge` into that header itself, and Nuvio ignores
   * `cacheMaxAge` in response bodies entirely. So the hint stays here, out of
   * the JSON, and `index.ts` is the one that writes the header.
   */
  cacheSeconds?: number;
}

export interface StremioManifest {
  id: string;
  version: string;
  name: string;
  description: string;
  logo: string;
  background: string;
  types: string[];
  resources: string[];
  idPrefixes: string[];
  catalogs: unknown[];
  behaviorHints: { configurable: boolean; configurationRequired: boolean };
}

export interface ParsedIdImdb {
  source: "imdb";
  imdbId: string;
  tmdbId?: number;
  season?: number;
  episode?: number;
}

export interface ParsedIdTmdb {
  source: "tmdb";
  imdbId: string;
  tmdbId: number;
  season?: number;
  episode?: number;
}

export type ParsedId = ParsedIdImdb | ParsedIdTmdb;

/* ------------------------------------------------------------------ *
 * manifest
 * ------------------------------------------------------------------ */

export function buildManifest(config?: AddonConfig | null): StremioManifest {
  const providers = resolveProviders(config?.providers);
  return {
    id: ADDON_ID,
    version: VERSION,
    name: "Movy",
    description:
      `Streams scraped from movy.sx (${providers.length} provider${providers.length === 1 ? "" : "s"}). ` +
      "Movies and series, original/English audio plus German, French, Hindi and Spanish sources.",
    logo: LOGO,
    background:
      "https://wsrv.nl/?url=https%3A%2F%2Fwww.movy.sx%2Fapple-touch-icon.png&output=webp&q=80&w=1280",
    types: ["movie", "series"],
    resources: ["stream"],
    idPrefixes: ["tt", "tmdb"],
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
    },
  };
}

export const manifest: StremioManifest = buildManifest(null);

/* ------------------------------------------------------------------ *
 * id parsing
 * ------------------------------------------------------------------ */

/**
 * Movie:  tt38672588            |  tmdb:1561726
 * Series: tt0121955:29:3        |  tmdb:2190:29:3
 */
export function parseId(type: string, id: string): ParsedId | null {
  const parts = String(id ?? "")
    .trim()
    .split(":");

  if (parts[0] === "tmdb") {
    const tmdbId = Number(parts[1]);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;
    if (type === "series") {
      return {
        source: "tmdb",
        imdbId: "",
        tmdbId,
        season: Number(parts[2]),
        episode: Number(parts[3]),
      };
    }
    return { source: "tmdb", imdbId: "", tmdbId };
  }

  if (!/^tt\d{5,}$/.test(parts[0] ?? "")) return null;
  const imdbId = parts[0]!;
  if (type === "series") {
    return {
      source: "imdb",
      imdbId,
      season: Number(parts[1]),
      episode: Number(parts[2]),
    };
  }
  return { source: "imdb", imdbId };
}

/* ------------------------------------------------------------------ *
 * stream building
 * ------------------------------------------------------------------ */

/**
 * Clients parse stream and subtitle URLs strictly (Stremio deserialises them
 * into `Url`, Nuvio drops what it cannot play). One malformed URL from a
 * provider must not cost the rest of the list, so anything that is not an
 * absolute http(s) URL is filtered out before it reaches a client.
 */
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function qualityRank(label: string): number {
  const match = /(\d{3,4})p/i.exec(label);
  return match ? Number(match[1]) : 0;
}

export function subtitleEntries(
  subtitles: readonly (RawSubtitle | null | undefined)[] | undefined,
): StremioSubtitle[] {
  const seen = new Set<string>();
  const out: StremioSubtitle[] = [];

  for (const sub of subtitles ?? []) {
    if (!sub) continue;
    const url = String(sub.url ?? "").trim();
    if (!url || !isHttpUrl(url) || seen.has(url)) continue;
    seen.add(url);

    // The player stores a display name in `language` ("English - English SDH")
    // and an ISO code in `lang`; Stremio displays `lang`, so prefer the name.
    const lang = String(sub.language || sub.lang || "Unknown").trim() || "Unknown";
    out.push({ id: url, url, lang });
  }

  return out;
}

function makeStream(
  provider: ProviderSources["provider"],
  options: {
    quality: string;
    url: string;
    subtitles: StremioSubtitle[];
    adaptive?: boolean;
  },
): StremioStream {
  const { quality, url, subtitles, adaptive } = options;
  return {
    name: `📕 Movy · ${provider.name}`,
    title: `${quality}${adaptive ? " · adaptive" : ""}`,
    url,
    behaviorHints: {
      // The Stremio protocol requires notWebReady: true whenever proxyHeaders
      // are used; without it Stremio Web plays the URL directly and ignores the
      // Referer, which the movy CDNs answer with 403. Nuvio derives the same
      // flag from the presence of proxyHeaders.
      notWebReady: true,
      proxyHeaders: {
        request: {
          Referer: CDN_REFERER,
        },
      },
    },
    subtitles,
  };
}

/** Turns one provider reply into Stremio streams, best quality first. */
export function playlistStreams(
  result: ProviderSources,
  subtitles: StremioSubtitle[],
): StremioStream[] {
  const { provider } = result;
  const streams: StremioStream[] = [];

  const entries = (result.sources ?? [])
    .map((source) => ({
      quality: String(source.quality ?? "Stream").trim() || "Stream",
      url: String(source.url).trim(),
    }))
    .filter((entry) => isHttpUrl(entry.url))
    .sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));

  for (const entry of entries) {
    streams.push(makeStream(provider, { ...entry, subtitles }));
  }

  if (
    result.playlist &&
    isHttpUrl(result.playlist) &&
    !entries.some((entry) => entry.url === result.playlist)
  ) {
    streams.push(
      makeStream(provider, {
        quality: entries[0]?.quality ?? "Auto",
        url: result.playlist,
        subtitles,
        adaptive: true,
      }),
    );
  }

  return streams;
}

/* ------------------------------------------------------------------ *
 * request handling
 * ------------------------------------------------------------------ */

/**
 * Handles a Stremio stream request.
 *
 * Providers are queried in parallel but the whole thing is bounded by
 * MOVY_REQUEST_BUDGET_MS: whatever answered in time is returned, so a slow or
 * rate limited provider can never make Stremio time out entirely. The providers
 * that missed the window keep running in the background and warm the cache.
 */
export async function getStreams(
  type: string,
  id: string,
  config: AddonConfig = {},
  logger: Logger = rootLog,
  signal?: AbortSignal,
): Promise<StreamResponse> {
  try {
    return await resolveStreams(type, id, config, logger, signal);
  } catch (error) {
    logger.error("stream request failed", {
      type,
      id,
      reason: error instanceof Error ? error.message : String(error),
    });
    return { streams: [] };
  }
}

async function resolveStreams(
  type: string,
  id: string,
  config: AddonConfig,
  logger: Logger,
  signal?: AbortSignal,
): Promise<StreamResponse> {
  if (type !== "movie" && type !== "series") {
    logger.debug("ignoring unsupported type", { type });
    return { streams: [] };
  }

  const parsed = parseId(type, id);
  if (!parsed) {
    logger.debug("ignoring unparsable id", { type, id });
    return { streams: [] };
  }

  const total = timer();
  const mediaType: MediaType = type === "movie" ? "movie" : "tv";

  let tmdbId = parsed.tmdbId;
  let imdbId = parsed.imdbId;

  if (!tmdbId) {
    const found = await findByImdb(imdbId, mediaType, logger);
    if (!found) {
      logger.warn("no tmdb match, returning no streams", { imdbId, ms: total() });
      return { streams: [] };
    }
    tmdbId = found.id;
  }

  const details = await getDetails(tmdbId, mediaType, logger);
  if (!details) {
    logger.warn("no tmdb details, returning no streams", { tmdbId, ms: total() });
    return { streams: [] };
  }
  if (!imdbId) imdbId = details.imdbId;

  const seasonId = type === "series" ? Number(parsed.season) || 1 : 1;
  const episodeId = type === "series" ? Number(parsed.episode) || 1 : 1;

  const providers = resolveProviders(config.providers);
  const target: MediaTarget = {
    tmdbId,
    imdbId,
    title: details.title,
    year: details.year,
    mediaType,
    seasonId,
    episodeId,
    totalSeasons: details.numberOfSeasons,
  };

  logger.info("resolving", {
    title: details.title,
    tmdbId,
    imdbId,
    mediaType,
    season: type === "series" ? seasonId : undefined,
    episode: type === "series" ? episodeId : undefined,
    providers: providers.length,
    tmdbMs: total(),
  });

  // Follow the client: if Stremio hangs up we stop scraping. The budget itself
  // does not abort anything, it only stops waiting.
  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) return { streams: [] };
    signal.addEventListener("abort", () => controller.abort(signal.reason), {
      once: true,
    });
  }

  const collected: ProviderSources[] = [];
  const errors: ProviderError[] = [];
  let timedOut = false;

  const work = fetchAllSources(providers, target, {
    logger,
    signal: controller.signal,
    onResult: (result) => collected.push(result),
    onError: (error) => errors.push(error),
  });
  // Always settle, so a late failure of the background work cannot surface as an
  // unhandled rejection once we have already answered.
  void work.catch((error: unknown) =>
    logger.debug("background provider sweep ended early", {
      reason: error instanceof Error ? error.message : String(error),
    }),
  );

  const budgetMs = REQUEST_BUDGET_MS;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    work.then(() => "done" as const),
    new Promise<"budget">((resolve) => {
      budgetTimer = setTimeout(() => resolve("budget"), budgetMs);
    }),
  ]);
  if (budgetTimer) clearTimeout(budgetTimer);

  if (outcome === "budget") {
    timedOut = true;
    logger.warn("request budget reached, answering with partial results", {
      budgetMs,
      providersAnswered: collected.length,
      of: providers.length,
    });
  }

  collected.sort(
    (a, b) =>
      (PROVIDER_INDEX.get(a.provider) ?? 0) - (PROVIDER_INDEX.get(b.provider) ?? 0),
  );

  const streams: StremioStream[] = [];
  const seenUrls = new Set<string>();
  let subtitleCount = 0;

  for (const result of collected) {
    const subs = subtitleEntries(result.subtitles);
    subtitleCount += subs.length;
    for (const stream of playlistStreams(result, subs)) {
      if (!stream.url || seenUrls.has(stream.url)) continue;
      seenUrls.add(stream.url);
      streams.push(stream);
    }
  }

  if (Bun.env.MOVY_DEBUG_STREAMS === "1") {
    const page =
      mediaType === "movie"
        ? `https://www.movy.sx/movie/${tmdbId}`
        : `https://www.movy.sx/tv/${tmdbId}/${seasonId}/${episodeId}`;
    for (const error of errors) {
      streams.push({
        name: `⚠️ Movy ${error.provider}`,
        title: error.error.slice(0, 300),
        externalUrl: page,
      });
    }
  }

  const elapsed = total();
  const summary = {
    streams: streams.length,
    providersOk: `${collected.length}/${providers.length}`,
    subtitles: subtitleCount,
    ms: elapsed,
    budgetMs,
    timedOut: timedOut || undefined,
  };
  const failures = groupMessages(errors.filter((e) => !e.code).map((e) => e.error));

  if (streams.length === 0) {
    if (collected.length === 0) {
      logger.error("no provider answered", { ...summary, failures });
    } else {
      logger.warn("no streams found", { ...summary, failures });
    }
  } else if (timedOut) {
    logger.warn("streams ready (partial, budget reached)", { ...summary, failures });
  } else {
    logger.info("streams ready", { ...summary, failures });
  }

  // Empty lists are not worth caching: a provider that missed the budget keeps
  // scraping in the background and the retry should see the new rows.
  return { streams, cacheSeconds: streams.length > 0 ? 300 : 0 };
}

export { PROVIDERS };
