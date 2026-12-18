#!/usr/bin/env node
// tv-series-e2e.mjs — repeatable real-environment verification of the
// series-library + management API (issue #123).
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, seeds quality profiles and series/seasons/episodes
// directly (no media server needed — these surfaces read tracked TV rows),
// then exercises the same stores/services the routes use and asserts:
//   - the module series store lists every series with its profile join,
//     stats (total/aired/withFile) and the representative best quality
//     (#124), ordered by title, DTO-parses cleanly,
//   - the detail tree orders episodes numerically ("2" before "10"), groups
//     by season, derives hasFile and reports malformed quality as null
//     (parse-never-guess, #112's rule),
//   - the admin service toggles monitored and runs the manual identify with
//     conflict checks: idempotent same-id, 409 already_matched for a
//     different id, 409 tmdb_id_conflict when another series holds it,
//   - the refresh job backfills the series-level metadata columns for
//     matched series — idempotent, never erasing with nulls, and never
//     touching the series title — and the read path then serves them.
// The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:series

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-tv-series-e2e';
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
  console.error(`\nverify:series: FAILED: ${message}`);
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

async function expectServiceError(label, promise, status, code) {
  try {
    await promise;
  } catch (error) {
    check(
      label,
      error.status === status && error.code === code,
      `expected ${status}/${code}, got ${error.status}/${error.code}`,
    );
    return;
  }
  fail(`${label} — expected ${status}/${code}, but the call resolved`);
}

// ---------------------------------------------------------------- preflight
step('preflight');
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  fail('docker daemon not reachable');
}
for (const artifact of [
  'packages/db/dist/index.js',
  'modules/tv/dist/index.js',
  'apps/server/dist/tv-series/service.js',
]) {
  try {
    await access(join(repoRoot, artifact));
  } catch {
    fail(`missing built workspace artifact ${artifact} — run \`npm run build\` first`);
  }
}
spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
pass('docker reachable, workspaces built, previous run cleaned');

// Loaded only after the artifact check above, so an unbuilt workspace fails
// with the friendly message instead of a module-resolution stack trace.
const { createDb, runMigrations, schema } = await import('@mediarr/db');
const {
  TV_SERIES_DETAIL_DTO,
  TV_SERIES_LIST_RESPONSE_DTO,
} = await import('@mediarr/shared');
const {
  createTvSeriesStore,
  createTvRefreshStore,
  runTvMetadataRefresh,
  toSeriesDetailDto,
  toSeriesListItemDto,
} = await import('@mediarr/module-tv');
const { createTvSeriesAdminStore } = await import('../apps/server/dist/tv-series/store.js');
const { createTvSeriesService } = await import('../apps/server/dist/tv-series/service.js');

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
    // '-e' and KEY=*** must be separate argv entries: combined into one
    // argument, docker parses the value with its leading space and the env
    // key ends up as " POSTGRES_PASSWORD", which postgres ignores.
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
step('seeding quality profiles and series/seasons/episodes');
const MS_PER_DAY = 86_400_000;
const now = new Date();
const aired = (daysAgo) => new Date(now.getTime() - daysAgo * MS_PER_DAY);
const unaired = new Date(now.getTime() + 30 * MS_PER_DAY);

async function seedSeries(title, fields) {
  const [series] = await db
    .insert(schema.tvSeries)
    .values({ title, ...fields })
    .returning({ id: schema.tvSeries.id });
  return series.id;
}

async function seedSeason(seriesId, seasonNumber) {
  const [season] = await db
    .insert(schema.tvSeasons)
    .values({ seriesId, seasonNumber })
    .returning({ id: schema.tvSeasons.id });
  return season.id;
}

async function seedEpisode(seasonId, episodeNumber, fields) {
  await db.insert(schema.tvEpisodes).values({ seasonId, episodeNumber, ...fields });
}

const [hdProfile] = await db
  .insert(schema.qualityProfiles)
  .values({
    module: 'tv',
    name: 'HD',
    qualities: [{ resolution: '1080p', source: 'web' }],
    upgradeAllowed: false,
  })
  .returning({ id: schema.qualityProfiles.id });

