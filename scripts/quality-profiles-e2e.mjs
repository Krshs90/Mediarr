#!/usr/bin/env node
// quality-profiles-e2e.mjs — repeatable real-environment verification of the
// shared quality-profile schema + service (issue #205; per-module origins
// #109/#37/#41/#45).
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, then exercises the same store/service/bootstrap the
// server uses and asserts:
//   - the startup bootstrap seeds each module's default "Any" profile
//     idempotently with that module's full static quality catalog,
//   - profile CRUD round-trips through the Drizzle store (jsonb qualities),
//   - name conflicts and duplicate quality entries are rejected,
//   - the default profile is protected from deletion,
//   - series assignment round-trips, and deleting an assigned profile falls
//     the series back to null via the FK's ON DELETE SET NULL,
//   - module scoping: the shared table keeps each module's rows, names and
//     defaults apart,
//   - the #205 data migration: a database parked at the pre-consolidation
//     state (0000-0017) carries its rows across 0018 with ids preserved,
//     the four assignment FKs repointed, and the old tables dropped.
// The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:quality-profiles

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-quality-profiles-e2e';
// Pinned to the major CI uses — never :latest, so reruns are reproducible.
const IMAGE = 'postgres:18-alpine';
const READY_TIMEOUT_MS = 120_000;
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const MIGRATIONS_DIR = join(repoRoot, 'packages/db/drizzle');

let db = null;
let datamigClient = null;

function step(message) {
  console.log(`\n== ${message} ==`);
}

function pass(message) {
  console.log(`   PASS: ${message}`);
}

function cleanup() {
  spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
  for (const client of [db, datamigClient]) {
    if (client !== null) {
      void client.$client.end().catch(() => undefined);
    }
  }
  db = null;
  datamigClient = null;
}

