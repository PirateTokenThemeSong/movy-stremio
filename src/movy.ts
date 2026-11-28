/**
 * Client for the movy.sx backend (api.wecollege.net) and the TMDB mirror the site uses.
 */

import { decodeSources } from "./crypto.ts";
import { createLogger, groupMessages, timer, type Logger } from "./logger.ts";

export const STREAM_API = (
  Bun.env.MOVY_STREAM_API || "https://api.wecollege.net"
).replace(/\/+$/, "");
export const TMDB_API = (Bun.env.MOVY_TMDB_API || "https://db.wecollege.net/3").replace(
  /\/+$/,
  "",
);

const UA =
  Bun.env.MOVY_USER_AGENT ||
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * The API now sits behind a Cloudflare rule that rejects requests without a
 * movy.sx Referer (HTTP 403 "Attention Required"). Send the same headers the
 * web player sends so `/seed` and `/<provider>/sources` keep answering.
 */
export const MOVY_REFERER = Bun.env.MOVY_REFERER || "https://www.movy.sx/";
export const MOVY_ORIGIN = Bun.env.MOVY_ORIGIN || "https://www.movy.sx";

export type MediaType = "movie" | "tv";

export interface Provider {
  name: string;
  slug: string;
  note: string;
  flag: string;
  language?: string;
}

/** The providers the site exposes, in the exact order the player lists them in. */
export const PROVIDERS: readonly Provider[] = [
  { name: "Miami", slug: "miami", note: "Original audio. May have 4K", flag: "us" },
  { name: "Boise", slug: "boise", note: "Original audio. May have 4K", flag: "us" },
  { name: "Vegas", slug: "vegas", note: "Original audio", flag: "us" },
  { name: "Reno", slug: "reno", note: "Original audio", flag: "us" },
  { name: "Oakland", slug: "oakland", note: "Original audio", flag: "us" },
  { name: "Seattle", slug: "seattle", note: "Original audio", flag: "us" },
  { name: "Phoenix", slug: "phoenix", note: "Original audio", flag: "us" },
  { name: "Atlanta", slug: "atlanta", note: "Original audio", flag: "us" },
  { name: "Portland", slug: "portland", note: "Original audio", flag: "us" },
  { name: "Austin", slug: "austin", note: "Original audio", flag: "us" },
  { name: "Dallas", slug: "dallas", note: "Original audio", flag: "us" },
  { name: "Tampa", slug: "tampa", note: "Original audio", flag: "us" },
  { name: "Orlando", slug: "orlando", note: "Original audio", flag: "us" },
  {
    name: "Munich",
    slug: "munich",
    note: "German audio",
    flag: "de",
    language: "german",
  },
  { name: "Berlin", slug: "berlin", note: "German audio", flag: "de" },
  { name: "Paris", slug: "paris", note: "French audio", flag: "fr" },
  { name: "Delhi", slug: "delhi", note: "Hindi audio", flag: "in" },
  { name: "Cancun", slug: "cancun", note: "Spanish audio", flag: "mx" },
];

export const PROVIDER_INDEX: ReadonlyMap<Provider, number> = new Map(
  PROVIDERS.map((p, i) => [p, i]),
);

const PROVIDER_BY_NAME = new Map(PROVIDERS.map((p) => [p.name.toLowerCase(), p]));
const PROVIDER_BY_SLUG = new Map(PROVIDERS.map((p) => [p.slug, p]));

/** Maps user supplied names/slugs to providers, always in the player's own order. */
export function resolveProviders(list?: readonly string[] | null): readonly Provider[] {
  if (!list || list.length === 0) return PROVIDERS;

  const picked = new Set<Provider>();
  for (const raw of list) {
    const key = String(raw).trim().toLowerCase();
    const provider = PROVIDER_BY_SLUG.get(key) ?? PROVIDER_BY_NAME.get(key);
    if (provider) picked.add(provider);
  }
  if (picked.size === 0) return PROVIDERS;

  return PROVIDERS.filter((p) => picked.has(p));
}

/* ------------------------------------------------------------------ *
 * domain types
 * ------------------------------------------------------------------ */

export interface RawSource {
  quality?: string;
  url: string;
}

export interface RawSubtitle {
  url: string;
  lang?: string;
  language?: string;
}

