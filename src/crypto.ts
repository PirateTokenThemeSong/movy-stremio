/**
 * Decoder for the payload returned by the api.wecollege.net city sources endpoint.
 *
 * The web player asks the API for a short lived `seed` (GET /seed?mediaId=<tmdbId>),
 * sends it back with `enc=2` and receives a base64url blob. The blob is XOR-ed with a
 * keystream derived from (seed, tmdbId) and prefixed with the ASCII magic "mvm1".
 *
 * This is a faithful port of the player bundle (module 8311).
 */

/** First 16 SHA-256 round constants, used as a fixed table by the generator. */
const TABLE: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
];

const MAGIC: readonly number[] = [109, 118, 109, 49]; // "mvm1"

const utf8 = new TextDecoder('utf-8');

/** Murmur3-style finalizer (the player calls it `o`). */
function mix(value: number): number {
  let e = value >>> 0;
  e ^= e >>> 16;
  e = Math.imul(e, 0x85ebca6b) >>> 0;
  e ^= e >>> 13;
  e = Math.imul(e, 0xc2b2ae35) >>> 0;
  e ^= e >>> 16;
  return e >>> 0;
}

/** 32 bit rotate left (the player calls it `u`). */
function rotl(value: number, amount: number): number {
  const e = value >>> 0;
  const a = amount & 31;
  return a === 0 ? e : ((e << a) | (e >>> (32 - a))) >>> 0;
}

function isEvenBranch(x: number): boolean {
  return ((x * (x + 1)) & 1) === 0;
}

function rc4Ksa(key: string): number[] {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i]! + key.charCodeAt(i % key.length)) & 255;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
  }
  return s;
}

function accumulatorHash(str: string): number {
  let a = 0x67452301;
  for (let i = 0; i < str.length; i++) {
    a = rotl((a ^ Math.imul(str.charCodeAt(i), TABLE[15 & i]!)) >>> 0, 5);
  }
  return mix(a);
}

function fnv1a(str: string): number {
  let a = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    a = Math.imul(a ^ str.charCodeAt(i), 0x1000193) >>> 0;
  }
  return mix(a);
}

interface GeneratorState {
  S: number[];
  acc: number;
}

/** Builds the generator state `{ S, acc }` from seed + mediaId. */
function makeState(seed: string, mediaId: number): GeneratorState {
  if (!isEvenBranch(seed.length)) {
    return { S: rc4Ksa(seed), acc: accumulatorHash(seed) };
  }

  const S: number[] = new Array(61);
  let n = mix(fnv1a(seed) ^ mix((mediaId >>> 0) ^ 0x9e3779b9)) >>> 0;

  for (let i = 0; i < 8; i++) {
    if (isEvenBranch(i)) {
      const slot = n % 61;
      n = rotl((n + 0x9e3779b9) >>> 0, 7 + (7 & i));
      S[slot] = (n ^ mix(n)) >>> 0;
      n = mix((n + slot) >>> 0);
    } else {
      S[i] = TABLE[15 & i]!;
    }
  }

  return { S, acc: mix(0xa5a5a5a5 ^ n) >>> 0 };
}

/** Expands the state into `length` keystream bytes. */
export function keystream(seed: string, mediaId: number, length: number): Uint8Array {
  const state = makeState(seed, mediaId);
  const out = new Uint8Array(length);
  let counter = 0;
  let i = 0;

  const next = (): number => {
    const S = state.S;
    let acc = state.acc;
    const k = acc % 61;
    const mask = 0 - Number(k in S);
    const slot = S[k]! >>> 0;
    const c = Math.imul(0x9e3779b9, counter + 1) >>> 0;

    let b = ((acc ^ ((slot ^ c) >>> 0)) | (acc & (slot ^ c) & mask)) >>> 0;
    b = rotl((b + acc) >>> 0, 31 & k) ^ rotl(acc, 31 & Math.imul(k, 7));
    acc = mix(((b >>> 0) + 0x9e3779b9) >>> 0);

    S[k] = acc >>> 0;
    state.acc = acc;
    counter++;
    return acc >>> 0;
  };

  while (i < length) {
    const word = next();
    out[i++] = word & 255;
    if (i < length) out[i++] = (word >>> 8) & 255;
    if (i < length) out[i++] = (word >>> 16) & 255;
    if (i < length) out[i++] = (word >>> 24) & 255;
  }

  return out;
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(4 * Math.ceil(str.length / 4), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Decodes an encrypted `/sources` payload into the JSON string it carries.
 * Throws when the seed is wrong/expired (the magic header will not match).
 */
export function decodeSources(payload: string, seed: string, mediaId: number): string {
  const bytes = base64UrlToBytes(payload.trim());
  const ks = keystream(seed, mediaId, bytes.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = bytes[i]! ^ ks[i]!;

  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) throw new Error('decrypt failed: bad seed or tampered payload');
  }

  return utf8.decode(bytes.subarray(MAGIC.length));
}
