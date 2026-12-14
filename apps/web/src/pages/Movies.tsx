import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { MovieDto, MovieLibraryItemDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { needsIdentifyLabel, posterInitial, qualityBadgeText } from '../lib/media-helpers';

/**
 * Movie page (issue #38): the tracked library renders as the same Seerr-style
 * grid the TV page uses (#124), and the wanted view (#37) — missing files
 * plus upgrade candidates — stays reachable behind the toggle. Cards link to
 * the /movies/:id detail route, which carries the management flows.
 */

type MoviesView = 'library' | 'wanted';

export default function Movies() {
  const [view, setView] = useState<MoviesView>('library');

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Movies</h1>
          <p className="text-sm text-zinc-400">
            {view === 'library'
              ? 'Your tracked movie library'
              : 'Missing files and upgrade candidates'}
          </p>
        </div>
        <div
          className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1"
          role="group"
          aria-label="Movies view"
        >
          <button
            onClick={() => setView('library')}
            aria-pressed={view === 'library'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'library'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Library
          </button>
          <button
            onClick={() => setView('wanted')}
            aria-pressed={view === 'wanted'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'wanted'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Wanted
          </button>
        </div>
      </header>

      {view === 'library' ? <MovieLibrary /> : <WantedList />}
    </div>
  );
}

/** The movie grid (#38): one card per tracked movie. */
function MovieLibrary() {
  const library = useQuery({ queryKey: ['movies', 'library'], queryFn: api.movieLibrary });

  return (
    <section className="space-y-4">
      {library.isError && <p className="text-sm text-red-400">Could not load your movies.</p>}
      {library.isLoading && <p className="text-sm text-zinc-500">Loading movies…</p>}
      {library.data && library.data.movies.length === 0 && (
        <p className="text-sm text-zinc-500">No movies tracked yet.</p>
      )}
      {library.data && library.data.movies.length > 0 && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
          {library.data.movies.map((item) => (
            <MovieCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * One library card: poster (with an initial fallback tile), title, and the
 * meta line — the year, the stored quality badge (#37), the needs-identify
 * pill and the monitored dot. Unmonitored movies dim. Movies are flat, so
 * the card carries the whole movie: the badge only exists once a file is
 * graded, which doubles as the file-state signal.
 */
function MovieCard({ item }: { item: MovieLibraryItemDto }) {
  const badge = qualityBadgeText(item.quality);
  const identify = needsIdentifyLabel(item.tmdbId);
  return (
    <Link
      to={`/movies/${item.id}`}
      className="group rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-500"
    >
      <div
        className={`aspect-[2/3] overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 ${
          item.monitored ? '' : 'opacity-60'
        }`}
      >
        {item.posterUrl === null ? (
          <div
            className="flex h-full w-full items-center justify-center bg-zinc-800/60 text-4xl font-bold text-zinc-600"
            aria-hidden="true"
          >
            {posterInitial(item.title)}
          </div>
        ) : (
          <img
            src={item.posterUrl}
            alt={item.title}
            loading="lazy"
            className="h-full w-full object-cover transition group-hover:opacity-90"
          />
        )}
      </div>
      <div className="mt-2 space-y-1.5">
        <p className="truncate text-sm font-medium text-zinc-200" title={item.title}>
          {item.title}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
          {item.year !== null && <span className="font-mono">{item.year}</span>}
          {badge !== null && (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-zinc-400">
              {badge}
            </span>
          )}
          {identify !== null && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-400">
              {identify}
            </span>
          )}
          <span
            className={`size-1.5 rounded-full ${
              item.monitored ? 'bg-emerald-500' : 'bg-zinc-600'
            }`}
            title={item.monitored ? 'Monitored' : 'Not monitored'}
          />
        </div>
      </div>
    </Link>
  );
}

/** The wanted view (#37/#38): missing movies plus upgrade candidates. */
function WantedList() {
  const wanted = useQuery({ queryKey: ['movies', 'wanted'], queryFn: api.movieWanted });

  // One gate for the load states: both sections render from the same
  // response, so a failure or the loading pass replaces the whole view.
  if (wanted.isError) {
    return <p className="text-sm text-red-400">Could not load your wanted list.</p>;
  }
  if (wanted.isLoading) {
    return <p className="text-sm text-zinc-500">Loading…</p>;
  }
  if (!wanted.data) {
    return null;
  }

  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Missing</h2>
          <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
            {wanted.data.missing.length}
          </span>
        </div>
        {wanted.data.missing.length === 0 ? (
          <p className="text-sm text-zinc-500">
            Nothing missing — every monitored movie has a file.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {wanted.data.missing.map((movie) => (
              <WantedRow key={movie.id} movie={movie} />
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Upgrade candidates</h2>
          <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
            {wanted.data.upgradeCandidates.length}
          </span>
        </div>
        {wanted.data.upgradeCandidates.length === 0 ? (
          <p className="text-sm text-zinc-500">
            No upgrade candidates — every graded file meets its profile&apos;s cutoff.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {wanted.data.upgradeCandidates.map((movie) => (
              <WantedRow key={movie.id} movie={movie} showQuality />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/**
 * One wanted-list row (issue #38): title + year linking to the detail page,
 * plus the stored quality badge for upgrade candidates — the grade that
 * ranks below the profile cutoff (#37), never a guess.
 */
function WantedRow({ movie, showQuality = false }: { movie: MovieDto; showQuality?: boolean }) {
  const badge = showQuality ? qualityBadgeText(movie.quality) : null;
  return (
    <li className="flex items-baseline gap-3 py-2.5 text-sm">
      <Link
        to={`/movies/${movie.id}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {movie.title}
        {movie.year !== null ? ` (${movie.year})` : ''}
      </Link>
      {badge !== null && (
        <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
          {badge}
        </span>
      )}
    </li>
  );
}