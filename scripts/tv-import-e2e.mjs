#!/usr/bin/env node
// tv-import-e2e.mjs — repeatable real-environment verification of the TV
// import engine (issue #92).
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, seeds a media server / libraries / items per the #86
// walker details contract, runs the same runTvImport(createTvImportStore(db))
// call the queue worker makes — twice, to prove idempotency — and asserts
// rows, FK links, attribution order (provider id > title > create),
// multi-episode expansion, non-TV library exclusion, and the parse success
// rate. Quality grading (issue #110) is covered too: scene-named files
// grade on write, one-sided filenames stay null, and a re-grade sweep
// (runTvRegrade) restores graded rows after their quality was wiped.
// The opt-in filename→series attribution (issue #98) is covered next:
// loose items stay no_series by default and attribute from the filename
// prefix when the option is enabled — including idempotency.
// Multi-episode files (issue #285) come last: who owns an episode, titles,
// and clearing the links a corrected range leaves behind.
// The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:import

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-tv-import-e2e';
// Pinned to the major CI uses — never :latest, so reruns are reproducible.
const IMAGE = 'postgres:18-alpine';
const READY_TIMEOUT_MS = 120_000;

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let db = null;

function step(message) {
  console.log(`\n== ${message} ==`);
}

function pass(message) {
  console.log(`   PASS: ${message}`);
}

function cleanup() {
  spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
  if (db !== null) {
    void db.$client.end().catch(() => undefined);
    db = null;
  }
}

function fail(message) {
  console.error(`\nverify:import: FAILED: ${message}`);
  cleanup();
  process.exit(1);
}

function check(label, condition, detail) {
  if (condition) {
    pass(label);
  } else {
    fail(`${label}${detail === undefined ? '' : ` — ${detail}`}`);
  }
}

function checkEqual(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
}

// jsonb does not preserve key order, so graded qualities compare
// field-by-field instead of by serialized equality.
function checkQuality(label, actual, expected) {
  const ok =
    actual !== null &&
    actual !== undefined &&
    actual.resolution === expected.resolution &&
    actual.source === expected.source &&
    actual.gradedFrom === expected.gradedFrom;
  check(label, ok, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// ---------------------------------------------------------------- preflight
step('preflight');
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  fail('docker daemon not reachable');
}
for (const artifact of ['packages/db/dist/index.js', 'modules/tv/dist/index.js']) {
  try {
    await access(join(repoRoot, artifact));
  } catch {
    fail(`missing built workspace artifact ${artifact} — run \`npm run build\` first`);
  }
}
// Start from nothing so reruns are reproducible.
spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
pass('docker reachable, workspaces built, previous run cleaned');

// Loaded only after the artifact check above, so an unbuilt workspace fails
// with the friendly message instead of a module-resolution stack trace.
const { eq } = await import('drizzle-orm');
const { createDb, runMigrations, schema } = await import('@mediarr/db');
const {
  createTvImportStore,
  createTvRegradeStore,
  runTvImport,
  runTvRegrade,
} = await import('@mediarr/module-tv');

// ------------------------------------------------------ throwaway Postgres
step(`starting throwaway ${IMAGE} container (${CONTAINER})`);
// Runtime-generated credentials — never a literal (secret-masking pitfall).
const dbPassword = randomBytes(24).toString('hex');
execFileSync(
  'docker',
  [
    'run',
    '-d',
    '--name',
    CONTAINER,
    '-e',
    'POSTGRES_USER=mediarr',
    '-e',
    'POSTGRES_DB=mediarr',
    '-e',
    `POSTGRES_PASSWORD=${dbPassword}`,
    '-p',
    '127.0.0.1::5432',
    IMAGE,
  ],
  { stdio: 'ignore' },
);
const portLine = execFileSync('docker', ['port', CONTAINER, '5432/tcp'], {
  encoding: 'utf8',
}).trim();
const firstPortLine = portLine.split('\n')[0] ?? '';
const dbPort = firstPortLine.slice(firstPortLine.lastIndexOf(':') + 1);
if (!dbPort) {
  fail(`could not read the container's host port (docker port said: ${portLine})`);
}

const deadline = Date.now() + READY_TIMEOUT_MS;
for (;;) {
  const inspected = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', CONTAINER], {
    encoding: 'utf8',
  });
  if (!(inspected.status === 0 && inspected.stdout.trim() === 'true')) {
    const logs = spawnSync('docker', ['logs', '--tail', '20', CONTAINER], { encoding: 'utf8' });
    fail(
      `container exited early:\n${logs.status === 0 ? logs.stdout : '(container logs unavailable)'}`,
    );
  }
  if (
    spawnSync('docker', ['exec', CONTAINER, 'pg_isready', '-U', 'mediarr', '-d', 'mediarr'], {
      stdio: 'ignore',
    }).status === 0
  ) {
    break;
  }
  if (Date.now() > deadline) {
    fail('Postgres did not become ready in time');
  }
  spawnSync('sleep', ['1']);
}
pass(`Postgres ready on 127.0.0.1:${dbPort}`);

