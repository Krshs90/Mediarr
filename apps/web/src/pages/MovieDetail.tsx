import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MovieLibraryDetailDto, MovieMetadataSearchHit } from '@mediarr/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  formatReleaseSize,
  needsIdentifyLabel,
  posterInitial,
  qualityBadgeText,
  seedersLabel,
} from '../lib/media-helpers';
import {
  grabErrorText,
  grabStatusBadgeClass,
  grabStatusText,
  type GrabErrorLabels,
} from '../lib/grab-helpers';
import { movieIdentifyConfirmLabel, movieManagementErrorText } from './movie-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40';

const monitoredButtonClass =
  'rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-1.5 text-sm text-emerald-300 transition hover:bg-emerald-900/40 disabled:opacity-40';

const grabErrorLabels: GrabErrorLabels = { module: 'Movies', scope: 'movie' };

/**
 * Movie detail page (issue #38): the metadata header and the management
 * flows that make the Movies module usable end-to-end — the movie-level
 * monitored toggle and quality-profile picker for admins, plus the manual
 * TMDB identify flow. Movies are flat, so there is no seasons tree and no
 * replacement purge (#131): replacing a wrong match simply swaps the id and
 * the new match's metadata arrives on the next metadata refresh. Release
 * search is the shared panel (#140) over the movie endpoint; the
 * acquisition half (#145) wires its grab button for admins and renders the
 * movie's grab history beneath it.
 */
