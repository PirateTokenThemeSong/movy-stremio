/**
 * Tests for the pure parts of the addon: id parsing, manifest shape and the
 * stream objects handed to Stremio and Nuvio (quality ordering, subtitle
 * mapping, the CDN Referer that every movy host requires and the URL filtering
 * that keeps a malformed provider URL from failing a whole reply).
 */
import { describe, expect, test } from 'bun:test';
import { CDN_REFERER, buildManifest, isHttpUrl, parseId, playlistStreams, subtitleEntries } from '../src/addon.ts';
import { PROVIDERS, resolveProviders, type ProviderSources } from '../src/movy.ts';

describe('parseId', () => {
  test('parses IMDb ids', () => {
    expect(parseId('movie', 'tt38672588')).toMatchObject({ source: 'imdb', imdbId: 'tt38672588' });
    expect(parseId('series', 'tt0121955:29:3')).toMatchObject({
      source: 'imdb',
      imdbId: 'tt0121955',
      season: 29,
      episode: 3,
    });
  });

  test('parses tmdb: ids', () => {
    expect(parseId('movie', 'tmdb:1561726')).toMatchObject({ tmdbId: 1561726 });
    expect(parseId('series', 'tmdb:2190:29:3')).toMatchObject({ tmdbId: 2190, season: 29, episode: 3 });
  });

  test('rejects anything else', () => {
    expect(parseId('movie', 'kitsu:12')).toBeNull();
    expect(parseId('movie', '')).toBeNull();
    expect(parseId('movie', 'tt')).toBeNull();
    expect(parseId('series', 'tmdb:notanumber')).toBeNull();
  });
});

describe('buildManifest', () => {
  test('declares a stream resource for movies and series', () => {
    const manifest = buildManifest(null);
    expect(manifest.id).toBe('org.movy.streams');
    expect(manifest.resources).toContain('stream');
    expect(manifest.types).toEqual(['movie', 'series']);
    expect(manifest.idPrefixes).toContain('tt');
  });

  test('reflects the providers from the config', () => {
    expect(buildManifest({ providers: ['Miami', 'Paris'] }).description).toContain('(2 providers)');
    expect(buildManifest(null).description).toContain(`(${PROVIDERS.length} providers)`);
  });

  test('carries only the manifest fields Stremio and Nuvio both read', () => {
    const manifest = buildManifest(null);
    expect(Object.keys(manifest).sort()).toEqual([
      'background',
      'behaviorHints',
      'catalogs',
      'description',
      'id',
      'idPrefixes',
      'logo',
      'name',
      'resources',
      'types',
      'version',
    ]);
    // Stremio requires catalogs even for a stream-only addon; Nuvio requires it too.
    expect(manifest.catalogs).toEqual([]);
    expect(manifest.behaviorHints.configurable).toBe(true);
  });
});

describe('resolveProviders', () => {
  test('defaults to every provider', () => {
    expect(resolveProviders(null)).toHaveLength(PROVIDERS.length);
    expect(resolveProviders([])).toHaveLength(PROVIDERS.length);
  });

  test('accepts names and slugs case-insensitively, keeping player order', () => {
    expect(resolveProviders(['paris', 'MIAMI']).map((p) => p.name)).toEqual(['Miami', 'Paris']);
  });

  test('drops unknown providers', () => {
    expect(resolveProviders(['Nope'])).toHaveLength(PROVIDERS.length);
  });
});

describe('subtitleEntries', () => {
  test('prefers the display name, dedupes urls and skips entries without one', () => {
    const entries = subtitleEntries([
      { url: 'https://a/sub.vtt', lang: 'en', language: 'English - English SDH' },
      { url: 'https://a/sub.vtt', lang: 'en', language: 'English - English SDH' },
      { url: 'https://b/sub.srt', lang: 'it' },
      { url: '', lang: 'de' },
      null,
    ]);

    expect(entries).toEqual([
      { id: 'https://a/sub.vtt', url: 'https://a/sub.vtt', lang: 'English - English SDH' },
      { id: 'https://b/sub.srt', url: 'https://b/sub.srt', lang: 'it' },
    ]);
  });

  test('drops urls no client can parse or play', () => {
    const entries = subtitleEntries([
      { url: '/relative/sub.vtt', lang: 'en' },
      { url: 'not a url', lang: 'en' },
      { url: 'ftp://host/sub.vtt', lang: 'en' },
      { url: 'https://cdn/ok.vtt', lang: 'en' },
    ]);

    expect(entries.map((entry) => entry.url)).toEqual(['https://cdn/ok.vtt']);
  });
});