// -------------------------------------------------------------- migrations
step('applying migrations');
db = createDb(`postgres://mediarr:${dbPassword}@127.0.0.1:${dbPort}/mediarr`);
await runMigrations(db);
pass('all migrations applied');

// -------------------------------------------------------------------- seed
step('seeding libraries and items (#86 walker details contract)');
const [server] = await db
  .insert(schema.mediaServers)
  .values({
    name: 'TV Import E2E',
    type: 'jellyfin',
    // Never dialed: the import reads synced rows, not the media server.
    url: 'http://media-server.invalid:8096',
  })
  .returning({ id: schema.mediaServers.id });

const [tvLibrary] = await db
  .insert(schema.mediaLibraries)
  .values({
    mediaServerId: server.id,
    externalId: 'tv-lib-1',
    contentType: 'tvshows',
    moduleId: 'tv',
    name: 'TV Shows',
  })
  .returning({ id: schema.mediaLibraries.id });

const [movieLibrary] = await db
  .insert(schema.mediaLibraries)
  .values({
    mediaServerId: server.id,
    externalId: 'movie-lib-1',
    contentType: 'movies',
    moduleId: 'movies',
    name: 'Movies',
  })
  .returning({ id: schema.mediaLibraries.id });

// Pre-existing series for attribution testing: episodes match it through
// the synced SERIES item's series-level TMDB id (issue #278) — episode
// items carry their own episode-level ids, never used for matching.
const [existingSeries] = await db
  .insert(schema.tvSeries)
  .values({ title: 'Existing Show (2019)', tmdbId: 424242 })
  .returning({ id: schema.tvSeries.id });

// A series row carrying an episode-level TMDB id — the shape the old
// engine wrote (issue #278). The synced series item seeded below anchors
// the repair to the series-level id.
const [brokenSeries] = await db
  .insert(schema.tvSeries)
  .values({ title: 'Broken Match (2020)', tmdbId: 999999, overview: 'The wrong show' })
  .returning({ id: schema.tvSeries.id });
// What a metadata refresh added while the row pointed at the wrong show.
const [brokenSeason] = await db
  .insert(schema.tvSeasons)
  .values({ seriesId: brokenSeries.id, seasonNumber: 1 })
  .returning({ id: schema.tvSeasons.id });
await db.insert(schema.tvEpisodes).values({
  seasonId: brokenSeason.id,
  episodeNumber: '99',
  title: 'Episode of the wrong show',
  providerCreated: true,
});

// A match the user replaced by hand (#131): it differs from the synced
// series item's id, but no episode item carries it, so it must survive.
await db.insert(schema.tvSeries).values({ title: 'Manual Match (2021)', tmdbId: 777777 });

async function seedItem(libraryId, externalId, title, contentType, details) {
  const [row] = await db
    .insert(schema.mediaItems)
    .values({ mediaLibraryId: libraryId, externalId, title, contentType, details })
    .returning({ id: schema.mediaItems.id });
  return row.id;
}

