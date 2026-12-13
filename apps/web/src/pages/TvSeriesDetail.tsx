import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TvMetadataSearchHit, TvSeriesDetailDto } from '@mediarr/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  formatReleaseSize,
  formatSeasonEpisode,
  needsIdentifyLabel,
  qualityBadgeText,
  releaseSearchErrorText,
  releaseSearchFailureNote,
  seedersLabel,
  seriesFileCountLabel,
  seriesInitial,
  seriesManagementErrorText,
  seriesReplaceConfirmLabel,
  seriesReplaceSummaryLabel,
} from './tv-helpers';

const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40';

const monitoredButtonClass =
  'rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-1.5 text-sm text-emerald-300 transition hover:bg-emerald-900/40 disabled:opacity-40';

/**
 * Series detail page (issue #125): the metadata header, the seasons→episodes
 * tree, and the management flows that make the TV module usable end-to-end —
 * the series-level monitored toggle and quality-profile picker for admins,
 * plus the manual TMDB identify flow #107 reserved for "a future manual flow
 * with F" and its fix-wrong-match sibling (#132): the same search panel
 * replaces an existing match behind an explicit confirmation. Episode
 * monitoring stays read-only for now.
 */
export default function TvSeriesDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['tv', 'series', id],
    queryFn: () => api.tvSeriesDetail(id ?? ''),
    enabled: id !== undefined,
  });

  return (
    <div className="space-y-8">
      <Link
        to="/tv"
        className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200"
      >
        ← Back to series
      </Link>

      {detail.isError && (
        <p className="text-sm text-red-400">
          {detail.error instanceof ApiError && detail.error.status === 404
            ? 'Series not found.'
            : 'Could not load the series.'}
        </p>
      )}
      {detail.isLoading && <p className="text-sm text-zinc-500">Loading series…</p>}

      {detail.data && (
        <SeriesDetailBody detail={detail.data} isAdmin={user?.role === 'admin'} />
      )}
    </div>
  );
}

/**
 * Release search across the configured indexers (issue #140, the search
 * half of #29): the fan-out service from M4 #78, user-scoped like the rest
 * of the module's reads. Grabbing, download-client push, and import land
 * with M10 — for now a release offers its download link.
 */
