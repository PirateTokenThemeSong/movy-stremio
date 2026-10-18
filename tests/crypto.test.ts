/**
 * Regression tests for the mvm1 payload decoder.
 *
 * The fixtures are real encrypted responses captured from api.wecollege.net,
 * so these tests pin the exact keystream the movy player uses.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { decodeSources, keystream } from '../src/crypto.ts';

interface Fixture {
  mediaId: number;
  city: string;
  seed: string;
  payload: string;
  url: string;
}

interface DecodedPayload {
  sources: Array<{ quality: string; url: string }>;
  subtitles: Array<{ url: string; lang?: string; language?: string }>;
  thumbnail?: string;
  playlist?: string;
}

function fixture(name: string): Fixture {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Fixture;
}

function decode(fx: Fixture): DecodedPayload {
  return JSON.parse(decodeSources(fx.payload, fx.seed, fx.mediaId)) as DecodedPayload;
}

describe('decodeSources', () => {
  test('decodes a movie payload', () => {
    const decoded = decode(fixture('movie-masterplan-miami'));

    expect(decoded.sources.length).toBeGreaterThan(0);
    for (const source of decoded.sources) {
      expect(source.url).toStartWith('https://');
      expect(source.quality).toMatch(/\d+p/);
    }
    expect(decoded.playlist).toEndWith('master.m3u8');
    expect(decoded.thumbnail).toEndWith('.vtt');
  });

  test('decodes a series payload with subtitles', () => {
    const decoded = decode(fixture('tv-southpark-s29e3-atlanta'));

    expect(decoded.sources.length).toBeGreaterThan(0);
    expect(decoded.subtitles.length).toBeGreaterThan(0);
    expect(decoded.subtitles[0]).toMatchObject({ language: 'English' });
    expect(decoded.subtitles[0]!.url).toStartWith('https://');
  });

  test('rejects a payload decrypted with the wrong seed', () => {
    const fx = fixture('movie-masterplan-miami');
    expect(() => decodeSources(fx.payload, '59741855.wrongseedvalue', fx.mediaId)).toThrow(
      /bad seed or tampered payload/,
    );
  });

  test('rejects a payload decrypted with the wrong mediaId', () => {
    const fx = fixture('movie-masterplan-miami');
    expect(() => decodeSources(fx.payload, fx.seed, fx.mediaId + 1)).toThrow(/bad seed or tampered payload/);
  });
});

describe('keystream', () => {
  test('is deterministic and matches the requested length', () => {
    const a = keystream('59741902.-sM9CL_Ijmq30OhBz9GbOx', 1561726, 64);
    const b = keystream('59741902.-sM9CL_Ijmq30OhBz9GbOx', 1561726, 64);
    expect(a.length).toBe(64);
    expect([...a]).toEqual([...b]);
  });

  test('changes with the seed and with the media id', () => {
    const base = keystream('seed.aaa', 1, 32);
    expect([...keystream('seed.bbb', 1, 32)]).not.toEqual([...base]);
    expect([...keystream('seed.aaa', 2, 32)]).not.toEqual([...base]);
  });

  test('is a prefix-stable stream', () => {
    // Generating more bytes must not change the earlier ones.
    const short = keystream('seed.aaa', 42, 16);
    const long = keystream('seed.aaa', 42, 512);
    expect([...long.subarray(0, 16)]).toEqual([...short]);
  });
});