const items = {
  // Walker numbering + the episode's OWN TMDB id (episode-level —
  // issue #278; Jellyfin sends ProviderIds as strings): the match runs
  // through the synced series item's series-level id, not through this.
  // Scene-style quality tokens grade on write (issue #110).
  pilot: await seedItem(tvLibrary.id, 'ep-1', 'Pilot', 'episode', {
    filePath: '/tv/Existing Show (2019)/Season 01/Existing Show S01E01.1080p.WEB-DL.mkv',
    seasonNumber: 1,
    episodeNumber: 1,
    seriesTitle: 'Existing Show (2019)',
    providerIds: { Tmdb: '424242' },
  }),
  // Walker numbering, no provider id: matches the same series by title.
  second: await seedItem(tvLibrary.id, 'ep-2', 'Second Episode', 'episode', {
    filePath: '/tv/Existing Show (2019)/Season 01/Existing Show S01E02.720p.HDTV.mkv',
    seasonNumber: 1,
    episodeNumber: 2,
    seriesTitle: 'Existing Show (2019)',
  }),
  // No walker numbering — filename parse fallback; the multi-episode file
  // writes one row per episode number, both linked to this single item,
  // both carrying the file's graded quality.
  multi: await seedItem(tvLibrary.id, 'ep-3', 'Multi-Episode File', 'episode', {
    filePath: '/tv/Brand New Show (2023)/Season 02/Brand New Show S02E03E04.480p.DVD.mkv',
    seriesTitle: 'Brand New Show (2023)',
  }),
  // One-sided quality tokens (resolution, no source): the row is written
  // with null quality — never guessed (issue #110). Same series+season as
  // multi, so it adds an episode row without adding a series or season.
  partial: await seedItem(tvLibrary.id, 'ep-6', 'Partial Quality', 'episode', {
    filePath: '/tv/Brand New Show (2023)/Season 02/Brand New Show S02E05.1080p.mkv',
    seriesTitle: 'Brand New Show (2023)',
  }),
  // Series named, filename unparseable — reported, never created.
  mystery: await seedItem(tvLibrary.id, 'ep-4', 'Mystery File', 'episode', {
    filePath: '/tv/downloads/mystery-file.mkv',
    seriesTitle: 'Mystery Collection',
  }),
  // Carries the episode-level id that leaked onto its series row — the
  // evidence the repair needs. Unparseable, so it writes no episode.
  broken: await seedItem(tvLibrary.id, 'ep-7', 'Broken Episode', 'episode', {
    filePath: '/tv/downloads/broken-file.mkv',
    seriesTitle: 'Broken Match (2020)',
    providerIds: { Tmdb: '999999' },
  }),
  // No file path at all — reported as no_file.
  ghost: await seedItem(tvLibrary.id, 'ep-5', 'No File', 'episode', {
    seriesTitle: 'Ghost Show',
  }),
  // Non-TV content: excluded by the content-type filter.
  movie: await seedItem(movieLibrary.id, 'movie-1', 'Sample Movie', 'movie', {
    filePath: '/movies/Sample Movie (2020).mp4',
  }),
  // Episode content under a non-TV library: excluded by the module filter.
  weird: await seedItem(movieLibrary.id, 'weird-1', 'Weird Episode', 'episode', {
    filePath: '/movies/Weird S01E01.mkv',
    seasonNumber: 1,
    episodeNumber: 1,
    seriesTitle: 'Weird Show',
  }),
};
// Synced series items (issue #278): the series-level TMDB ids live HERE —
// the 'Broken Match' item anchors the repair of the wrong-id series row.
await seedItem(tvLibrary.id, 'series-1', 'Existing Show (2019)', 'series', {
  providerIds: { Tmdb: '424242' },
});
await seedItem(tvLibrary.id, 'series-2', 'Broken Match (2020)', 'series', {
  providerIds: { Tmdb: '555555' },
});
await seedItem(tvLibrary.id, 'series-3', 'Manual Match (2021)', 'series', {
  providerIds: { Tmdb: '666666' },
});