/** One provider's decoded reply. */
export interface ProviderSources {
  provider: Provider;
  sources: RawSource[];
  subtitles: RawSubtitle[];
  thumbnail: string | null;
  playlist: string | null;
}

export interface ProviderError {
  provider: string;
  error: string;
  code?: string;
  ms: number;
}

export interface Details {
  tmdbId: number;
  imdbId: string;
  title: string;
  originalTitle: string;
  year: number;
  numberOfSeasons: number;
  numberOfEpisodes: number;
}

export interface MediaTarget {
  tmdbId: number;
  imdbId: string;
  title: string;
  year: number;
  mediaType: MediaType;
  seasonId: number;
  episodeId: number;
  totalSeasons: number;
}

/* ------------------------------------------------------------------ *
 * fetch helpers
 * ------------------------------------------------------------------ */

const DEFAULT_TIMEOUT = Number(Bun.env.MOVY_TIMEOUT_MS || 10000);
/** Providers are scrapers and go slow; they get a tighter deadline than TMDB. */
const PROVIDER_TIMEOUT = Number(Bun.env.MOVY_PROVIDER_TIMEOUT_MS || 5000);

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

interface RequestOptions {
  timeout?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

async function request(url: string, options: RequestOptions = {}): Promise<Response> {
  const timeoutMs = options.timeout ?? DEFAULT_TIMEOUT;
  const controller = new AbortController();
  let timedOut = false;

  const onAbort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const deadline = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("timeout"));
  }, timeoutMs);

  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": UA,
        Accept: "*/*",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: MOVY_REFERER,
        Origin: MOVY_ORIGIN,
        ...options.headers,
      },
    });
  } catch (error) {
    if (timedOut) throw new Error(`timed out after ${timeoutMs}ms`);
    if (options.signal?.aborted) throw new Error("cancelled");
    throw error;
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** Pulls the useful part out of an upstream error body and keeps it short. */
export function describeHttpFailure(
  provider: Provider,
  status: number,
  body: string,
): string {
  let detail = body.trim();
  if (detail.startsWith("{")) {
    try {
      const parsed = JSON.parse(detail) as { message?: unknown };
      if (typeof parsed.message === "string") detail = parsed.message;
    } catch {
      /* not JSON, keep the raw body */
    }
  }
  detail = detail.replace(/\s+/g, " ").slice(0, 120);
  return `${provider.name}: HTTP ${status}${detail ? ` ${detail}` : ""}`;
}

/* ------------------------------------------------------------------ *
 * caches
 * ------------------------------------------------------------------ */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const tmdbCache = new Map<string, CacheEntry<unknown>>();
const pending = new Map<string, Promise<unknown>>();

function cacheGet<T>(
  map: Map<string, CacheEntry<T>>,
  key: string,
  logger?: Logger,
): T | undefined {
  const hit = map.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    logger?.debug("cache hit", { key });
    return hit.value;
  }
  if (hit) map.delete(key);
  return undefined;
}

function cacheSet<T>(
  map: Map<string, CacheEntry<T>>,
  key: string,
  value: T,
  ttl: number,
  logger?: Logger,
): T {
  map.set(key, { value, expiresAt: Date.now() + ttl });
  if (map.size > 500) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  logger?.debug("cache store", { key, ttlMs: ttl, size: map.size });
  return value;
}

/** De-duplicates concurrent work for the same key. */
function inflight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = pending.get(key);
  if (existing) return existing as Promise<T>;

  const promise = run().finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

/* ------------------------------------------------------------------ *
 * TMDB lookups
 * ------------------------------------------------------------------ */

const TMDB_TTL = Number(Bun.env.MOVY_TMDB_TTL_MS || 12 * 3600 * 1000);

interface TmdbFindResponse {
  movie_results?: Array<{ id: number }>;
  tv_results?: Array<{ id: number }>;
}

interface TmdbDetailsResponse {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  number_of_seasons?: number;
  number_of_episodes?: number;
  external_ids?: { imdb_id?: string | null };
}