function fail(message) {
  console.error(`\nverify:quality-profiles: FAILED: ${message}`);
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
  'apps/server/dist/quality-profiles/service.js',
  'apps/server/dist/db/bootstrap.js',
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
const { sql } = await import('drizzle-orm');
const { allQualities } = await import('@mediarr/shared');
const { TV_MODULE, MOVIES_MODULE } = await import(
  '../apps/server/dist/quality-profiles/modules.js'
);
const { createQualityProfileStore } = await import('../apps/server/dist/quality-profiles/store.js');
const { createQualityProfileService } = await import(
  '../apps/server/dist/quality-profiles/service.js'
);
const { bootstrapDefaultQualityProfile } = await import('../apps/server/dist/db/bootstrap.js');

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

const silentLogger = { info: () => undefined, warn: () => undefined };
const store = createQualityProfileStore(db, 'tv');
const service = createQualityProfileService({ store, definition: TV_MODULE });

// ------------------------------------------------------- default bootstrap
step('bootstrap seeds the default "Any" profile (idempotent)');
await bootstrapDefaultQualityProfile(store, silentLogger, allQualities());
const defaults = (await service.list()).filter((profile) => profile.isDefault);
checkEqual('exactly one default profile exists', defaults.length, 1);
checkEqual('the default is named "Any"', defaults[0].name, 'Any');
checkEqual(
  'the default carries the full static catalog, best first',
  defaults[0].qualities,
  allQualities(),
);
checkEqual('the default allows upgrades', defaults[0].upgradeAllowed, true);
await bootstrapDefaultQualityProfile(store, silentLogger, allQualities());
checkEqual('a second bootstrap run does not duplicate the seed', (await service.list()).length, 1);

// ------------------------------------------------------------------- CRUD
step('profile CRUD round-trips through the Drizzle store');
const hdQualities = [
  { resolution: '1080p', source: 'bluray' },
  { resolution: '720p', source: 'web' },
];
const hd = await service.create({ name: 'HD', qualities: hdQualities, upgradeAllowed: false });
checkEqual('created profile keeps the requested order', hd.qualities, hdQualities);
checkEqual('created profile is not the default', hd.isDefault, false);
check('created profile serializes an ISO createdAt', /^\d{4}-\d{2}-\d{2}T/.test(hd.createdAt), hd.createdAt);

const updated = await service.update(hd.id, {
  name: 'HD+',
  qualities: [{ resolution: '2160p', source: 'web' }],
  upgradeAllowed: true,
});
checkEqual('update renames the profile', updated.name, 'HD+');
checkEqual('update replaces the quality allow-list', updated.qualities, [
  { resolution: '2160p', source: 'web' },
]);

await expectServiceError(
  'a duplicate name is rejected with 409 name_conflict',
  service.create({ name: 'HD+', qualities: [{ resolution: '480p', source: 'dvd' }], upgradeAllowed: true }),
  409,
  'name_conflict',
);
await expectServiceError(
  'duplicate quality pairs are rejected with 400 duplicate_quality',
  service.create({
    name: 'Dupes',
    qualities: [
      { resolution: '720p', source: 'web' },
      { resolution: '720p', source: 'web' },
    ],
    upgradeAllowed: true,
  }),
  400,
  'duplicate_quality',
);
await expectServiceError(
  'the default profile is protected from deletion',
  service.remove(defaults[0].id),
  409,
  'default_protected',
);

// -------------------------------------------------------- series assignment
step('series→profile assignment round-trips; deletion falls back to null');
const [series] = await db
  .insert(schema.tvSeries)
  .values({ title: 'Assignment Show' })
  .returning({ id: schema.tvSeries.id });

checkEqual(
  'an unassigned series has a null profile (→ default)',
  await store.getEntityQualityProfileId(series.id),
  null,
);
const assigned = await service.assignEntityProfile(series.id, hd.id);
checkEqual('assignment echoes the pair', assigned, { seriesId: series.id, profileId: hd.id });
checkEqual('the assignment persists', await store.getEntityQualityProfileId(series.id), hd.id);
await service.assignEntityProfile(series.id, null);
checkEqual('a null reset falls the series back to the default', await store.getEntityQualityProfileId(series.id), null);

await service.assignEntityProfile(series.id, hd.id);
await service.remove(hd.id);
checkEqual(
  'deleting an assigned profile nulls the series via ON DELETE SET NULL',
  await store.getEntityQualityProfileId(series.id),
  null,
);
await expectServiceError(
  'assigning an unknown profile is rejected with 400 unknown_profile',
  service.assignEntityProfile(series.id, randomUUID()),
  400,
  'unknown_profile',
);
await expectServiceError(
  'assigning to an unknown series is rejected with 404 series_not_found',
  service.assignEntityProfile(randomUUID(), defaults[0].id),
  404,
  'series_not_found',
);

// ---------------------------------------------------------- module scoping
step('module scoping: the shared quality_profiles table keeps modules apart');
const moviesStore = createQualityProfileStore(db, 'movies');
const moviesService = createQualityProfileService({ store: moviesStore, definition: MOVIES_MODULE });
await bootstrapDefaultQualityProfile(moviesStore, silentLogger, allQualities());
const moviesHd = await moviesService.create({
  name: 'HD',
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: true,
});
check('the same profile name is accepted in another module', moviesHd.name === 'HD');
const tvRows = await store.list();
const moviesRows = await moviesStore.list();
check(
  'each module lists only its own profiles',
  tvRows.length > 0 && tvRows.every((row) => row.module === 'tv')
    && moviesRows.length > 0 && moviesRows.every((row) => row.module === 'movies'),
);
check(
  'the default lookup is module-scoped',
  (await moviesStore.getDefault())?.module === 'movies',
);
await expectServiceError(
  "another module's profile id is invisible (404 not_found)",
  moviesService.update(updated.id, {
    name: 'X',
    qualities: [{ resolution: '720p', source: 'web' }],
    upgradeAllowed: true,
  }),
  404,
  'not_found',
);

// --------------------------------------------------------- data migration
step('data migration: pre-consolidation rows carry across 0018');
// A second database parked at the pre-consolidation state: apply 0000-0017
// raw (the migrator's bookkeeping would make it re-apply them), seed the
// four old tables + assignments, then apply 0018 raw and inspect the result.
execFileSync(
  'docker',
  ['exec', CONTAINER, 'psql', '-U', 'mediarr', '-c', 'CREATE DATABASE mediarr_datamig'],
  { stdio: 'ignore' },
);
datamigClient = createDb(`postgres://mediarr:${dbPassword}@127.0.0.1:${dbPort}/mediarr_datamig`);

async function applyMigrationFile(client, fileName) {
  const contents = await readFile(join(MIGRATIONS_DIR, fileName), 'utf8');
  for (const chunk of contents.split('--> statement-breakpoint')) {
    const statement = chunk.trim();
    if (statement === '') continue;
    await client.execute(sql.raw(statement));
  }
}

const migrationFiles = (await readdir(MIGRATIONS_DIR))
  .filter((name) => name.endsWith('.sql'))
  .sort();
const consolidation = migrationFiles.find((name) => name.startsWith('0018'));
if (!consolidation) {
  fail('migration 0018 not found — the consolidation migration is missing');
}
for (const name of migrationFiles.filter((it) => it < consolidation)) {
  await applyMigrationFile(datamigClient, name);
}
pass(`parked at the pre-consolidation state (${migrationFiles.filter((it) => it < consolidation).length} migrations)`);

// Fixed ids so the assertions can demand id preservation verbatim. The
// video modules carry resolution/source pairs; music/books carry formats.
const MIG = {
  tv: { any: 'a1000000-0000-4000-8000-000000000001', hd: 'a1000000-0000-4000-8000-000000000002' },
  movies: { any: 'a1000000-0000-4000-8000-000000000011', hd: 'a1000000-0000-4000-8000-000000000012' },
  music: { any: 'a1000000-0000-4000-8000-000000000021', hd: 'a1000000-0000-4000-8000-000000000022' },
  books: { any: 'a1000000-0000-4000-8000-000000000031', hd: 'a1000000-0000-4000-8000-000000000032' },
};
const ENTITY = {
  series: 'b2000000-0000-4000-8000-000000000001',
  movie: 'b2000000-0000-4000-8000-000000000002',
  artist: 'b2000000-0000-4000-8000-000000000003',
  author: 'b2000000-0000-4000-8000-000000000004',
};
const VIDEO_ROWS = `'[{"resolution":"1080p","source":"web"}]'::jsonb`;

function seedModule(table, ids, qualitiesJson) {
  return `INSERT INTO ${table} (id, name, is_default, qualities, upgrade_allowed) VALUES
    ('${ids.any}', 'Any', true, ${qualitiesJson}, true),
    ('${ids.hd}', 'HD', false, ${qualitiesJson}, false);`;
}
await datamigClient.execute(sql.raw(seedModule('tv_quality_profiles', MIG.tv, VIDEO_ROWS)));
await datamigClient.execute(sql.raw(seedModule('movie_quality_profiles', MIG.movies, VIDEO_ROWS)));
await datamigClient.execute(
  sql.raw(seedModule('music_quality_profiles', MIG.music, `'[{"format":"flac"}]'::jsonb`)),
);
await datamigClient.execute(
  sql.raw(seedModule('book_quality_profiles', MIG.books, `'[{"format":"epub"}]'::jsonb`)),
);
// One assignment per module, each pointing at its own module's HD profile —
// the four FKs 0018 must repoint.
await datamigClient.execute(sql.raw(
  `INSERT INTO tv_series (id, title, quality_profile_id) VALUES ('${ENTITY.series}', 'Legacy Show', '${MIG.tv.hd}');`,
));
await datamigClient.execute(sql.raw(
  `INSERT INTO movies (id, title, quality_profile_id) VALUES ('${ENTITY.movie}', 'Legacy Movie', '${MIG.movies.hd}');`,
));
await datamigClient.execute(sql.raw(
  `INSERT INTO music_artists (id, name, quality_profile_id) VALUES ('${ENTITY.artist}', 'Legacy Artist', '${MIG.music.hd}');`,
));
await datamigClient.execute(sql.raw(
  `INSERT INTO book_authors (id, name, quality_profile_id) VALUES ('${ENTITY.author}', 'Legacy Author', '${MIG.books.hd}');`,
));

await applyMigrationFile(datamigClient, consolidation);
pass('0018 applied over the seeded pre-consolidation state');

// postgres-js resolves queries to the row array itself.
const carried = await datamigClient.execute(sql.raw(
  'SELECT id, module, name, is_default FROM quality_profiles ORDER BY module, name;',
));
checkEqual(
  'all 8 profiles carried across, module discriminator correct',
  carried.map((row) => `${row.module}:${row.name}`),
  ['books:Any', 'books:HD', 'movies:Any', 'movies:HD', 'music:Any', 'music:HD', 'tv:Any', 'tv:HD'],
);
const expectedIds = new Set(Object.values(MIG).flatMap(Object.values));
check(
  'every carried row keeps its original id',
  carried.length === 8 && carried.every((row) => expectedIds.has(row.id)),
);
checkEqual(
  'each module kept its default flag',
  carried.filter((row) => row.is_default).map((row) => row.module),
  ['books', 'movies', 'music', 'tv'],
);

// The carried rows themselves prove uniqueness is module-scoped: four "Any"
// and four "HD" rows coexist. An in-module repeat must still fail — probed
// here, while the carried rows still exist (the HD deletion below would
// clear the collision target).
let inModuleRepeatRejected = false;
try {
  await datamigClient.execute(sql.raw(
    `INSERT INTO quality_profiles (module, name, qualities, is_default, upgrade_allowed)
     VALUES ('tv', 'HD', '[]'::jsonb, false, true);`,
  ));
} catch {
  inModuleRepeatRejected = true;
}
check('an in-module name repeat is rejected (unique(module, name))', inModuleRepeatRejected);

const [repointed] = await datamigClient.execute(sql.raw(
  `SELECT quality_profile_id FROM tv_series WHERE id = '${ENTITY.series}';`,
));
checkEqual(
  'an assignment still resolves to the copied profile',
  repointed.quality_profile_id,
  MIG.tv.hd,
);
// Deleting through the repointed FKs must null all four assignments — this
// also proves the ADD CONSTRAINTs validated against the copied rows.
await datamigClient.execute(sql.raw(`DELETE FROM quality_profiles WHERE name = 'HD';`));
const [nulled] = await datamigClient.execute(sql.raw(
  `SELECT
    (SELECT quality_profile_id FROM tv_series WHERE id = '${ENTITY.series}') AS series,
    (SELECT quality_profile_id FROM movies WHERE id = '${ENTITY.movie}') AS movie,
    (SELECT quality_profile_id FROM music_artists WHERE id = '${ENTITY.artist}') AS artist,
    (SELECT quality_profile_id FROM book_authors WHERE id = '${ENTITY.author}') AS author;`,
));
checkEqual(
  'deleting profiles nulls all four assignments via the repointed FKs',
  [nulled.series, nulled.movie, nulled.artist, nulled.author],
  [null, null, null, null],
);

const [leftover] = await datamigClient.execute(sql.raw(
  `SELECT (to_regclass('tv_quality_profiles') IS NOT NULL)
     OR (to_regclass('movie_quality_profiles') IS NOT NULL)
     OR (to_regclass('music_quality_profiles') IS NOT NULL)
     OR (to_regclass('book_quality_profiles') IS NOT NULL) AS leftover;`,
));
check('the four old tables are dropped', leftover.leftover === false);

cleanup();
console.log(
  '\nverify:quality-profiles: PASSED — shared quality-profile schema, service, assignment, module scoping and the #205 data migration verified against a real Postgres 18.',
);
process.exit(0);