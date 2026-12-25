#!/usr/bin/env node
// prune-cleanup-e2e.mjs — repeatable real-environment verification of the
// #277 fix: when synced items vanish from a library that still exists, the
// file state (file_path / quality) of the module rows linked to them is
// cleared and the link itself is nulled (FK set null), so the
// "missing"/wanted predicates pick the rows up again. Removing a whole
// library or media server must NOT do that: the files are still on disk, so
// the rows stay owned and nothing is downloaded again.
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, seeds media servers/libraries/items plus linked
// module rows in all four media modules, then exercises the three prune
// paths the server has:
//   - LibraryStore.deleteItems   (an item vanished from a full walk),
//   - LibraryStore.deleteLibrary (a section vanished; items go via cascade),
//   - MediaServerStore.remove    (a server was removed; cascades everything).
// Path A asserts the linked rows lose file_path/quality and the media-item
// link, that rows NOT linked to a pruned item keep their file state, and that
// the real wanted/calendar stores — the ones the routes use — now include the
// pruned rows. Paths B and C assert the rows lose only the link, keep their
// file state in all four modules (C), and stay out of the wanted sweeps.
// The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:prune

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-prune-cleanup-e2e';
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
  console.error(`\nverify:prune: FAILED: ${message}`);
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

// ---------------------------------------------------------------- preflight
step('preflight');
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  fail('docker daemon not reachable');
}
for (const artifact of [
  'packages/db/dist/index.js',
  'modules/tv/dist/index.js',
  'apps/server/dist/libraries/store.js',
  'apps/server/dist/media-servers/store.js',
  'apps/server/dist/movie-wanted/store.js',
  'apps/server/dist/music-wanted/store.js',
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
const { eq } = await import('drizzle-orm');
const { createDb, runMigrations, schema } = await import('@mediarr/db');
const { createLibraryStore } = await import('../apps/server/dist/libraries/store.js');
const { createMediaServerStore } = await import('../apps/server/dist/media-servers/store.js');
const { createMovieWantedStore } = await import('../apps/server/dist/movie-wanted/store.js');
const { createMusicWantedStore } = await import('../apps/server/dist/music-wanted/store.js');
const { createTvCalendarStore } = await import('@mediarr/module-tv');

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

// ------------------------------------------------------------------- seed
step('seeding servers/libraries/items + linked module rows');
const MS_PER_DAY = 86_400_000;
const now = Date.now();
const gradedQuality = { resolution: '1080p', source: 'web', gradedFrom: 'filename' };

async function seedServer(name) {
  const [server] = await db
    .insert(schema.mediaServers)
    .values({ name, type: 'jellyfin', url: `http://${name}.test` })
    .returning({ id: schema.mediaServers.id });
  return server.id;
}

async function seedLibrary(serverId, externalId, contentType, moduleId) {
  const [library] = await db
    .insert(schema.mediaLibraries)
    .values({ mediaServerId: serverId, externalId, contentType, moduleId, name: externalId })
    .returning({ id: schema.mediaLibraries.id });
  return library.id;
}

async function seedItem(libraryId, externalId, title, contentType) {
  const [item] = await db
    .insert(schema.mediaItems)
    .values({ mediaLibraryId: libraryId, externalId, title, contentType })
    .returning({ id: schema.mediaItems.id });
  return item.id;
}

async function seedMovie(title, fields) {
  const [movie] = await db
    .insert(schema.movies)
    .values({ title, ...fields })
    .returning({ id: schema.movies.id });
  return movie.id;
}

async function movieByTitle(title) {
  const [row] = await db
    .select()
    .from(schema.movies)
    .where(eq(schema.movies.title, title))
    .limit(1);
  return row;
}

// Path A's world: one server with four module libraries.
const serverA = await seedServer('Prune Server A');
const libMovies = await seedLibrary(serverA, 'movies', 'movie', 'movies');
const libShows = await seedLibrary(serverA, 'shows', 'show', 'tv');
const libMusic = await seedLibrary(serverA, 'music', 'artist', 'music');
const libBooks = await seedLibrary(serverA, 'books', 'book', 'books');

const itemHeat = await seedItem(libMovies, 'heat-1', 'Heat', 'movie');
const itemGone = await seedItem(libMovies, 'gone-1', 'Gone', 'movie');
const heatId = await seedMovie('Heat', {
  filePath: '/movies/Heat (1995)/Heat (1995).mkv',
  quality: gradedQuality,
  mediaItemId: itemHeat,
});
const goneId = await seedMovie('Gone', {
  filePath: '/movies/Gone (2000)/Gone (2000).mkv',
  quality: gradedQuality,
  mediaItemId: itemGone,
});
// The regression guard: a row with a file but no item link must survive
// every prune untouched (it is "on disk, untracked", not "missing").
const unlinkedId = await seedMovie('Unlinked', {
  filePath: '/movies/Unlinked (2010)/Unlinked (2010).mkv',
  mediaItemId: null,
});

const itemEp = await seedItem(libShows, 'ep-1', 'Prune Show S01E01', 'episode');
const [series] = await db
  .insert(schema.tvSeries)
  .values({ title: 'Prune Show' })
  .returning({ id: schema.tvSeries.id });
const [season] = await db
  .insert(schema.tvSeasons)
  .values({ seriesId: series.id, seasonNumber: 1 })
  .returning({ id: schema.tvSeasons.id });
const [episode] = await db
  .insert(schema.tvEpisodes)
  .values({
    seasonId: season.id,
    episodeNumber: '1',
    title: 'The pruned episode',
    // Aired in the past so the calendar's missing predicate can see it.
    airDate: new Date(now - 5 * MS_PER_DAY),
    filePath: '/tv/Prune Show/Season 01/Prune Show S01E01.mkv',
    quality: gradedQuality,
    mediaItemId: itemEp,
  })
  .returning({ id: schema.tvEpisodes.id });

const itemArtist = await seedItem(libMusic, 'artist-1', 'Prune Artist', 'musicartist');
const itemAlbum = await seedItem(libMusic, 'album-1', 'Prune Album', 'musicalbum');
const itemTrack = await seedItem(libMusic, 'track-1', '01 Pruned Track', 'audio');
const [artist] = await db
  .insert(schema.musicArtists)
  .values({ name: 'Prune Artist', mediaItemId: itemArtist })
  .returning({ id: schema.musicArtists.id });
const [album] = await db
  .insert(schema.musicAlbums)
  .values({
    artistId: artist.id,
    title: 'Prune Album',
    mediaItemId: itemAlbum,
    quality: { format: 'FLAC' },
  })
  .returning({ id: schema.musicAlbums.id });
const [track] = await db
  .insert(schema.musicTracks)
  .values({
    albumId: album.id,
    discNumber: 1,
    trackNumber: 1,
    title: '01 Pruned Track',
    filePath: '/music/Prune Artist/Prune Album/01 - Pruned Track.flac',
    quality: { format: 'FLAC' },
    mediaItemId: itemTrack,
  })
  .returning({ id: schema.musicTracks.id });

const itemEdition = await seedItem(libBooks, 'ed-1', 'Prune Book', 'book');
const [author] = await db
  .insert(schema.bookAuthors)
  .values({ name: 'Prune Author' })
  .returning({ id: schema.bookAuthors.id });
const [book] = await db
  .insert(schema.bookBooks)
  .values({ authorId: author.id, title: 'Prune Book' })
  .returning({ id: schema.bookBooks.id });
const [edition] = await db
  .insert(schema.bookEditions)
  .values({
    bookId: book.id,
    filePath: '/books/Prune Author/Prune Book.epub',
    quality: { format: 'epub' },
    mediaItemId: itemEdition,
  })
  .returning({ id: schema.bookEditions.id });
pass('seeded 4 libraries, 8 items and linked rows in all four modules');

// ------------------------------------------------- path A: deleteItems
step('path A — deleteItems prunes vanished items and clears file state');
const libraryStore = createLibraryStore(db);
const prunedCount =
  (await libraryStore.deleteItems(libMovies, ['gone-1'])) +
  (await libraryStore.deleteItems(libShows, ['ep-1'])) +
  (await libraryStore.deleteItems(libMusic, ['artist-1', 'album-1', 'track-1'])) +
  (await libraryStore.deleteItems(libBooks, ['ed-1']));
checkEqual('all six vanished items were deleted', prunedCount, 6);

const gone = await movieByTitle('Gone');
checkEqual('the pruned movie lost its file path', gone?.filePath, null);
checkEqual('the pruned movie lost its quality', gone?.quality, null);
checkEqual('the pruned movie lost its media-item link', gone?.mediaItemId, null);

const heat = await movieByTitle('Heat');
checkEqual(
  'the movie whose item survived keeps its file path',
  heat?.filePath,
  '/movies/Heat (1995)/Heat (1995).mkv',
);
checkEqual('the surviving movie keeps its link', heat?.mediaItemId, itemHeat);

const unlinked = await movieByTitle('Unlinked');
checkEqual(
  'a file-but-unlinked row keeps its file path (regression guard)',
  unlinked?.filePath,
  '/movies/Unlinked (2010)/Unlinked (2010).mkv',
);

const [prunedEpisode] = await db
  .select()
  .from(schema.tvEpisodes)
  .where(eq(schema.tvEpisodes.id, episode.id))
  .limit(1);
checkEqual('the pruned episode lost its file path', prunedEpisode?.filePath, null);
checkEqual('the pruned episode lost its link', prunedEpisode?.mediaItemId, null);

const [prunedTrack] = await db
  .select()
  .from(schema.musicTracks)
  .where(eq(schema.musicTracks.id, track.id))
  .limit(1);
checkEqual('the pruned track lost its file path', prunedTrack?.filePath, null);

const [prunedAlbum] = await db
  .select()
  .from(schema.musicAlbums)
  .where(eq(schema.musicAlbums.id, album.id))
  .limit(1);
checkEqual('the pruned album lost its quality', prunedAlbum?.quality, null);
checkEqual('the pruned album lost its link', prunedAlbum?.mediaItemId, null);

const [prunedArtist] = await db
  .select()
  .from(schema.musicArtists)
  .where(eq(schema.musicArtists.id, artist.id))
  .limit(1);
checkEqual('the pruned artist lost its link', prunedArtist?.mediaItemId, null);

const [prunedEdition] = await db
  .select()
  .from(schema.bookEditions)
  .where(eq(schema.bookEditions.id, edition.id))
  .limit(1);
checkEqual('the pruned edition lost its file path', prunedEdition?.filePath, null);
checkEqual('the pruned edition lost its link', prunedEdition?.mediaItemId, null);

const survivingItems = await db
  .select({ externalId: schema.mediaItems.externalId })
  .from(schema.mediaItems)
  .where(eq(schema.mediaItems.mediaLibraryId, libMovies));
checkEqual('only the surviving item remains in the movies library', survivingItems, [
  { externalId: 'heat-1' },
]);

step('path A — the wanted/calendar predicates pick the pruned rows up');
const movieWanted = createMovieWantedStore(db);
const wantedMovies = await movieWanted.listWanted(new Date(now), 40, new Set());
check(
  'the pruned movie is wanted again',
  wantedMovies.some((row) => row.movieId === goneId),
);
check(
  'the movie with a surviving item is not wanted',
  !wantedMovies.some((row) => row.movieId === heatId),
);
check(
  'the untracked-but-on-disk movie is not wanted',
  !wantedMovies.some((row) => row.movieId === unlinkedId),
);

const musicWanted = createMusicWantedStore(db);
const wantedAlbums = await musicWanted.listWanted(new Date(now), 40, new Set());
check(
  'the album whose track lost its file is wanted again',
  wantedAlbums.some((row) => row.albumId === album.id),
);

const calendarStore = createTvCalendarStore(db);
const missingEpisodes = await calendarStore.listMissingEpisodes(new Date(now));
check(
  'the pruned episode shows up as missing',
  missingEpisodes.some((row) => row.episodeId === episode.id),
);

// ------------------------------------------------- path B: deleteLibrary
step('path B — deleteLibrary cascades the items but keeps the rows owned');
const serverB = await seedServer('Prune Server B');
const libB = await seedLibrary(serverB, 'movies-b', 'movie', 'movies');
const itemB = await seedItem(libB, 'libgone-1', 'Lib Gone', 'movie');
const libGoneId = await seedMovie('Lib Gone', {
  filePath: '/movies/Lib Gone (2020)/Lib Gone (2020).mkv',
  quality: gradedQuality,
  mediaItemId: itemB,
});
check('deleteLibrary reports the removal', await libraryStore.deleteLibrary(libB) === true);
const libGone = await movieByTitle('Lib Gone');
checkEqual(
  'the movie keeps its file path',
  libGone?.filePath,
  '/movies/Lib Gone (2020)/Lib Gone (2020).mkv',
);
check('the movie keeps its quality', libGone?.quality !== null);
checkEqual('the movie lost its media-item link', libGone?.mediaItemId, null);
const wantedAfterB = await movieWanted.listWanted(new Date(now), 40, new Set());
check(
  'the movie is not wanted after its library went away',
  !wantedAfterB.some((row) => row.movieId === libGoneId),
);
const itemsB = await db
  .select({ id: schema.mediaItems.id })
  .from(schema.mediaItems)
  .where(eq(schema.mediaItems.mediaLibraryId, libB));
checkEqual('the library cascade deleted its items', itemsB, []);

// ------------------------------------------------ path C: server remove
step('path C — removing a media server cascades but keeps the rows owned');
const serverC = await seedServer('Prune Server C');
const libC = await seedLibrary(serverC, 'movies-c', 'movie', 'movies');
const itemC = await seedItem(libC, 'srvgone-1', 'Srv Gone', 'movie');
const srvGoneId = await seedMovie('Srv Gone', {
  filePath: '/movies/Srv Gone (2021)/Srv Gone (2021).mkv',
  quality: gradedQuality,
  mediaItemId: itemC,
});
const libShowsC = await seedLibrary(serverC, 'shows-c', 'show', 'tv');
const libMusicC = await seedLibrary(serverC, 'music-c', 'artist', 'music');
const libBooksC = await seedLibrary(serverC, 'books-c', 'book', 'books');
// Path A left these rows unlinked and fileless; give them a file again.
const ownedAgain = async (table, id, libraryId, externalId, contentType, values) => {
  const mediaItemId = await seedItem(libraryId, externalId, externalId, contentType);
  await db.update(table).set({ ...values, mediaItemId }).where(eq(table.id, id));
};
await ownedAgain(schema.tvEpisodes, episode.id, libShowsC, 'ep-c', 'episode', {
  filePath: '/tv/owned.mkv',
  quality: gradedQuality,
});
await ownedAgain(schema.musicTracks, track.id, libMusicC, 'track-c', 'audio', {
  filePath: '/music/owned.flac',
  quality: { format: 'FLAC' },
});
await ownedAgain(schema.musicAlbums, album.id, libMusicC, 'album-c', 'musicalbum', {
  quality: { format: 'FLAC' },
});
await ownedAgain(schema.bookEditions, edition.id, libBooksC, 'ed-c', 'book', {
  filePath: '/books/owned.epub',
  quality: { format: 'epub' },
});
const mediaServerStore = createMediaServerStore(db);
check('remove reports the deletion', await mediaServerStore.remove(serverC) === true);
const srvGone = await movieByTitle('Srv Gone');
checkEqual(
  'the movie keeps its file path',
  srvGone?.filePath,
  '/movies/Srv Gone (2021)/Srv Gone (2021).mkv',
);
check('the movie keeps its quality', srvGone?.quality !== null);
checkEqual('the movie lost its media-item link', srvGone?.mediaItemId, null);
for (const [label, table, id, filePath] of [
  ['episode', schema.tvEpisodes, episode.id, '/tv/owned.mkv'],
  ['track', schema.musicTracks, track.id, '/music/owned.flac'],
  ['edition', schema.bookEditions, edition.id, '/books/owned.epub'],
]) {
  const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
  checkEqual(`the ${label} keeps its file path`, row?.filePath, filePath);
  check(`the ${label} keeps its quality`, row?.quality !== null);
  checkEqual(`the ${label} lost its media-item link`, row?.mediaItemId, null);
}
const [ownedAlbum] = await db
  .select()
  .from(schema.musicAlbums)
  .where(eq(schema.musicAlbums.id, album.id))
  .limit(1);
check('the album keeps its quality', ownedAlbum?.quality !== null);
checkEqual('the album lost its media-item link', ownedAlbum?.mediaItemId, null);
const wantedAfterC = await movieWanted.listWanted(new Date(now), 40, new Set());
check(
  'the movie is not wanted after its server was removed',
  !wantedAfterC.some((row) => row.movieId === srvGoneId),
);
const wantedAlbumsAfterC = await musicWanted.listWanted(new Date(now), 40, new Set());
check(
  'the album is not wanted after its server was removed',
  !wantedAlbumsAfterC.some((row) => row.albumId === album.id),
);
const missingAfterC = await calendarStore.listMissingEpisodes(new Date(now));
check(
  'the episode is not missing after its server was removed',
  !missingAfterC.some((row) => row.episodeId === episode.id),
);
const libsC = await db
  .select({ id: schema.mediaLibraries.id })
  .from(schema.mediaLibraries)
  .where(eq(schema.mediaLibraries.mediaServerId, serverC));
checkEqual('the server cascade deleted its libraries', libsC, []);
const serversC = await db
  .select({ id: schema.mediaServers.id })
  .from(schema.mediaServers)
  .where(eq(schema.mediaServers.id, serverC));
checkEqual('the server row is gone', serversC, []);

cleanup();
console.log(
  '\nverify:prune: PASSED — vanished items count as missing, removed libraries/servers keep theirs owned (real Postgres 18).',
);
process.exit(0);