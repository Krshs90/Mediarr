import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MusicAlbumDetailDto } from '@mediarr/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArtworkImage } from '../components/ArtworkImage';
import { formatReleaseSize, seedersLabel } from '../lib/media-helpers';
import {
  grabErrorText,
  grabStatusBadgeClass,
  grabStatusText,
  type GrabErrorLabels,
} from '../lib/grab-helpers';
import {
  formatTrackDuration,
  musicManagementErrorText,
  musicQualityBadgeText,
  trackPositionLabel,
} from './music-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40';

const monitoredButtonClass =
  'rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-1.5 text-sm text-emerald-300 transition hover:bg-emerald-900/40 disabled:opacity-40';

const grabErrorLabels: GrabErrorLabels = { module: 'Music', scope: 'album' };

/**
 * Album detail page (issue #42): the track list and the album-level
 * monitored toggle for admins (Lidarr monitors albums too). The release
 * search prefills "artist album" — the shape music indexers answer best.
 * Tracks carry their stored format badge (#41) or a "No file" pill; the
 * grade is never guessed. The acquisition half (#161) wires the grab
 * button for admins and renders the album's grab history beneath it.
 */
export default function AlbumDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['music', 'albums', id],
    queryFn: () => api.musicAlbumDetail(id ?? ''),
    enabled: id !== undefined,
  });

  // The artist name for the back link and the search prefill — shares the
  // artist-detail cache with the artist page, so navigating from there is
  // free and a direct visit refetches once.
  const artistId = detail.data?.album.artistId;
  const artist = useQuery({
    queryKey: ['music', 'library', artistId],
    queryFn: () => api.musicArtistDetail(artistId ?? ''),
    enabled: artistId !== undefined,
  });

  return (
    <div className="space-y-8">
      {artistId !== undefined ? (
        <Link
          to={`/music/artists/${artistId}`}
          className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200"
        >
          ← Back to the artist
        </Link>
      ) : (
        <Link to="/music" className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200">
          ← Back to music
        </Link>
      )}

      {detail.isError && (
        <p className="text-sm text-red-400">
          {detail.error instanceof ApiError && detail.error.status === 404
            ? 'Album not found.'
            : 'Could not load the album.'}
        </p>
      )}
      {detail.isLoading && <p className="text-sm text-zinc-500">Loading album…</p>}

      {detail.data && (
        <AlbumDetailBody
          detail={detail.data}
          artistName={artist.data?.artist.name ?? null}
          isAdmin={user?.role === 'admin'}
        />
      )}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — the same posture as the
 * artist and movie detail bodies (#38/#42).
 */
function AlbumDetailBody({
  detail,
  artistName,
  isAdmin,
}: {
  detail: MusicAlbumDetailDto;
  artistName: string | null;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const monitoredMutation = useMutation({
    mutationFn: (monitored: boolean) => api.setAlbumMonitored(detail.album.id, monitored),
    onSuccess: () => {
      // The whole ['music'] prefix: this page, the artist's album rows and
      // the grid all render the album's monitored state.
      void queryClient.invalidateQueries({ queryKey: ['music'] });
    },
    onError: (err) => setActionError(musicManagementErrorText(err)),
  });

  // The album's grab history (#161) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['music', 'grabs', detail.album.id],
    queryFn: () => api.musicGrabs(detail.album.id),
    enabled: isAdmin,
  });

  const trackedFiles = detail.tracks.filter((track) => track.filePath !== null).length;

  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex flex-col gap-6 sm:flex-row">
          <div
            className={`w-40 shrink-0 overflow-hidden rounded-lg border border-zinc-800 ${
              detail.album.monitored ? '' : 'opacity-60'
            }`}
          >
            <ArtworkImage
              src={detail.album.artworkUrl}
              name={detail.album.title}
              fallbackClassName="flex aspect-square items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
              imageClassName="aspect-square w-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{detail.album.title}</h1>
              <span
                className={`size-2 rounded-full ${
                  detail.album.monitored ? 'bg-emerald-500' : 'bg-zinc-600'
                }`}
                title={detail.album.monitored ? 'Monitored' : 'Not monitored'}
              />
            </div>

            <p className="text-sm text-zinc-400">
              {artistName !== null ? (
                <Link
                  to={`/music/artists/${detail.album.artistId}`}
                  className="transition hover:text-zinc-200"
                >
                  {artistName}
                </Link>
              ) : (
                'Unknown artist'
              )}
              {detail.album.year !== null ? ` · ${detail.album.year}` : ''}
            </p>
            <p className="text-sm text-zinc-500">
              {detail.tracks.length} track{detail.tracks.length === 1 ? '' : 's'} ·{' '}
              {trackedFiles === detail.tracks.length
                ? 'All files present'
                : `${trackedFiles}/${detail.tracks.length} files present`}
            </p>
            {detail.album.releaseMbid !== null && (
              <p className="font-mono text-xs text-zinc-600">MBID {detail.album.releaseMbid}</p>
            )}

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  aria-pressed={detail.album.monitored}
                  disabled={monitoredMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    monitoredMutation.mutate(!detail.album.monitored);
                  }}
                  className={detail.album.monitored ? monitoredButtonClass : secondaryButtonClass}
                >
                  {detail.album.monitored ? 'Monitored' : 'Unmonitored'}
                </button>
              </div>
            )}

            {actionError !== null && <p className="text-sm text-red-400">{actionError}</p>}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-4 text-lg font-semibold">Tracks</h2>
        {detail.tracks.length === 0 ? (
          <p className="text-sm text-zinc-500">No tracks tracked yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {detail.tracks.map((track) => {
              const badge = musicQualityBadgeText(track.quality);
              return (
                <li key={track.id} className="flex items-baseline gap-3 py-2.5 text-sm">
                  <span className="w-10 shrink-0 font-mono text-xs text-zinc-500">
                    {trackPositionLabel(track.discNumber, track.trackNumber)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-zinc-200">
                    {track.title ?? 'Unknown title'}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-zinc-500">
                    {formatTrackDuration(track.durationMs)}
                  </span>
                  {badge !== null ? (
                    <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      {badge}
                    </span>
                  ) : (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                        track.filePath === null
                          ? 'bg-amber-500/15 text-amber-400'
                          : 'bg-zinc-800 text-zinc-500'
                      }`}
                    >
                      {track.filePath === null ? 'No file' : 'Ungraded'}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Keyed remount: the panel captures its query on first mount, and
          the artist-and-album prefill only exists once the artist row
          resolves — the key re-seeds it instead of leaving the stale
          album-title-only query behind. */}
      <ReleaseSearchPanel
        key={artistName ?? 'artist-pending'}
        initialQuery={
          artistName === null ? detail.album.title : `${artistName} ${detail.album.title}`
        }
        placeholder="Artist and album…"
        guidance={`Searches your configured indexers for music releases — e.g. “${
          artistName === null ? detail.album.title : `${artistName} ${detail.album.title}`
        } flac”.`}
        search={(q) => api.musicReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.musicGrabRelease({
                    title: release.title,
                    downloadUrl: release.downloadUrl,
                    guid: release.guid,
                    size: release.size,
                    seeders: release.seeders,
                    category: release.category,
                    albumId: detail.album.id,
                  }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['music', 'grabs', detail.album.id],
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
              wanted-album sweep alike. The import pipeline stamps each one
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
    </>
  );
}