pass(`seeded 7 TV episodes + 2 non-TV items + 3 series rows + 3 series items`);

const tvItemIds = new Set([
  items.pilot,
  items.second,
  items.multi,
  items.partial,
  items.mystery,
  items.broken,
  items.ghost,
]);

// ------------------------------------------------------------- import run 1
step('import run 1');
const store = createTvImportStore(db);
const run1 = await runTvImport(store);
console.log(JSON.stringify(run1, null, 2));

checkEqual('only TV-library episodes were scanned', run1.itemsScanned, 7);
checkEqual('provider-id and title attribution matched the existing series', run1.seriesMatched, 3);
checkEqual('the unmatched show was created', run1.seriesCreated, 1);
checkEqual('the episode-level series id was repaired', run1.seriesIdRepaired, 1);
checkEqual('episode rows written (multi-episode expanded)', run1.episodesWritten, 5);
checkEqual('scene-named files graded on write (#110)', run1.episodesGraded, 4);
const unparsed = new Map(run1.unparsed.map((entry) => [entry.itemId, entry.reason]));
check('mystery file reported as no_numbering', unparsed.get(items.mystery) === 'no_numbering', `got ${String(unparsed.get(items.mystery))}`);
check('file-less item reported as no_file', unparsed.get(items.ghost) === 'no_file', `got ${String(unparsed.get(items.ghost))}`);
check('broken file reported as no_numbering', unparsed.get(items.broken) === 'no_numbering', `got ${String(unparsed.get(items.broken))}`);
checkEqual('nothing else was reported', unparsed.size, 3);
checkEqual('parse success rate', run1.parseSuccessRate, 0.571);

// ------------------------------------------------------------ assert rows 1
step('asserting imported rows');
const series = await db.select().from(schema.tvSeries);
checkEqual('exactly four series exist (pre-existing + broken + manual + created)', series.length, 4);
const existingRow = series.find((row) => row.title === 'Existing Show (2019)');
const createdRow = series.find((row) => row.title === 'Brand New Show (2023)');
const brokenRow = series.find((row) => row.title === 'Broken Match (2020)');
check('pre-existing series kept its TMDB id', existingRow?.tmdbId === 424242, `got ${String(existingRow?.tmdbId)}`);
check('created series has no TMDB id', createdRow !== undefined && createdRow.tmdbId === null);
check('the broken series was repaired to the series-level id', brokenRow?.tmdbId === 555555, `got ${String(brokenRow?.tmdbId)}`);
check('the wrong show\'s metadata was reset with it', brokenRow?.overview === null);
const manualRow = series.find((row) => row.title === 'Manual Match (2021)');
check('a manual match was left alone', manualRow?.tmdbId === 777777, `got ${String(manualRow?.tmdbId)}`);
check(
  'no series was created for unparseable or non-TV items',
  !series.some(
    (row) => row.title === 'Mystery Collection' || row.title === 'Ghost Show' || row.title === 'Weird Show',
  ),
);

const seasons = await db.select().from(schema.tvSeasons);
checkEqual('three seasons exist', seasons.length, 3);
const existingSeason = seasons.find((row) => row.seriesId === existingSeries.id);
const createdSeason = seasons.find((row) => createdRow !== undefined && row.seriesId === createdRow.id);
check('season 1 hangs off the existing series', existingSeason?.seasonNumber === 1);
check('season 2 hangs off the created series', createdSeason?.seasonNumber === 2);