// The stats subject: 5 episodes — 4 aired, 3 with files; two seasons.
const trackedId = await seedSeries('Backfill Show', {
  tmdbId: 4245,
  overview: 'Tracked from the media server.',
  path: '/tv/Backfill Show',
  qualityProfileId: hdProfile.id,
});
const trackedS1 = await seedSeason(trackedId, 1);
const trackedS2 = await seedSeason(trackedId, 2);
await seedEpisode(trackedS1, '1', {
  title: 'Pilot',
  airDate: aired(30),
  filePath: '/tv/Backfill Show/Season 01/Backfill Show S01E01.mkv',
  // A graded quality as the import engine writes it (#110).
  quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
});
await seedEpisode(trackedS1, '2', {
  title: 'Aired, fileless',
  airDate: aired(23),
  // jsonb that predates/misses the TV_EPISODE_QUALITY contract — the DTO
  // must report it as ungraded (#112's parse-never-guess rule).
  quality: { oops: true },
});
await seedEpisode(trackedS1, '3', { title: 'Unaired', airDate: unaired });
await seedEpisode(trackedS1, '10', {
  title: 'Numeric order beats lexicographic',
  airDate: aired(2),
  filePath: '/tv/Backfill Show/Season 01/Backfill Show S01E10.mkv',
  // A graded quality as the import engine writes it (#110) — the
  // file-linked episode the quality pass-through check inspects.
  quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
});
await seedEpisode(trackedS2, '1', {
  title: 'Season premiere',
  airDate: aired(1),
  filePath: '/tv/Backfill Show/Season 02/Backfill Show S02E01.mkv',
  // The best graded slot among file-bearing episodes — the badge subject
  // (#124): outranks the 1080p/web files, and the fileless malformed slot
  // on S01E02 can never win it.
  quality: { resolution: '2160p', source: 'bluray', gradedFrom: 'filename' },
});

// No seasons, no profile, no provider id: the zero-stats edge.
const emptyId = await seedSeries('Empty Show', {});
// Holds provider id 97727 — the manual-identify conflict subject.
const holderId = await seedSeries('Holder Show', { tmdbId: 97727 });
// Title-only: the manual-identify subject (the #98 end state).
const titleOnlyId = await seedSeries('Identify Show', {});
// Title-only and competing for the holder's id.
const conflictId = await seedSeries('Conflict Show', {});
pass('seeded 2 profiles, 5 series, 2 seasons, 5 episodes');

// ------------------------------------------------- module series store reads
step('listSeries: profile join, stats and title ordering');
const seriesStore = createTvSeriesStore(db);
const list = await seriesStore.listSeries(now);
checkEqual(
  'every tracked series is listed, ordered by title',
  list.map((row) => row.title),
  ['Backfill Show', 'Conflict Show', 'Empty Show', 'Holder Show', 'Identify Show'],
);
const trackedRow = list.find((row) => row.id === trackedId);
checkEqual(
  'the stats count total/aired/withFile with the missing-view predicates',
  trackedRow?.stats,
  { total: 5, aired: 4, withFile: 3 },
);
checkEqual('the assigned profile name is joined onto the row', trackedRow?.qualityProfileName, 'HD');
checkEqual(
  'the representative quality is the best graded slot among file-bearing episodes (#124)',
  trackedRow?.bestQuality,
  { resolution: '2160p', source: 'bluray', gradedFrom: 'filename' },
);
const titleOnlyRow = list.find((row) => row.id === titleOnlyId);
checkEqual(
  'a title-only series reports the needs-identify state, zero stats and no badge',
  toSeriesListItemDto(titleOnlyRow),
  {
    id: titleOnlyId,
    title: 'Identify Show',
    tmdbId: null,
    monitored: true,
    qualityProfileId: null,
    qualityProfileName: null,
    posterUrl: null,
    status: null,
    network: null,
    firstAiredAt: null,
    stats: { total: 0, aired: 0, withFile: 0 },
    bestQuality: null,
  },
);
// The list DTO must parse cleanly — the web client (#124) consumes exactly
// this shape and nothing more (no overview/path on grid rows).
const listDto = TV_SERIES_LIST_RESPONSE_DTO.parse({
  series: list.map((row) => toSeriesListItemDto(row)),
});
checkEqual('the list DTO carries the stats and profile name', listDto.series[0]?.stats, {
  total: 5,
  aired: 4,
  withFile: 3,
});
const firstGridRow = listDto.series[0] ?? {};
check(
  'grid rows carry no overview/path',
  !('overview' in firstGridRow) && !('path' in firstGridRow),
);

