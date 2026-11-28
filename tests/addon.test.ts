/**
 * Tests for the pure parts of the addon: id parsing, manifest shape and the
 * stream objects handed to Stremio (quality ordering, subtitle mapping and the
 * CDN Referer that every movy host requires).
 */
import { describe, expect, test } from 'bun:test';
import { CDN_REFERER, buildManifest, parseId, playlistStreams, subtitleEntries } from '../src/addon.ts';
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
      expect(stream.behaviorHints?.notWebReady).toBe(false);
    }
  });

  test('labels every stream with the provider', () => {
    for (const stream of playlistStreams(result, [])) {
      expect(stream.name).toContain('Movy');
      expect(stream.name).toContain('Miami');
      expect(stream.title).toBeTruthy();
    }
  });

  test('does not duplicate the playlist when it is already a source', () => {
    expect(playlistStreams({ ...result, playlist: 'https://cdn/1080.m3u8' }, [])).toHaveLength(3);
  });
});