export default function MovieDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['movies', 'library', id],
    queryFn: () => api.movieLibraryDetail(id ?? ''),
    enabled: id !== undefined,
  });

  return (
    <div className="space-y-8">
      <Link
        to="/movies"
        className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200"
      >
        ← Back to movies
      </Link>

      {detail.isError && (
        <p className="text-sm text-red-400">
          {detail.error instanceof ApiError && detail.error.status === 404
            ? 'Movie not found.'
            : 'Could not load the movie.'}
        </p>
      )}
      {detail.isLoading && <p className="text-sm text-zinc-500">Loading movie…</p>}

      {detail.data && (
        <MovieDetailBody
          key={detail.data.id}
          detail={detail.data}
          isAdmin={user?.role === 'admin'}
        />
      )}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — no narrowing acrobatics in
 * the mutation callbacks (same posture as the series detail body).
 */
function MovieDetailBody({ detail, isAdmin }: { detail: MovieLibraryDetailDto; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  // The TMDB panel serves both states: 'identify' attaches a provider id to
  // a title-only movie, 'replace' swaps an existing match behind an explicit
  // confirmation. There is no replace flag on the wire — movies are flat.
  const [panelMode, setPanelMode] = useState<'identify' | 'replace' | null>(null);
  const [pendingReplace, setPendingReplace] = useState<MovieMetadataSearchHit | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Shares the Settings cache key so both surfaces see one profile list.
  const profiles = useQuery({
    queryKey: ['movie-quality-profiles'],
    queryFn: api.movieQualityProfiles,
    enabled: isAdmin,
  });

  // The movie's grab history (#145) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['movies', 'grabs', detail.id],
    queryFn: () => api.movieGrabs(detail.id),
    enabled: isAdmin,
  });

  function invalidateMovies() {
    // The grid and the detail share the ['movies', 'library'] prefix — one
    // invalidation refreshes both (the identify pill vanishes from the grid).
    void queryClient.invalidateQueries({ queryKey: ['movies', 'library'] });
  }

  const monitoredMutation = useMutation({
    mutationFn: (monitored: boolean) => api.setMovieMonitored(detail.id, monitored),
    onSuccess: invalidateMovies,
    onError: (err) => setActionError(movieManagementErrorText(err)),
  });

  const profileMutation = useMutation({
    mutationFn: (profileId: string | null) => api.setMovieQualityProfile(detail.id, profileId),
    onSuccess: invalidateMovies,
    onError: (err) => setActionError(movieManagementErrorText(err)),
  });

  // Wrapped, not referenced directly: react-query hands mutationFn extra
  // arguments, and only the query string belongs to the API call.
  const searchMutation = useMutation({
    mutationFn: (q: string) => api.movieMetadataSearch(q),
  });

  const identifyMutation = useMutation({
    mutationFn: (tmdbId: number) => api.identifyMovieTmdbId(detail.id, tmdbId),
    onSuccess: () => {
      setPanelMode(null);
      setPendingReplace(null);
      searchMutation.reset();
      invalidateMovies();
    },
    // No onError here on purpose: the panel below renders identifyMutation's
    // error, and mirroring it into the header would double every message.
  });

  const badge = qualityBadgeText(detail.quality);
  const identify = needsIdentifyLabel(detail.tmdbId);
  const metaParts = [
    detail.year === null ? null : String(detail.year),
    detail.collectionName === null ? null : `Collection: ${detail.collectionName}`,
  ].filter((part): part is string => part !== null);

  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex flex-col gap-6 sm:flex-row">
          <div
            className={`w-40 shrink-0 overflow-hidden rounded-lg border border-zinc-800 ${
              detail.monitored ? '' : 'opacity-60'
            }`}
          >
            {detail.posterUrl === null ? (
              <div
                className="flex aspect-[2/3] items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
                aria-hidden="true"
              >
                {posterInitial(detail.title)}
              </div>
            ) : (
              <img
                src={detail.posterUrl}
                alt={detail.title}
                className="aspect-[2/3] w-full object-cover"
              />
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{detail.title}</h1>
              {badge !== null && (
                <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                  {badge}
                </span>
              )}
              {identify !== null && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-400">
                  {identify}
                </span>
              )}
            </div>

            {metaParts.length > 0 && (
              <p className="text-sm text-zinc-400">{metaParts.join(' · ')}</p>
            )}
            <p className="text-sm text-zinc-500">
              {detail.filePath === null ? 'No file' : 'Has file'} ·{' '}
              {detail.qualityProfileName ?? 'Default profile'}
            </p>
            {detail.path !== null && (
              <p className="font-mono text-xs text-zinc-600">{detail.path}</p>
            )}
            {detail.overview !== null && (
              <p className="text-sm leading-relaxed text-zinc-300">{detail.overview}</p>
            )}

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  aria-pressed={detail.monitored}
                  disabled={monitoredMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    monitoredMutation.mutate(!detail.monitored);
                  }}
                  className={detail.monitored ? monitoredButtonClass : secondaryButtonClass}
                >
                  {detail.monitored ? 'Monitored' : 'Unmonitored'}
                </button>

                <select
                  aria-label="Quality profile"
                  value={detail.qualityProfileId ?? ''}
                  disabled={profileMutation.isPending || profiles.isPending}
                  onChange={(event) => {
                    setActionError(null);
                    profileMutation.mutate(event.target.value === '' ? null : event.target.value);
                  }}
                  className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 outline-none focus:border-indigo-500"
                >
                  <option value="">Default profile</option>
                  {profiles.data?.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => {
                    setActionError(null);
                    setPendingReplace(null);
                    const mode = detail.tmdbId === null ? 'identify' : 'replace';
                    setPanelMode((current) => (current === mode ? null : mode));
                  }}
                  className={secondaryButtonClass}
                >
                  {panelMode !== null
                    ? 'Close'
                    : detail.tmdbId === null
                      ? 'Identify on TMDB'
                      : 'Replace match'}
                </button>
              </div>
            )}

            {actionError !== null && <p className="text-sm text-red-400">{actionError}</p>}
          </div>
        </div>
      </section>

      <ReleaseSearchPanel
        initialQuery={detail.title}
        placeholder="Movie title…"
        guidance={`Searches your configured indexers for movie releases — e.g. “${detail.title} 1080p”.`}
        search={(q) => api.movieReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.movieGrabRelease({
                    title: release.title,
                    downloadUrl: release.downloadUrl,
                    guid: release.guid,
                    size: release.size,
                    seeders: release.seeders,
                    category: release.category,
                    movieId: detail.id,
                  }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['movies', 'grabs', detail.id],
                  });
                },
              }
            : undefined
        }
      />

      {isAdmin && grabs.data !== undefined && grabs.data.grabs.length > 0 && (
        <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
          <div>
            <h2 className="text-lg font-semibold">Grabs</h2>
            <p className="text-sm text-zinc-500">
              Releases pushed to download clients — manual grabs and the
              wanted-movie sweep alike. The import pipeline stamps each one
              once it places the files.
            </p>
          </div>
          <ul className="divide-y divide-zinc-800">
            {grabs.data.grabs.map((grab) => (
              <li key={grab.id} className="flex items-center gap-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-zinc-200">{grab.title}</p>
                  <p className="text-xs text-zinc-500">
                    {grab.clientName} · {formatReleaseSize(grab.size)} ·{' '}
                    {seedersLabel(grab.seeders)} · {grab.createdAt.slice(0, 16).replace('T', ' ')}
                  </p>
                  {grab.status === 'failed' && grab.reason !== null && (
                    <p className="text-xs text-red-400">Import failed: {grab.reason}</p>
                  )}
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${grabStatusBadgeClass(grab.status)}`}
                >
                  {grabStatusText(grab.status)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {isAdmin && panelMode !== null && (
        <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
          <div>
            <h2 className="text-lg font-semibold">
              {panelMode === 'replace' ? 'Replace match' : 'Identify on TMDB'}
            </h2>
            <p className="text-sm text-zinc-500">
              {panelMode === 'replace' ? (
                <>
                  Search for the correct movie and replace the current match
                  (TMDB {detail.tmdbId ?? '—'}). Fresh details arrive on the
                  next metadata refresh.
                </>
              ) : (
                <>
                  Search for the right movie and attach it. Metadata details
                  arrive on the next metadata refresh.
                </>
              )}
            </p>
          </div>

          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const query = searchQuery.trim();
              if (query !== '') {
                // New results invalidate a pending confirmation.
                setPendingReplace(null);
                searchMutation.mutate(query);
              }
            }}
          >
            <input
              aria-label="TMDB search query"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Movie title…"
              className="w-full max-w-sm rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={searchQuery.trim() === '' || searchMutation.isPending}
              className={secondaryButtonClass}
            >
              Search
            </button>
          </form>

          {searchMutation.isError && (
            <p className="text-sm text-red-400">
              {movieManagementErrorText(searchMutation.error)}
            </p>
          )}
          {identifyMutation.isError && (
            <p className="text-sm text-red-400">
              {movieManagementErrorText(identifyMutation.error)}
            </p>
          )}
          {panelMode === 'replace' && detail.tmdbId !== null && pendingReplace !== null && (
            <div className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
              <p className="text-sm text-zinc-300">
                {movieIdentifyConfirmLabel(detail.tmdbId, pendingReplace)}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={identifyMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    identifyMutation.mutate(pendingReplace.tmdbId);
                  }}
                  className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-1.5 text-sm text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                >
                  Confirm replacement
                </button>
                <button
                  type="button"
                  onClick={() => setPendingReplace(null)}
                  className={secondaryButtonClass}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {searchMutation.data !== undefined && searchMutation.data.length === 0 && (
            <p className="text-sm text-zinc-500">No matches — try a different spelling.</p>
          )}
          {searchMutation.data !== undefined && searchMutation.data.length > 0 && (
            <ul className="divide-y divide-zinc-800">
              {searchMutation.data.map((hit) => (
                <li key={hit.tmdbId} className="flex items-center gap-3 py-2.5">
                  {hit.posterUrl === null ? (
                    <div
                      className="flex aspect-[2/3] w-10 shrink-0 items-center justify-center rounded border border-zinc-800 bg-zinc-800/60 text-sm font-bold text-zinc-600"
                      aria-hidden="true"
                    >
                      {posterInitial(hit.title)}
                    </div>
                  ) : (
                    <img
                      src={hit.posterUrl}
                      alt=""
                      loading="lazy"
                      className="aspect-[2/3] w-10 shrink-0 rounded border border-zinc-800 object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-zinc-200">{hit.title}</p>
                    <p className="text-xs text-zinc-500">
                      {hit.releaseDate === null
                        ? 'Unknown release date'
                        : hit.releaseDate.slice(0, 4)}
                    </p>
                  </div>
                  {panelMode === 'replace' ? (
                    <button
                      type="button"
                      disabled={identifyMutation.isPending}
                      onClick={() => {
                        setActionError(null);
                        setPendingReplace(
                          pendingReplace?.tmdbId === hit.tmdbId ? null : hit,
                        );
                      }}
                      className={secondaryButtonClass}
                    >
                      Replace
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={identifyMutation.isPending}
                      onClick={() => {
                        setActionError(null);
                        identifyMutation.mutate(hit.tmdbId);
                      }}
                      className={secondaryButtonClass}
                    >
                      Identify
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}