step('getSeriesDetail: season tree, numeric order, parse-never-guess quality');
const detailRow = await seriesStore.getSeriesDetail(trackedId, now);
const detailDto = TV_SERIES_DETAIL_DTO.parse(toSeriesDetailDto(detailRow));
checkEqual(
  'seasons are ordered and episodes numerically within each',
  detailDto.seasons.map((season) => [
    season.seasonNumber,
    season.episodes.map((episode) => episode.episodeNumber),
  ]),
  [
    [1, ['1', '2', '3', '10']],
    [2, ['1']],
  ],
);
const ep10 = detailDto.seasons[0]?.episodes[3];
checkEqual('a file-linked episode reports hasFile and its graded quality', ep10, {
  episodeId: ep10?.episodeId,
  seasonNumber: 1,
  episodeNumber: '10',
  title: 'Numeric order beats lexicographic',
  airDate: aired(2).toISOString(),
  stillUrl: null,
  hasFile: true,
  quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
});
const ep2 = detailDto.seasons[0]?.episodes[1];
checkEqual('a malformed quality slot is reported as null, never guessed', ep2?.quality, null);
checkEqual(
  'the unaired episode keeps its future air date and reports no file',
  detailDto.seasons[0]?.episodes[2],
  {
    episodeId: detailDto.seasons[0]?.episodes[2]?.episodeId,
    seasonNumber: 1,
    episodeNumber: '3',
    title: 'Unaired',
    airDate: unaired.toISOString(),
    stillUrl: null,
    hasFile: false,
    quality: null,
  },
);
checkEqual('the detail carries overview/path and the same stats', [detailDto.overview, detailDto.path, detailDto.stats], [
  'Tracked from the media server.',
  '/tv/Backfill Show',
  { total: 5, aired: 4, withFile: 3 },
]);
checkEqual(
  'the detail surface applies the same best-quality rule (#124)',
  detailDto.bestQuality,
  { resolution: '2160p', source: 'bluray', gradedFrom: 'filename' },
);
checkEqual('firstAiredAt is null until the backfill runs', detailDto.firstAiredAt, null);

const emptyDetail = await seriesStore.getSeriesDetail(emptyId, now);
checkEqual('a series without seasons reports zero stats and an empty tree', [
  emptyDetail?.stats,
  toSeriesDetailDto(emptyDetail).seasons,
], [
  { total: 0, aired: 0, withFile: 0 },
  [],
]);
checkEqual('an unknown series id reports null', await seriesStore.getSeriesDetail(randomUUID(), now), null);

// ------------------------------------------------------- admin mutations
step('admin service: monitored toggle');
const adminStore = createTvSeriesAdminStore(db);
const adminService = createTvSeriesService({ store: adminStore });

checkEqual(
  'the toggle echoes the pair',
  await adminService.setSeriesMonitored(holderId, false),
  { seriesId: holderId, monitored: false },
);
checkEqual('the flag persists', (await adminStore.getSeries(holderId))?.monitored, false);
await adminService.setSeriesMonitored(holderId, true);
checkEqual('and toggles back', (await adminStore.getSeries(holderId))?.monitored, true);
await expectServiceError(
  'an unknown series is rejected with 404 series_not_found',
  adminService.setSeriesMonitored(randomUUID(), false),
  404,
  'series_not_found',
);