const episodes = await db.select().from(schema.tvEpisodes);
checkEqual('five episode rows (multi-episode expanded, non-TV excluded, wrong-show row purged)', episodes.length, 5);
const episodesByKey = new Map(episodes.map((row) => [`${row.seasonId}:${row.episodeNumber}`, row]));
const pilotRow = existingSeason ? episodesByKey.get(`${existingSeason.id}:1`) : undefined;
const secondRow = existingSeason ? episodesByKey.get(`${existingSeason.id}:2`) : undefined;
const multiRow3 = createdSeason ? episodesByKey.get(`${createdSeason.id}:3`) : undefined;
const multiRow4 = createdSeason ? episodesByKey.get(`${createdSeason.id}:4`) : undefined;
const partialRow = createdSeason ? episodesByKey.get(`${createdSeason.id}:5`) : undefined;
check('walker-numbered episode linked to its item and file', pilotRow?.mediaItemId === items.pilot && pilotRow?.filePath === '/tv/Existing Show (2019)/Season 01/Existing Show S01E01.1080p.WEB-DL.mkv');
check('second episode landed beside it', secondRow?.mediaItemId === items.second);
check(
  'both multi-episode rows link to the single file item',
  multiRow3?.mediaItemId === items.multi && multiRow4?.mediaItemId === items.multi,
);
check('episode titles come from the media item', pilotRow?.title === 'Pilot');
check(
  'no episode points at a non-TV item',
  episodes.every((row) => tvItemIds.has(row.mediaItemId)),
);