async function tmdbJson<T>(path: string, logger: Logger, language = "en"): Promise<T> {
  const url = `${TMDB_API}${path}${path.includes("?") ? "&" : "?"}language=${language}`;
  const ms = timer();
  try {
    const res = await request(url);
    if (!res.ok) throw new Error(`tmdb HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    logger.debug("tmdb fetch", { path, ms: ms() });
  }
}

export async function findByImdb(
  imdbId: string,
  mediaType: MediaType,
  logger: Logger,
): Promise<{ id: number } | null> {
  const key = `find:${imdbId}:${mediaType}`;
  const cached = cacheGet(
    tmdbCache as Map<string, CacheEntry<{ id: number } | null>>,
    key,
    logger,
  );
  if (cached !== undefined) return cached;

  return inflight(key, async () => {
    const data = await tmdbJson<TmdbFindResponse>(
      `/find/${encodeURIComponent(imdbId)}?external_source=imdb_id`,
      logger,
    );
    const list = mediaType === "movie" ? data.movie_results : data.tv_results;
    const found = list?.[0] ? { id: list[0].id } : null;
    if (!found) logger.warn("imdb id not found on tmdb", { imdbId, mediaType });
    return cacheSet(
      tmdbCache as Map<string, CacheEntry<{ id: number } | null>>,
      key,
      found,
      TMDB_TTL,
      logger,
    );
  });
}

export async function getDetails(
  tmdbId: number,
  mediaType: MediaType,
  logger: Logger,
): Promise<Details | null> {
  const key = `details:${mediaType}:${tmdbId}`;
  const cached = cacheGet(tmdbCache as Map<string, CacheEntry<Details>>, key, logger);
  if (cached !== undefined) return cached;

  return inflight(key, async () => {
    const data = await tmdbJson<TmdbDetailsResponse>(
      `/${mediaType}/${tmdbId}?append_to_response=external_ids`,
      logger,
    );

    const authored = mediaType === "movie" ? data.release_date : data.first_air_date;
    const details: Details = {
      tmdbId: data.id,
      imdbId: data.external_ids?.imdb_id ?? "",
      title:
        (mediaType === "movie"
          ? data.title || data.original_title
          : data.name || data.original_name) || "",
      originalTitle:
        (mediaType === "movie"
          ? data.original_title || data.title
          : data.original_name || data.name) || "",
      year: Number(String(authored ?? "").slice(0, 4)) || 0,
      numberOfSeasons: data.number_of_seasons ?? 0,
      numberOfEpisodes: data.number_of_episodes ?? 0,
    };

    return cacheSet(
      tmdbCache as Map<string, CacheEntry<Details>>,
      key,
      details,
      TMDB_TTL,
      logger,
    );
  });
}

/* ------------------------------------------------------------------ *
 * Seed handling
 *
 * /seed is aggressively rate limited (the site itself caches it for ttlMs per
 * title and reuses it for every provider). We do the same and keep a single
 * in-flight request per title.
 * ------------------------------------------------------------------ */

const SEED_FALLBACK_TTL = 30000;
const SEED_ATTEMPTS = Number(Bun.env.MOVY_SEED_ATTEMPTS || 3);

const seedCache = new Map<string, CacheEntry<string>>();
const pendingSeeds = new Map<string, Promise<string>>();

let seedRateLimitedUntil = 0;
let seedQueue: Promise<unknown> = Promise.resolve();

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface SeedResponse {
  seed?: string;
  ttlMs?: number;
  error?: string;
}

/** A `/seed` reply that actually carries a seed. */
interface SeedOk extends SeedResponse {
  seed: string;
}

export class SeedError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "SeedError";
  }
}

async function fetchSeedOnce(mediaId: number, logger: Logger): Promise<SeedOk> {
  const ms = timer();
  const res = await request(`${STREAM_API}/seed?mediaId=${encodeURIComponent(mediaId)}`, {
    timeout: 8000,
  });
  const text = await res.text();

  if (!res.ok && /Attention Required|cf-error|cloudflare/i.test(text)) {
    throw new SeedError(
      `blocked by Cloudflare (HTTP ${res.status}); the API now wants a movy.sx Referer, see MOVY_REFERER`,
      "seed_blocked",
    );
  }

  let json: SeedResponse;
  try {
    json = JSON.parse(text) as SeedResponse;
  } catch {
    throw new SeedError(
      `unparsable seed response (HTTP ${res.status})`,
      "seed_malformed",
    );
  }

  if (!json.seed) {
    logger.debug("seed rejected", {
      mediaId,
      status: res.status,
      error: json.error,
      ms: ms(),
    });
    throw new SeedError(json.error ?? `HTTP ${res.status}`, json.error ?? "seed_error");
  }

  logger.debug("seed fetched", {
    mediaId,
    ttlMs: json.ttlMs ?? SEED_FALLBACK_TTL,
    ms: ms(),
  });
  return json as SeedOk;
}

/**
 * Returns a fresh seed for a TMDB id, reusing the cached one while its TTL lasts.
 * Requests for different titles are serialised and spaced out to stay under the
 * server side rate limit.
 */
export async function getSeed(
  mediaId: number,
  logger: Logger,
  signal?: AbortSignal,
): Promise<string> {
  const key = String(mediaId);
  const now = Date.now();

  const hit = seedCache.get(key);
  if (hit && hit.expiresAt - 3000 > now) {
    logger.debug("seed cache hit", { mediaId, expiresInMs: hit.expiresAt - now });
    return hit.value;
  }

  const existing = pendingSeeds.get(key);
  if (existing) {
    logger.debug("seed request already in flight", { mediaId });
    return existing;
  }

  const promise = (async () => {
    let lastError: unknown;

    for (let attempt = 1; attempt <= SEED_ATTEMPTS; attempt++) {
      const wait = seedRateLimitedUntil - Date.now();
      if (wait > 0) {
        logger.warn("seed rate limited, waiting", { mediaId, attempt, waitMs: wait });
        await sleep(Math.min(wait, 5000));
      }
      if (signal?.aborted) throw new SeedError("aborted", "aborted");

      const spacing = Number(Bun.env.MOVY_SEED_SPACING_MS || 1200);
      const run = seedQueue.then(async () => {
        await sleep(spacing);
        return fetchSeedOnce(mediaId, logger);
      });
      seedQueue = run.catch(() => undefined);

      try {
        const json = await run;
        const ttl = json.ttlMs ?? SEED_FALLBACK_TTL;
        cacheSet(seedCache, key, json.seed, ttl, logger);
        return json.seed;
      } catch (error) {
        lastError = error;
        const code = error instanceof SeedError ? error.code : "seed_error";
        if (code === "rate_limited") {
          seedRateLimitedUntil = Date.now() + 3000 * attempt;
          logger.warn("seed rate limited", {
            mediaId,
            attempt,
            of: SEED_ATTEMPTS,
            backingOffMs: 3000 * attempt,
          });
          continue;
        }
        logger.warn("seed attempt failed", {
          mediaId,
          attempt,
          of: SEED_ATTEMPTS,
          reason: error instanceof Error ? error.message : String(error),
        });
        break;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new SeedError("seed unavailable", "seed_error");
  })().finally(() => pendingSeeds.delete(key));

  pendingSeeds.set(key, promise);
  return promise;
}

/* ------------------------------------------------------------------ *
 * Sources
 * ------------------------------------------------------------------ */

const sourcesCache = new Map<string, CacheEntry<ProviderSources>>();
const SOURCES_TTL = Number(Bun.env.MOVY_SOURCES_TTL_MS || 15 * 60 * 1000);

interface SourcesPayload {
  sources?: RawSource[];
  subtitles?: RawSubtitle[];
  thumbnail?: string;
  playlist?: string;
}

export interface FetchProviderOptions {
  signal?: AbortSignal;
}

/** Queries one provider for one title/episode. */
export async function fetchProviderSources(
  provider: Provider,
  target: MediaTarget,
  logger: Logger,
  options: FetchProviderOptions = {},
): Promise<ProviderSources> {
  const cacheKey = [
    provider.slug,
    target.mediaType,
    target.tmdbId,
    target.seasonId,
    target.episodeId,
  ].join(":");

  const cached = cacheGet(sourcesCache, cacheKey, logger);
  if (cached) return cached;

  const ms = timer();
  const child = logger.child(provider.slug);
  const seed = await getSeed(target.tmdbId, child, options.signal);

  // The site double-encodes `title` (encodeURIComponent, then URLSearchParams).
  const params = new URLSearchParams({
    title: encodeURIComponent(target.title ?? ""),
    mediaType: target.mediaType,
    year: target.year ? String(target.year) : "",
    totalSeasons: target.mediaType === "tv" ? String(target.totalSeasons || 0) : "0",
    episodeId: String(target.episodeId || 1),
    seasonId: String(target.seasonId || 1),
    tmdbId: String(target.tmdbId),
    imdbId: target.imdbId || "",
    enc: "2",
    seed,
  });
  if (provider.language) params.set("language", provider.language);

  const res = await request(`${STREAM_API}/${provider.slug}/sources?${params}`, {
    signal: options.signal,
    timeout: PROVIDER_TIMEOUT,
  });

  if (!res.ok) {
    const body = await res.text();
    throw new HttpError(
      describeHttpFailure(provider, res.status, body),
      res.status,
      body,
    );
  }

  const payload = await res.text();
  let decoded: SourcesPayload;
  try {
    decoded = JSON.parse(decodeSources(payload, seed, target.tmdbId)) as SourcesPayload;
  } catch (error) {
    throw new Error(
      `${provider.name}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const result: ProviderSources = {
    provider,
    sources: (decoded.sources ?? []).filter((s): s is RawSource => Boolean(s?.url)),
    subtitles: (decoded.subtitles ?? []).filter((s): s is RawSubtitle => Boolean(s?.url)),
    thumbnail: decoded.thumbnail ?? null,
    playlist: decoded.playlist ?? null,
  };

  cacheSet(sourcesCache, cacheKey, result, SOURCES_TTL, child);
  child.info("provider ok", {
    sources: result.sources.length,
    subtitles: result.subtitles.length,
    qualities: result.sources.map((s) => s.quality ?? "?"),
    ms: ms(),
  });

  return result;
}

export interface FetchAllOptions {
  concurrency?: number;
  signal?: AbortSignal;
  /** Called as soon as a provider answers, so a caller can use partial results. */
  onResult?: (result: ProviderSources) => void;
  onError?: (error: ProviderError) => void;
  logger: Logger;
}

export interface FetchAllResult {
  results: ProviderSources[];
  errors: ProviderError[];
}

/**
 * Queries several providers in parallel, never rejecting: individual failures are
 * reported alongside the successful results.
 */
export async function fetchAllSources(
  providers: readonly Provider[],
  target: MediaTarget,
  options: FetchAllOptions,
): Promise<FetchAllResult> {
  const { logger, signal } = options;
  const concurrency = Math.max(
    1,
    options.concurrency ?? Number(Bun.env.MOVY_CONCURRENCY || 14),
  );

  const queue = [...providers];
  const results: ProviderSources[] = [];
  const errors: ProviderError[] = [];

  const worker = async (): Promise<void> => {
    for (;;) {
      const provider = queue.shift();
      if (!provider || signal?.aborted) return;

      const ms = timer();
      try {
        const result = await fetchProviderSources(provider, target, logger, { signal });
        results.push(result);
        options.onResult?.(result);
      } catch (error) {
        const entry: ProviderError = {
          provider: provider.name,
          error: error instanceof Error ? error.message : String(error),
          code: error instanceof SeedError ? error.code : undefined,
          ms: ms(),
        };
        errors.push(entry);
        options.onError?.(entry);

        // A dead seed breaks every provider at once; that is one problem, not 18.
        if (error instanceof SeedError) {
          logger.debug("provider skipped, no seed", {
            provider: provider.slug,
            reason: entry.error,
          });
        } else if (signal?.aborted) {
          logger.debug("provider cancelled", { provider: provider.slug, ms: entry.ms });
        } else {
          logger.warn("provider failed", {
            provider: provider.slug,
            reason: entry.error,
            ms: entry.ms,
          });
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, providers.length) }, worker),
  );

  results.sort(
    (a, b) =>
      (PROVIDER_INDEX.get(a.provider) ?? 0) - (PROVIDER_INDEX.get(b.provider) ?? 0),
  );

  if (errors.length) {
    logger.debug("provider failures grouped", {
      groups: groupMessages(errors.map((e) => e.error)),
    });
  }

  return { results, errors };
}

/** Convenience logger for scripts that do not have a request scope. */
export const scriptLogger = createLogger("movy:script");
