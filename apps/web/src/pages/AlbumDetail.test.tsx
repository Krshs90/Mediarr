import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AlbumDetail from './AlbumDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type { MusicAlbumDetailDto, MusicGrabDto, MusicTrackDto, UserDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      musicAlbumDetail: vi.fn(),
      musicArtistDetail: vi.fn(),
      musicReleasesSearch: vi.fn(),
      musicGrabRelease: vi.fn(),
      musicGrabs: vi.fn(),
      setAlbumMonitored: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

const VIEWER: UserDto = {
  id: 'u2',
  username: 'viewer',
  role: 'user',
  createdAt: '2026-12-09T00:00:00.000Z',
};

function trackDto(overrides: Partial<MusicTrackDto> = {}): MusicTrackDto {
  return {
    id: 'track-1',
    albumId: 'album-1',
    discNumber: 1,
    trackNumber: 1,
    title: 'Love Me Do',
    durationMs: 124_000,
    isrc: null,
    mediaItemId: 'mi-2',
    filePath: '/data/media/music/album/01 - Love Me Do.flac',
    quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' },
    ...overrides,
  };
}

function detailFixture(
  overrides: Partial<MusicAlbumDetailDto> = {},
): MusicAlbumDetailDto {
  return {
    album: {
      id: 'album-1',
      artistId: 'artist-1',
      title: 'Please Please Me',
      releaseMbid: '4d5b1d6f-9d3a-4d31-8d5e-31a5b8f0c2b1',
      releaseGroupId: 'f705d323-0008-45e0-b631-f41f3e7189de',
      year: 1963,
      monitored: true,
      mediaItemId: 'mi-1',
      artworkUrl: null,
      quality: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    tracks: [trackDto()],
    ...overrides,
  };
}

const GRAB_RELEASE_TITLE = 'The Beatels - Please Please Me (1963) [FLAC]';
const GRAB_MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

function grabDto(overrides: Partial<MusicGrabDto> = {}): MusicGrabDto {
  return {
    id: 'grab-1',
    albumId: 'album-1',
    title: GRAB_RELEASE_TITLE,
    downloadUrl: GRAB_MAGNET,
    guid: 'guid-1',
    size: 204800,
    seeders: 4,
    category: 3010,
    clientId: 'client-1',
    clientName: 'Home Transmission',
    torrentId: 'torrent-1',
    status: 'sent',
    reason: null,
    rootFolderId: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function renderDetail(user: UserDto = ADMIN) {
  vi.mocked(api.me).mockResolvedValue({ user });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/music/albums/album-1']}>
          <Routes>
            <Route path="/music/albums/:id" element={<AlbumDetail />} />
            <Route path="/music/artists/:id" element={<p>Artist detail</p>} />
            <Route path="/music" element={<p>Music grid</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.musicAlbumDetail).mockReset();
  vi.mocked(api.musicArtistDetail).mockReset();
  vi.mocked(api.musicReleasesSearch).mockReset();
  vi.mocked(api.musicGrabRelease).mockReset();
  vi.mocked(api.musicGrabs).mockReset();
  vi.mocked(api.setAlbumMonitored).mockReset();
  // Defaults: a loaded detail, the artist row resolved, empty search results.
  vi.mocked(api.musicAlbumDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.musicArtistDetail).mockResolvedValue({
    artist: {
      id: 'artist-1',
      artistMbid: 'b10bbbfc-cf9e-42e4-be9e-49eafdd54694',
      name: 'The Beatels',
      sortName: 'Beatels, The',
      monitored: true,
      path: null,
      qualityProfileId: null,
      artworkUrl: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    albums: [],
  });
  vi.mocked(api.musicReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.musicGrabRelease).mockResolvedValue(grabDto());
  vi.mocked(api.musicGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.setAlbumMonitored).mockResolvedValue({ albumId: 'album-1', monitored: false });
});

describe('album detail page (issue #42)', () => {
  it('renders the album header with artist link, year and file state', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Please Please Me' })).toBeInTheDocument();
    const artistLink = screen.getByRole('link', { name: 'The Beatels' });
    expect(artistLink).toHaveAttribute('href', '/music/artists/artist-1');
    expect(screen.getByText(/1963/)).toBeInTheDocument();
    expect(screen.getByText('1 track · All files present')).toBeInTheDocument();
    expect(
      screen.getByText('MBID 4d5b1d6f-9d3a-4d31-8d5e-31a5b8f0c2b1'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Back to the artist' })).toHaveAttribute(
      'href',
      '/music/artists/artist-1',
    );
  });

  it('counts missing files across tracks', async () => {
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(
      detailFixture({
        tracks: [trackDto(), trackDto({ id: 'track-2', trackNumber: 2, filePath: null, quality: null })],
      }),
    );
    renderDetail();

    expect(await screen.findByText('2 tracks · 1/2 files present')).toBeInTheDocument();
  });

  it('renders the track list with positions, durations and format badges', async () => {
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(
      detailFixture({
        tracks: [
          trackDto(),
          trackDto({
            id: 'track-2',
            discNumber: 2,
            trackNumber: 7,
            title: 'Ob-La-Di, Ob-La-Da',
            durationMs: 65_000,
            quality: { format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' },
          }),
          trackDto({
            id: 'track-3',
            trackNumber: null,
            title: null,
            durationMs: null,
            filePath: null,
            quality: null,
          }),
        ],
      }),
    );
    renderDetail();

    expect(await screen.findByText('Love Me Do')).toBeInTheDocument();
    expect(screen.getByText('01')).toBeInTheDocument();
    expect(screen.getByText('2:04')).toBeInTheDocument();
    expect(screen.getByText('FLAC')).toBeInTheDocument();
    expect(screen.getByText('2-07')).toBeInTheDocument();
    expect(screen.getByText('MP3 · 320kbps')).toBeInTheDocument();
    // Unnumbered, untitled, file-less tracks stay honest: em dashes and
    // a "No file" pill — never a guess.
    expect(screen.getByText('Unknown title')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('No file')).toBeInTheDocument();
  });

  it('answers 404 with a specific sentence', async () => {
    vi.mocked(api.musicAlbumDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    renderDetail();

    expect(await screen.findByText('Album not found.')).toBeInTheDocument();
  });
});

describe('album detail admin flows (issue #42)', () => {
  it('toggles album monitoring', async () => {
    const user = userEvent.setup();
    renderDetail();

    const toggle = await screen.findByRole('button', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(api.setAlbumMonitored).toHaveBeenCalledWith('album-1', false);
  });

  it('shows a management failure as inline text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setAlbumMonitored).mockRejectedValue(
      new ApiError(404, { error: 'album_not_found' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Monitored' }));
    expect(await screen.findByText('Album not found.')).toBeInTheDocument();
  });

  it('hides the monitored toggle from non-admin users', async () => {
    renderDetail(VIEWER);

    expect(await screen.findByRole('heading', { name: 'Please Please Me' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Monitored' })).not.toBeInTheDocument();
  });
});

describe('album release search (issue #42)', () => {
  it('searches with the artist-and-album prefill', async () => {
    const user = userEvent.setup();
    renderDetail();

    // The prefill only switches to "artist album" once the artist row
    // resolves — wait for the render that proves it landed.
    expect(await screen.findByRole('link', { name: 'The Beatels' })).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('The Beatels Please Please Me');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.musicReleasesSearch).toHaveBeenCalledWith('The Beatels Please Please Me');
  });

  it('falls back to the album title alone while the artist row is unresolved', async () => {
    // A promise that never settles keeps the artist query pending — the
    // prefill must stay the album title alone. (A rejected promise would
    // fire an unhandled rejection before react-query attaches.)
    vi.mocked(api.musicArtistDetail).mockReturnValue(
      new Promise<never>(() => undefined),
    );
    renderDetail();

    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('Please Please Me');
  });
});

describe('album grab capability (#161)', () => {
  /** One search result the panel renders — the grab target. */
  function searchWithOneRelease() {
    vi.mocked(api.musicReleasesSearch).mockResolvedValue({
      results: [
        {
          title: GRAB_RELEASE_TITLE,
          size: 204800,
          seeders: 4,
          leechers: 0,
          downloadUrl: GRAB_MAGNET,
          guid: 'guid-1',
          category: 3010,
        },
      ],
      errors: [],
    });
  }

  it('grabs a searched release with the album scope and refreshes the history', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    renderDetail();

    // Wait for the artist row first: the panel remounts on the resolved
    // artist name, which would wipe an earlier search's results.
    expect(await screen.findByRole('link', { name: 'The Beatels' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(await screen.findByRole('button', { name: 'Grab' }));

    expect(api.musicGrabRelease).toHaveBeenCalledWith({
      title: GRAB_RELEASE_TITLE,
      downloadUrl: GRAB_MAGNET,
      guid: 'guid-1',
      size: 204800,
      seeders: 4,
      category: 3010,
      albumId: 'album-1',
    });
    // The button confirms the grab, and the history query is scoped to
    // this album (the invalidation refires it).
    expect(await screen.findByRole('button', { name: 'Grabbed' })).toBeInTheDocument();
    expect(api.musicGrabs).toHaveBeenCalledWith('album-1');
  });

  it('renders the album grab history', async () => {
    vi.mocked(api.musicGrabs).mockResolvedValue({ grabs: [grabDto()] });
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Grabs' })).toBeInTheDocument();
    expect(screen.getByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.getByText('Sent')).toBeInTheDocument();
  });

  it('shows a failed import reason on the history row', async () => {
    vi.mocked(api.musicGrabs).mockResolvedValue({
      grabs: [grabDto({ status: 'failed', reason: 'no_root_folder' })],
    });
    renderDetail();

    expect(await screen.findByText('Import failed: no_root_folder')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows a grab failure under the release row', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    vi.mocked(api.musicGrabRelease).mockRejectedValue(
      new ApiError(400, { error: 'not_grabbable' }),
    );
    renderDetail();

    // Wait for the artist row before searching (the panel remount wipes
    // an earlier search's results).
    expect(await screen.findByRole('link', { name: 'The Beatels' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(screen.getByRole('button', { name: 'Grab' }));

    expect(await screen.findByText(/pushed to a download client/)).toBeInTheDocument();
  });

  it('hides the grab button and history from non-admin users', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    renderDetail(VIEWER);

    // The search itself stays user-scoped; only the acquisition surface
    // is admin-only. Wait for the artist row before searching (the panel
    // remount wipes an earlier search's results).
    expect(await screen.findByRole('link', { name: 'The Beatels' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    expect(await screen.findByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Grab' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Grabs' })).not.toBeInTheDocument();
    expect(api.musicGrabs).not.toHaveBeenCalled();
    expect(api.musicGrabRelease).not.toHaveBeenCalled();
  });
});