describe('isHttpUrl', () => {
  test('accepts absolute http(s) urls only', () => {
    expect(isHttpUrl('https://cdn/1080.m3u8')).toBe(true);
    expect(isHttpUrl('http://cdn/1080.m3u8')).toBe(true);
    expect(isHttpUrl('//cdn/1080.m3u8')).toBe(false);
    expect(isHttpUrl('/1080.m3u8')).toBe(false);
    expect(isHttpUrl('magnet:?xt=urn:btih:abc')).toBe(false);
    expect(isHttpUrl('')).toBe(false);
  });
});

describe('playlistStreams', () => {
  const provider = { name: 'Miami', slug: 'miami', note: 'Original audio. May have 4K', flag: 'us' };
  const result: ProviderSources = {
    provider,
    sources: [
      { quality: '720p', url: 'https://cdn/720.m3u8' },
      { quality: '2160p', url: 'https://cdn/2160.m3u8' },
      { quality: '1080p', url: 'https://cdn/1080.m3u8' },
    ],
    subtitles: [{ url: 'https://cdn/en.vtt', language: 'English' }],
    playlist: 'https://cdn/master.m3u8',
    thumbnail: null,
  };

  test('orders qualities best first and appends the adaptive playlist', () => {
    const streams = playlistStreams(result, subtitleEntries(result.subtitles));
    expect(streams.map((s) => s.url)).toEqual([
      'https://cdn/2160.m3u8',
      'https://cdn/1080.m3u8',
      'https://cdn/720.m3u8',
      'https://cdn/master.m3u8',
    ]);
    expect(streams.at(-1)!.title).toContain('adaptive');
  });

  test('always carries the Referer the movy CDNs demand', () => {
    for (const stream of playlistStreams(result, [])) {
      expect(stream.behaviorHints?.proxyHeaders?.request?.Referer).toBe(CDN_REFERER);
      // Stremio requires notWebReady: true whenever proxyHeaders are used,
      // otherwise Stremio Web ignores the Referer and the CDN answers 403.
      expect(stream.behaviorHints?.notWebReady).toBe(true);
    }
  });

  test('drops sources a client would reject instead of the whole reply', () => {
    const streams = playlistStreams(
      {
        ...result,
        sources: [
          { quality: '1080p', url: 'https://cdn/1080.m3u8' },
          { quality: '720p', url: '/relative.m3u8' },
          { quality: '480p', url: 'not a url' },
        ],
        playlist: '//cdn/master.m3u8',
      },
      [],
    );

    expect(streams.map((stream) => stream.url)).toEqual(['https://cdn/1080.m3u8']);
  });

  test('labels every stream with the provider', () => {
    for (const stream of playlistStreams(result, [])) {
      expect(stream.name).toContain('Movy');
      expect(stream.name).toContain('Miami');
      expect(stream.title).toBeTruthy();
    }
  });

  test('emits only stream fields both clients type', () => {
    const [stream] = playlistStreams(result, subtitleEntries(result.subtitles));
    expect(Object.keys(stream!).sort()).toEqual(['behaviorHints', 'name', 'subtitles', 'title', 'url']);
    expect(Object.keys(stream!.behaviorHints!).sort()).toEqual(['notWebReady', 'proxyHeaders']);
    expect(Object.keys(stream!.subtitles![0]!).sort()).toEqual(['id', 'lang', 'url']);
  });

  test('does not duplicate the playlist when it is already a source', () => {
    expect(playlistStreams({ ...result, playlist: 'https://cdn/1080.m3u8' }, [])).toHaveLength(3);
  });
});