function ReleaseSearchPanel({ seriesTitle }: { seriesTitle: string }) {
  const [query, setQuery] = useState(seriesTitle);

  // Wrapped, not referenced directly: react-query hands mutationFn extra
  // arguments, and only the query string belongs to the API call.
  const searchMutation = useMutation({
    mutationFn: (q: string) => api.tvReleasesSearch(q),
  });

  const result = searchMutation.data;
  const failureNote = result === undefined ? null : releaseSearchFailureNote(result.errors);

  return (
    <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
      <div>
        <h2 className="text-lg font-semibold">Search releases</h2>
        <p className="text-sm text-zinc-500">
          Searches your configured indexers. Edit the query for a specific episode —
          e.g. “{seriesTitle} S01E02”.
        </p>
      </div>

      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = query.trim();
          if (trimmed !== '') {
            searchMutation.mutate(trimmed);
          }
        }}
      >
        <input
          aria-label="Release search query"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Series title SxxExx…"
          className="w-full max-w-sm rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-indigo-500"
        />
        <button
          type="submit"
          disabled={query.trim() === '' || searchMutation.isPending}
          // Distinct accessible name: the identify panel above has its own
          // "Search" button and both can be on screen at once.
          aria-label="Search releases"
          className={secondaryButtonClass}
        >
          Search
        </button>
      </form>

      {searchMutation.isError && (
        <p className="text-sm text-red-400">{releaseSearchErrorText(searchMutation.error)}</p>
      )}

      {result !== undefined && (
        <>
          {failureNote !== null && (
            <p className="text-sm text-amber-400">{failureNote}</p>
          )}
          {result.results.length === 0 && (
            <p className="text-sm text-zinc-500">No releases found.</p>
          )}
          {result.results.length > 0 && (
            <ul className="divide-y divide-zinc-800">
              {result.results.map((release, index) => (
                <li key={`${release.guid ?? release.downloadUrl}-${index}`} className="flex items-center gap-3 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-zinc-200">{release.title}</p>
                    <p className="text-xs text-zinc-500">
                      {formatReleaseSize(release.size)} · {seedersLabel(release.seeders)}
                      {release.category === null ? '' : ` · cat ${release.category}`}
                    </p>
                  </div>
                  <a
                    href={release.downloadUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={secondaryButtonClass}
                  >
                    Download
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — no narrowing acrobatics in
 * the mutation callbacks.
 */
function SeriesDetailBody({ detail, isAdmin }: { detail: TvSeriesDetailDto; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  // The TMDB panel serves both flows (#132): 'identify' attaches a provider
  // id to a title-only series, 'replace' swaps an existing match behind an
  // explicit confirmation step.
  const [panelMode, setPanelMode] = useState<'identify' | 'replace' | null>(null);
  const [pendingReplace, setPendingReplace] = useState<TvMetadataSearchHit | null>(null);
  const [replaceSummary, setReplaceSummary] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Shares the Settings cache key so both surfaces see one profile list.
  const profiles = useQuery({
    queryKey: ['quality-profiles'],
    queryFn: api.qualityProfiles,
    enabled: isAdmin,
  });

  function invalidateSeries() {
    // The grid and the detail share the ['tv', 'series'] prefix — one
    // invalidation refreshes both (the identify pill vanishes from the grid).
    void queryClient.invalidateQueries({ queryKey: ['tv', 'series'] });
  }

  const monitoredMutation = useMutation({
    mutationFn: (monitored: boolean) => api.setSeriesMonitored(detail.id, monitored),
    onSuccess: invalidateSeries,
    onError: (err) => setActionError(seriesManagementErrorText(err)),
  });

  const profileMutation = useMutation({
    mutationFn: (profileId: string | null) =>
      api.setSeriesQualityProfile(detail.id, profileId),
    onSuccess: invalidateSeries,
    onError: (err) => setActionError(seriesManagementErrorText(err)),
  });

  // Wrapped, not referenced directly: react-query hands mutationFn extra
  // arguments, and only the query string belongs to the API call.
  const searchMutation = useMutation({
    mutationFn: (q: string) => api.tvMetadataSearch(q),
  });

  const identifyMutation = useMutation({
    mutationFn: (target: { tmdbId: number; replace?: boolean }) =>
      api.identifySeriesTmdbId(detail.id, target.tmdbId, target.replace),
    onSuccess: (result) => {
      setPanelMode(null);
      setPendingReplace(null);
      searchMutation.reset();
      // The summary label is null unless a replacement actually moved
      // episode counts, so identify successes never show one.
      setReplaceSummary(seriesReplaceSummaryLabel(result));
      invalidateSeries();
    },
    // No onError here on purpose: the panel below renders identifyMutation's
    // error, and mirroring it into the header would double every message.
  });

  const badge = qualityBadgeText(detail.bestQuality);
  const identify = needsIdentifyLabel(detail.tmdbId);
  const metaParts = [
    detail.status,
    detail.network,
    detail.firstAiredAt === null ? null : `First aired ${detail.firstAiredAt.slice(0, 10)}`,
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
                {seriesInitial(detail.title)}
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
              {seriesFileCountLabel(detail.stats)} files ·{' '}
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
                    setReplaceSummary(null);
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
            {replaceSummary !== null && (
              <p className="text-sm text-emerald-400">{replaceSummary}</p>
            )}
          </div>
        </div>
      </section>

      <ReleaseSearchPanel seriesTitle={detail.title} />

      {isAdmin && panelMode !== null && (
        <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
          <div>
            <h2 className="text-lg font-semibold">
              {panelMode === 'replace' ? 'Replace match' : 'Identify on TMDB'}
            </h2>
            <p className="text-sm text-zinc-500">
              {panelMode === 'replace' ? (
                <>
                  Search for the correct series and replace the current match
                  (TMDB {detail.tmdbId ?? '—'}). Provider-created episodes
                  without files are removed; episodes with files are kept.
                  Fresh details arrive on the next metadata refresh.
                </>
              ) : (
                <>
                  Search for the right series and attach it. Episode and
                  metadata details arrive on the next metadata refresh.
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
                // New results invalidate a pending confirmation (#132).
                setPendingReplace(null);
                searchMutation.mutate(query);
              }
            }}
          >
            <input
              aria-label="TMDB search query"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Series title…"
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
              {seriesManagementErrorText(searchMutation.error)}
            </p>
          )}
          {identifyMutation.isError && (
            <p className="text-sm text-red-400">
              {seriesManagementErrorText(identifyMutation.error)}
            </p>
          )}
          {panelMode === 'replace' && detail.tmdbId !== null && pendingReplace !== null && (
            <div className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
              <p className="text-sm text-zinc-300">
                {seriesReplaceConfirmLabel(detail.tmdbId, pendingReplace)}
              </p>
              <p className="text-sm text-zinc-500">
                Episodes created by the provider without files are removed;
                episodes with files are kept.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={identifyMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    identifyMutation.mutate({
                      tmdbId: pendingReplace.tmdbId,
                      replace: true,
                    });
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
                      {seriesInitial(hit.title)}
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
                      {hit.firstAiredAt === null ? 'Unknown air date' : hit.firstAiredAt.slice(0, 4)}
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
                        identifyMutation.mutate({ tmdbId: hit.tmdbId });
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

      {detail.seasons.length === 0 && (
        <p className="text-sm text-zinc-500">
          No episodes tracked for this series yet — they arrive on the next import
          or metadata refresh.
        </p>
      )}
      {detail.seasons.map((season) => (
        <section
          key={season.seasonNumber}
          className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6"
        >
          <h2 className="mb-3 text-lg font-semibold">Season {season.seasonNumber}</h2>
          <ul className="divide-y divide-zinc-800">
            {season.episodes.map((episode) => {
              const episodeBadge = qualityBadgeText(episode.quality);
              return (
                <li key={episode.episodeId} className="flex items-center gap-3 py-2.5 text-sm">
                  {episode.stillUrl !== null && (
                    <img
                      src={episode.stillUrl}
                      alt=""
                      loading="lazy"
                      className="aspect-video w-24 shrink-0 rounded border border-zinc-800 object-cover"
                    />
                  )}
                  <span className="w-16 shrink-0 font-mono text-zinc-400">
                    {formatSeasonEpisode(episode.seasonNumber, episode.episodeNumber)}
                  </span>
                  <span className="flex-1 truncate text-zinc-200">
                    {episode.title ?? 'Unknown title'}
                  </span>
                  <span className="w-24 shrink-0 text-zinc-500">
                    {episode.airDate === null ? '—' : episode.airDate.slice(0, 10)}
                  </span>
                  {episodeBadge !== null && (
                    <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      {episodeBadge}
                    </span>
                  )}
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      episode.hasFile ? 'bg-emerald-500' : 'bg-zinc-600'
                    }`}
                    title={episode.hasFile ? 'On disk' : 'No file'}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}