import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MusicAlbumDto, MusicLibraryDetailDto } from '@mediarr/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArtworkImage } from '../components/ArtworkImage';
import { musicManagementErrorText } from './music-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40';

const monitoredButtonClass =
  'rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-1.5 text-sm text-emerald-300 transition hover:bg-emerald-900/40 disabled:opacity-40';

/**
 * Artist detail page (issue #42): the header and the management flows the
 * music module needs — the artist-level monitored toggle and the
 * quality-profile picker for admins (Lidarr assigns profiles per artist,
 * #41). Music has no manual-identify flow: MBID matching happens during
 * library import (#160), so there is no identify button here. Release
 * search is the shared panel (#140) over the music endpoint.
 */
export default function ArtistDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['music', 'library', id],
    queryFn: () => api.musicArtistDetail(id ?? ''),
    enabled: id !== undefined,
  });

  return (
    <div className="space-y-8">
      <Link to="/music" className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200">
        ← Back to music
      </Link>

      {detail.isError && (
        <p className="text-sm text-red-400">
          {detail.error instanceof ApiError && detail.error.status === 404
            ? 'Artist not found.'
            : 'Could not load the artist.'}
        </p>
      )}
      {detail.isLoading && <p className="text-sm text-zinc-500">Loading artist…</p>}

      {detail.data && <ArtistDetailBody detail={detail.data} isAdmin={user?.role === 'admin'} />}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — the same posture as the
 * movie detail body (#38).
 */
function ArtistDetailBody({
  detail,
  isAdmin,
}: {
  detail: MusicLibraryDetailDto;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  // Shares the Settings cache key so both surfaces see one profile list.
  const profiles = useQuery({
    queryKey: ['music-quality-profiles'],
    queryFn: api.musicQualityProfiles,
    enabled: isAdmin,
  });

  function invalidateMusic() {
    // The grid and the detail share the ['music', 'library'] prefix — one
    // invalidation refreshes both (the monitored dot vanishes from the grid).
    void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
  }

  const monitoredMutation = useMutation({
    mutationFn: (monitored: boolean) => api.setArtistMonitored(detail.artist.id, monitored),
    onSuccess: invalidateMusic,
    onError: (err) => setActionError(musicManagementErrorText(err)),
  });

  const profileMutation = useMutation({
    mutationFn: (profileId: string | null) =>
      api.setArtistQualityProfile(detail.artist.id, profileId),
    onSuccess: invalidateMusic,
    onError: (err) => setActionError(musicManagementErrorText(err)),
  });

  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex flex-col gap-6 sm:flex-row">
          <div
            className={`w-40 shrink-0 overflow-hidden rounded-lg border border-zinc-800 ${
              detail.artist.monitored ? '' : 'opacity-60'
            }`}
          >
            <ArtworkImage
              src={detail.artist.artworkUrl}
              name={detail.artist.name}
              fallbackClassName="flex aspect-square items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
              imageClassName="aspect-square w-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{detail.artist.name}</h1>
              <span
                className={`size-2 rounded-full ${
                  detail.artist.monitored ? 'bg-emerald-500' : 'bg-zinc-600'
                }`}
                title={detail.artist.monitored ? 'Monitored' : 'Not monitored'}
              />
            </div>

            <p className="text-sm text-zinc-500">
              {detail.albums.length} album{detail.albums.length === 1 ? '' : 's'}
            </p>
            {detail.artist.artistMbid !== null && (
              <p className="font-mono text-xs text-zinc-600">MBID {detail.artist.artistMbid}</p>
            )}
            {detail.artist.path !== null && (
              <p className="font-mono text-xs text-zinc-600">{detail.artist.path}</p>
            )}

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  aria-pressed={detail.artist.monitored}
                  disabled={monitoredMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    monitoredMutation.mutate(!detail.artist.monitored);
                  }}
                  className={detail.artist.monitored ? monitoredButtonClass : secondaryButtonClass}
                >
                  {detail.artist.monitored ? 'Monitored' : 'Unmonitored'}
                </button>

                <select
                  aria-label="Quality profile"
                  value={detail.artist.qualityProfileId ?? ''}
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
              </div>
            )}

            {actionError !== null && <p className="text-sm text-red-400">{actionError}</p>}
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Albums</h2>
          <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
            {detail.albums.length}
          </span>
        </div>
        {detail.albums.length === 0 ? (
          <p className="text-sm text-zinc-500">
            No albums tracked yet — import the music library to fill this artist in.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {detail.albums.map((album) => (
              <AlbumRow key={album.id} album={album} />
            ))}
          </ul>
        )}
      </section>

      <ReleaseSearchPanel
        initialQuery={detail.artist.name}
        placeholder="Artist name…"
        guidance={`Searches your configured indexers for music releases — e.g. “${detail.artist.name} flac”.`}
        search={(q) => api.musicReleasesSearch(q)}
      />
    </>
  );
}

/**
 * One album row (#42): title + year linking to the album detail, plus the
 * monitored dot. Unmonitored albums dim like the artist card does.
 */
function AlbumRow({ album }: { album: MusicAlbumDto }) {
  return (
    <li className={`flex items-baseline gap-3 py-2.5 text-sm ${album.monitored ? '' : 'opacity-60'}`}>
      <Link
        to={`/music/albums/${album.id}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {album.title}
      </Link>
      {album.year !== null && <span className="shrink-0 font-mono text-xs text-zinc-500">{album.year}</span>}
      <span
        className={`size-1.5 shrink-0 rounded-full ${album.monitored ? 'bg-emerald-500' : 'bg-zinc-600'}`}
        title={album.monitored ? 'Monitored' : 'Not monitored'}
      />
    </li>
  );
}