// --------------------------------------------- quality grading (issue #110)
step('asserting graded quality (#110)');
checkQuality(
  'scene-named pilot graded 1080p/web from filename',
  pilotRow?.quality,
  { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
);
checkQuality(
  'HDTV-named episode graded 720p/hdtv',
  secondRow?.quality,
  { resolution: '720p', source: 'hdtv', gradedFrom: 'filename' },
);
checkQuality(
  'multi-episode file graded row 3 of its pair 480p/dvd',
  multiRow3?.quality,
  { resolution: '480p', source: 'dvd', gradedFrom: 'filename' },
);
checkQuality(
  'multi-episode file graded row 4 of its pair 480p/dvd',
  multiRow4?.quality,
  { resolution: '480p', source: 'dvd', gradedFrom: 'filename' },
);
checkEqual(
  'one-sided quality tokens stay ungraded — never guessed',
  partialRow?.quality ?? null,
  null,
);

// ------------------------------------------------------------- import run 2
step('import run 2 (idempotency)');
const run2 = await runTvImport(store);
console.log(JSON.stringify(run2, null, 2));
checkEqual('nothing was created the second time', run2.seriesCreated, 0);
checkEqual('every attributable item matched its series', run2.seriesMatched, 4);
checkEqual('the repair settled', run2.seriesIdRepaired, 0);
checkEqual('the same five episode rows were upserted', run2.episodesWritten, 5);
checkEqual('the same rows re-graded', run2.episodesGraded, 4);
checkEqual('same items scanned', run2.itemsScanned, 7);
checkEqual('same parse success rate', run2.parseSuccessRate, 0.571);
const seriesAfter = await db.select().from(schema.tvSeries);
const seasonsAfter = await db.select().from(schema.tvSeasons);
const episodesAfter = await db.select().from(schema.tvEpisodes);
checkEqual('series count unchanged', seriesAfter.length, 4);
checkEqual('season count unchanged', seasonsAfter.length, 3);
checkEqual('episode count unchanged', episodesAfter.length, 5);

// ------------------------------------------------------- re-grade sweep
step('re-grade sweep after wiping stored quality (#110)');
await db.update(schema.tvEpisodes).set({ quality: null });
const regrade1 = await runTvRegrade(createTvRegradeStore(db));
console.log(JSON.stringify(regrade1, null, 2));
checkEqual('every row with a file was scanned', regrade1.episodesScanned, 5);
checkEqual('the four gradeable rows were restored', regrade1.episodesUpdated, 4);
checkEqual('the one-sided file stayed unparseable', regrade1.unparseable, 1);
const regraded = await db.select().from(schema.tvEpisodes);
const regradedByKey = new Map(regraded.map((row) => [`${row.seasonId}:${row.episodeNumber}`, row]));
checkQuality(
  'pilot quality restored from its filename',
  regradedByKey.get(`${existingSeason.id}:1`)?.quality,
  { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
);
checkQuality(
  'multi-episode row 3 restored',
  regradedByKey.get(`${createdSeason.id}:3`)?.quality,
  { resolution: '480p', source: 'dvd', gradedFrom: 'filename' },
);
checkQuality(
  'multi-episode row 4 restored',
  regradedByKey.get(`${createdSeason.id}:4`)?.quality,
  { resolution: '480p', source: 'dvd', gradedFrom: 'filename' },
);
checkEqual(
  'one-sided file still null after re-grade — never guessed',
  regradedByKey.get(`${createdSeason.id}:5`)?.quality ?? null,
  null,
);
const regrade2 = await runTvRegrade(createTvRegradeStore(db));
checkEqual('re-grade is idempotent', regrade2.episodesUpdated, 0);

// ---------------------------------- filename series attribution (issue #98)
step('filename→series attribution opt-in (#98)');
// A loose item: the media server reported the file but no parent series —
// the Abbott Elementary shape from #25 live verification.
const looseItem = await seedItem(tvLibrary.id, 'ep-9', 'Loose Pilot', 'episode', {
  filePath: '/tv/Abbott Elementary - S01E01 - Pilot WEBDL-1080p.mkv',
});

// Default (off): the loose item is reported, never guessed.
const runNoOptIn = await runTvImport(store);
const looseEntry = runNoOptIn.unparsed.find((entry) => entry.itemId === looseItem);
check(
  'loose item stays no_series without the opt-in',
  looseEntry?.reason === 'no_series',
  `got ${JSON.stringify(looseEntry)}`,
);

// Opt-in on: the filename prefix before S01E01 attributes the series.
const runOptIn = await runTvImport(store, { filenameSeriesAttribution: true });
console.log(JSON.stringify(runOptIn, null, 2));
checkEqual('the derived series was created once', runOptIn.seriesCreated, 1);
checkEqual(
  'exactly the loose item came from the filename fallback',
  runOptIn.seriesAttributedFromFilename,
  1,
);
checkEqual(
  'nothing stayed unparsed once attribution kicked in',
  runOptIn.unparsed.filter((entry) => entry.itemId === looseItem).length,
  0,
);

const abbottSeries = (await db.select().from(schema.tvSeries))
  .find((row) => row.title === 'Abbott Elementary');
check('the series was created under the extracted title', abbottSeries !== undefined);
check('the derived series has no TMDB id yet (#107 can adopt one)', abbottSeries?.tmdbId === null);
const abbottSeason = abbottSeries
  ? (await db
      .select()
      .from(schema.tvSeasons))
      .find((row) => row.seriesId === abbottSeries.id)
  : undefined;
check('season 1 hangs off the derived series', abbottSeason?.seasonNumber === 1);
const abbottEpisode = abbottSeason
  ? (await db
      .select()
      .from(schema.tvEpisodes))
      .find(
        (row) =>
          row.seasonId === abbottSeason.id &&
          row.episodeNumber === '1' &&
          row.mediaItemId === looseItem,
      )
  : undefined;
check('the loose episode row links to its file item', abbottEpisode !== undefined);
checkQuality(
  'the loose file graded from its scene-style quality tokens',
  abbottEpisode?.quality,
  { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
);

// Idempotency: a second opt-in run matches, never duplicates.
const runOptIn2 = await runTvImport(store, { filenameSeriesAttribution: true });
checkEqual('the derived series was not created twice', runOptIn2.seriesCreated, 0);
checkEqual(
  'the loose item still counts as filename-attributed',
  runOptIn2.seriesAttributedFromFilename,
  1,
);

// ------------------------------------------ multi-episode files (issue #285)
step('multi-episode files (#285)');
const rangeDetails = {
  filePath: '/tv/Range Show/Range Show S01E01-E03.480p.DVD.mkv',
  seasonNumber: 1,
  episodeNumber: 1,
  episodeNumberEnd: 3,
  seriesTitle: 'Range Show',
};
const rangeItem = await seedItem(tvLibrary.id, 'ep-10', 'Range Pilot', 'episode', rangeDetails);
const ownItem = await seedItem(tvLibrary.id, 'ep-11', 'Own Second', 'episode', {
  filePath: '/tv/Range Show/Range Show S01E02.1080p.WEB-DL.mkv',
  seasonNumber: 1,
  episodeNumber: 2,
  seriesTitle: 'Range Show',
});

// A wrong match (#278) whose provider-created episode 2 is still linked to
// a file that only holds episode 1: the link must go before the repair.
const [staleSeries] = await db
  .insert(schema.tvSeries)
  .values({ title: 'Stale Match (2022)', tmdbId: 888888 })
  .returning({ id: schema.tvSeries.id });
const [staleSeason] = await db
  .insert(schema.tvSeasons)
  .values({ seriesId: staleSeries.id, seasonNumber: 1 })
  .returning({ id: schema.tvSeasons.id });
const staleItem = await seedItem(tvLibrary.id, 'ep-12', 'Stale Pilot', 'episode', {
  filePath: '/tv/Stale Match (2022)/Stale Match S01E01.mkv',
  seasonNumber: 1,
  episodeNumber: 1,
  seriesTitle: 'Stale Match (2022)',
  providerIds: { Tmdb: '888888' },
});
await seedItem(tvLibrary.id, 'series-4', 'Stale Match (2022)', 'series', {
  providerIds: { Tmdb: '444444' },
});
await db.insert(schema.tvEpisodes).values({
  seasonId: staleSeason.id,
  episodeNumber: '2',
  title: 'Episode of the wrong show',
  providerCreated: true,
  mediaItemId: staleItem,
  filePath: '/tv/Stale Match (2022)/Stale Match S01E01.mkv',
});

async function episodesOf(title) {
  const rows = await db
    .select({ episode: schema.tvEpisodes, seriesTitle: schema.tvSeries.title })
    .from(schema.tvEpisodes)
    .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
    .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id));
  return new Map(
    rows
      .filter((row) => row.seriesTitle === title)
      .map((row) => [row.episode.episodeNumber, row.episode]),
  );
}

const runRange = await runTvImport(store);
checkEqual('only the stale link was cleared', runRange.episodesUnlinked, 1);
checkEqual('the stale match was repaired', runRange.seriesIdRepaired, 1);
checkEqual(
  "the wrong show's episode was purged, not left without a file",
  [...(await episodesOf('Stale Match (2022)')).keys()],
  ['1'],
);
const ranged = await episodesOf('Range Show');
check(
  'the range fills the episodes without a file of their own',
  ranged.get('1')?.mediaItemId === rangeItem && ranged.get('3')?.mediaItemId === rangeItem,
);
check('the episode with its own file keeps it', ranged.get('2')?.mediaItemId === ownItem);
checkQuality('and that file\'s quality', ranged.get('2')?.quality, {
  resolution: '1080p',
  source: 'web',
  gradedFrom: 'filename',
});
checkEqual(
  'only the first episode takes the item title',
  ['1', '2', '3'].map((number) => ranged.get(number)?.title ?? null),
  ['Range Pilot', 'Own Second', null],
);

// A title from the metadata refresh survives the next import, and a range
// corrected in the media server lets go of the episodes it dropped.
await db
  .update(schema.tvEpisodes)
  .set({ title: 'From TMDB' })
  .where(eq(schema.tvEpisodes.id, ranged.get('3').id));
const runKeep = await runTvImport(store);
checkEqual('an unchanged library clears nothing', runKeep.episodesUnlinked, 0);
checkEqual('a stored title is kept', (await episodesOf('Range Show')).get('3')?.title, 'From TMDB');

await db
  .update(schema.mediaItems)
  .set({ details: { ...rangeDetails, episodeNumberEnd: undefined } })
  .where(eq(schema.mediaItems.id, rangeItem));
const runCorrected = await runTvImport(store);
checkEqual('the corrected range cleared one episode', runCorrected.episodesUnlinked, 1);
const dropped = (await episodesOf('Range Show')).get('3');
check(
  'the dropped episode is missing again',
  dropped !== undefined &&
    dropped.mediaItemId === null &&
    dropped.filePath === null &&
    dropped.quality === null,
);

cleanup();
console.log('\nverify:import: PASSED — TV import + quality grading verified against a real Postgres 18.');
process.exit(0);