/**
 * CLI probe: hit the movy backend directly and pretty-print what comes back.
 *
 *   bun run probe movie tt38672588
 *   bun run probe series tt0121955 29 3
 *   bun run probe movie tmdb:1561726 --provider miami
 */

import { getStreams } from '../src/addon.ts';
import { createLogger, timer } from '../src/logger.ts';
import {
  PROVIDERS,
  fetchAllSources,
  findByImdb,
  getDetails,
  resolveProviders,
  type MediaTarget,
  type MediaType,
} from '../src/movy.ts';

const log = createLogger('probe');

type FlagValue = string | true | string[];
type Flags = Record<string, FlagValue> & { _: string[] };

function parseArgs(argv: string[]): Flags {
  const flags: Flags = { _: [] };
  const args = [...argv];

  while (args.length) {
    const arg = args.shift()!;
    if (!arg.startsWith('--')) {
      flags._.push(arg);
      continue;
    }

    const name = arg.slice(2);
    const values: string[] = [];
    while (args.length && !args[0]!.startsWith('--')) values.push(args.shift()!);

    const incoming: FlagValue = values.length === 0 ? true : values.length === 1 ? values[0]! : values;
    const existing = flags[name];

    if (existing === undefined || existing === true) flags[name] = incoming;
    else if (incoming === true) flags[name] = existing;
    else {
      flags[name] = [
        ...(Array.isArray(existing) ? existing : [existing]),
        ...(Array.isArray(incoming) ? incoming : [incoming]),
      ];
    }
  }

  return flags;
}

function asList(value: FlagValue | undefined): string[] {
  if (value === undefined || value === true) return [];
  return [value].flat().filter((v): v is string => typeof v === 'string');
}

async function main(): Promise<void> {
  const flags = parseArgs(Bun.argv.slice(2));
  const [kind = 'movie', id = 'tt38672588', season, episode] = flags._;

  if (flags.help === true || flags.h === true) {
    console.log(`usage:
  bun run probe movie  tt38672588
  bun run probe series tt0121955 29 3
options:
  --provider <name|slug>   limit to one or more providers
  --streams                also print the final Stremio stream objects
  --list-providers         print the provider table`);
    return;
  }

  if (flags['list-providers'] === true) {
    for (const provider of PROVIDERS) {
      console.log(`${provider.slug.padEnd(9)} ${provider.name.padEnd(8)} ${provider.note}`);
    }
    return;
  }

  const type = kind === 'movie' ? 'movie' : 'series';
  const mediaType: MediaType = kind === 'movie' ? 'movie' : 'tv';

  let tmdbId: number | undefined;
  let imdbId = '';

  if (String(id).startsWith('tmdb:')) {
    tmdbId = Number(String(id).split(':')[1]);
  } else {
    imdbId = String(id);
    const found = await findByImdb(imdbId, mediaType, log);
    if (!found) throw new Error(`no TMDB match for ${imdbId}`);
    tmdbId = found.id;
  }

  if (!tmdbId) throw new Error(`could not resolve a TMDB id from ${id}`);

  const details = await getDetails(tmdbId, mediaType, log);
  if (!details) throw new Error(`no TMDB details for ${tmdbId}`);
  console.log('target:', JSON.stringify(details));

  const providers = resolveProviders(asList(flags.provider));
  const target: MediaTarget = {
    tmdbId,
    imdbId: imdbId || details.imdbId,
    title: details.title,
    year: details.year,
    mediaType,
    seasonId: Number(season) || 1,
    episodeId: Number(episode) || 1,
    totalSeasons: details.numberOfSeasons,
  };
  console.log('request params:', JSON.stringify(target));

  const elapsed = timer();
  const { results, errors } = await fetchAllSources(providers, target, { logger: log });

  for (const result of results) {
    console.log(`\n== ${result.provider.name} (${result.provider.slug})`);
    for (const source of result.sources) console.log(`   ${source.quality}\t${source.url}`);
    if (result.playlist) console.log(`   PLAYLIST\t${result.playlist}`);
    for (const subtitle of result.subtitles) {
      console.log(`   SUB\t${subtitle.language ?? subtitle.lang}\t${subtitle.url}`);
    }
  }

  if (errors.length) {
    console.log('\n-- errors --');
    for (const error of errors) console.log(`   ${error.provider}: ${error.error}`);
  }

  console.log(`\n${results.length}/${providers.length} providers answered in ${elapsed()}ms`);

  if (flags.streams === true) {
    const stremioId =
      type === 'series'
        ? `${imdbId || `tmdb:${tmdbId}`}:${target.seasonId}:${target.episodeId}`
        : imdbId || `tmdb:${tmdbId}`;
    const out = await getStreams(type, stremioId, { providers: providers.map((p) => p.name) }, log);
    console.log(`\n== ${out.streams.length} Stremio streams for ${stremioId}`);
    console.log(JSON.stringify(out.streams.slice(0, 6), null, 2));
  }
}

main().catch((error: unknown) => {
  log.error('probe failed', { reason: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});