step('admin service: manual identify with conflict checks (#107 adoption reused)');
checkEqual(
  'a title-only series adopts a free provider id',
  await adminService.identifySeriesTmdbId(titleOnlyId, 12345),
  { seriesId: titleOnlyId, tmdbId: 12345 },
);
checkEqual('the adoption persists', (await adminStore.getSeries(titleOnlyId))?.tmdbId, 12345);
checkEqual(
  're-identifying to the same id is an idempotent no-op',
  await adminService.identifySeriesTmdbId(titleOnlyId, 12345),
  { seriesId: titleOnlyId, tmdbId: 12345 },
);
await expectServiceError(
  'a different provider id is rejected with 409 already_matched',
  adminService.identifySeriesTmdbId(titleOnlyId, 99999),
  409,
  'already_matched',
);
await expectServiceError(
  'an id held by another series is rejected with 409 tmdb_id_conflict',
  adminService.identifySeriesTmdbId(conflictId, 97727),
  409,
  'tmdb_id_conflict',
);
checkEqual('the conflict left the series title-only', (await adminStore.getSeries(conflictId))?.tmdbId, null);
await expectServiceError(
  'an unknown series is rejected with 404 series_not_found',
  adminService.identifySeriesTmdbId(randomUUID(), 12345),
  404,
  'series_not_found',
);

// ------------------------------------------------- refresh-job backfill
step('refresh job: series-metadata backfill for matched series');
const refreshStore = createTvRefreshStore(db);
const fullProvider = {
  searchSeries: async () => [],
  getSeries: async (tmdbId) => ({
    tmdbId,
    // The import engine owns the title — the backfill must never write it.
    title: 'Provider Title',
    overview: 'Provider overview.',
    posterUrl: 'https://image.invalid/poster.jpg',
    firstAiredAt: '2020-05-04',
    status: 'Returning Series',
    network: 'ABC',
    // Empty season lists keep this section focused on the series columns;
    // the episode machinery has its own verification (verify:calendar).
    seasons: [],
  }),
  getSeasonEpisodes: async () => [],
};

const firstRun = await runTvMetadataRefresh(refreshStore, fullProvider);
checkEqual(
  'every matched series backfilled in one run; the two remaining title-only series stay unmatched',
  {
    seriesMetadataUpdated: firstRun.seriesMetadataUpdated,
    seriesUnresolved: firstRun.seriesUnresolved,
    seriesFailed: firstRun.seriesFailed,
  },
  { seriesMetadataUpdated: 3, seriesUnresolved: 2, seriesFailed: 0 },
);
const backfilled = toSeriesDetailDto(await seriesStore.getSeriesDetail(trackedId, now));
checkEqual(
  'the series-level columns are populated (first air date at UTC midnight)',
  {
    overview: backfilled.overview,
    posterUrl: backfilled.posterUrl,
    status: backfilled.status,
    network: backfilled.network,
    firstAiredAt: backfilled.firstAiredAt,
  },
  {
    overview: 'Provider overview.',
    posterUrl: 'https://image.invalid/poster.jpg',
    status: 'Returning Series',
    network: 'ABC',
    firstAiredAt: new Date('2020-05-04T00:00:00.000Z').toISOString(),
  },
);
checkEqual('the series title was not overwritten', backfilled.title, 'Backfill Show');
checkEqual('the episodes were not touched', backfilled.stats, { total: 5, aired: 4, withFile: 3 });

const secondRun = await runTvMetadataRefresh(refreshStore, fullProvider);
checkEqual('a second run is idempotent (same values rewritten, nothing new)', secondRun.seriesMetadataUpdated, 3);
const stillBackfilled = toSeriesDetailDto(await seriesStore.getSeriesDetail(trackedId, now));
checkEqual('the columns hold the same values', stillBackfilled.posterUrl, 'https://image.invalid/poster.jpg');
checkEqual('and the episode stats are unchanged', stillBackfilled.stats, {
  total: 5,
  aired: 4,
  withFile: 3,
});

const nullProvider = {
  searchSeries: async () => [],
  getSeries: async (tmdbId) => ({
    tmdbId,
    title: 'Provider Title',
    overview: null,
    posterUrl: null,
    firstAiredAt: null,
    status: null,
    network: null,
    seasons: [],
  }),
  getSeasonEpisodes: async () => [],
};
const nullRun = await runTvMetadataRefresh(refreshStore, nullProvider);
checkEqual('a provider reporting nothing writes nothing (nulls never erase)', nullRun.seriesMetadataUpdated, 0);
checkEqual(
  'the previously backfilled values survive',
  toSeriesDetailDto(await seriesStore.getSeriesDetail(trackedId, now)).network,
  'ABC',
);

cleanup();
console.log(
  '\nverify:series: PASSED — series library reads, admin mutations and the metadata backfill verified against a real Postgres 18.',
);
process.exit(0);