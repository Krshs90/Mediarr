import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ArtistDetail from './ArtistDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type {
  MusicAlbumDto,
  MusicLibraryDetailDto,
  MusicQualityProfileDto,
  UserDto,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      musicArtistDetail: vi.fn(),
      musicReleasesSearch: vi.fn(),
      setArtistMonitored: vi.fn(),
      setArtistQualityProfile: vi.fn(),
      musicQualityProfiles: vi.fn(),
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

const PROFILE: MusicQualityProfileDto = {
  id: 'qp-1',
  name: 'Lossless',
  isDefault: false,
  qualities: [{ format: 'flac' }],
  upgradeAllowed: true,
  createdAt: '2026-12-15T00:00:00.000Z',
};

function albumDto(overrides: Partial<MusicAlbumDto> = {}): MusicAlbumDto {
  return {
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
    ...overrides,
  };
}

function detailFixture(
  overrides: Partial<MusicLibraryDetailDto> = {},
): MusicLibraryDetailDto {
  return {
    artist: {
      id: 'artist-1',
      artistMbid: 'b10bbbfc-cf9e-42e4-be9e-49eafdd54694',
      name: 'The Beatels',
      sortName: 'Beatels, The',
      monitored: true,
      path: '/data/media/music/The Beatels',
      qualityProfileId: null,
      artworkUrl: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    albums: [albumDto()],
    ...overrides,
  };
}

function renderDetail(user: UserDto = ADMIN) {
  vi.mocked(api.me).mockResolvedValue({ user });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/music/artists/artist-1']}>
          <Routes>
            <Route path="/music/artists/:id" element={<ArtistDetail />} />
            <Route path="/music" element={<p>Music grid</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.musicArtistDetail).mockReset();
  vi.mocked(api.musicReleasesSearch).mockReset();
  vi.mocked(api.setArtistMonitored).mockReset();
  vi.mocked(api.setArtistQualityProfile).mockReset();
  vi.mocked(api.musicQualityProfiles).mockReset();
  // Defaults: a loaded detail, empty profile list and search results.
  vi.mocked(api.musicArtistDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.musicReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.musicQualityProfiles).mockResolvedValue([]);
  vi.mocked(api.setArtistMonitored).mockResolvedValue({ artistId: 'artist-1', monitored: false });
  vi.mocked(api.setArtistQualityProfile).mockResolvedValue({
    artistId: 'artist-1',
    profileId: null,
  });
});

describe('artist detail page (issue #42)', () => {
  it('renders the artist header with MBID, path and album count', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'The Beatels' })).toBeInTheDocument();
    expect(screen.getByText('1 album')).toBeInTheDocument();
    expect(
      screen.getByText('MBID b10bbbfc-cf9e-42e4-be9e-49eafdd54694'),
    ).toBeInTheDocument();
    expect(screen.getByText('/data/media/music/The Beatels')).toBeInTheDocument();
  });

  it('links albums to the album detail route and back to the grid', async () => {
    renderDetail();

    const albumLink = await screen.findByRole('link', { name: 'Please Please Me' });
    expect(albumLink).toHaveAttribute('href', '/music/albums/album-1');
    expect(screen.getByRole('link', { name: '← Back to music' })).toHaveAttribute(
      'href',
      '/music',
    );
  });

  it('shows the empty-albums state', async () => {
    vi.mocked(api.musicArtistDetail).mockResolvedValue(detailFixture({ albums: [] }));
    renderDetail();

    expect(
      await screen.findByText(
        'No albums tracked yet — import the music library to fill this artist in.',
      ),
    ).toBeInTheDocument();
  });

  it('answers 404 with a specific sentence', async () => {
    vi.mocked(api.musicArtistDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    renderDetail();

    expect(await screen.findByText('Artist not found.')).toBeInTheDocument();
  });
});

describe('artist detail admin flows (issue #42)', () => {
  it('toggles artist monitoring', async () => {
    const user = userEvent.setup();
    renderDetail();

    const toggle = await screen.findByRole('button', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(api.setArtistMonitored).toHaveBeenCalledWith('artist-1', false);
  });

  it('assigns a quality profile and resets to the default', async () => {
    const user = userEvent.setup();
    vi.mocked(api.musicQualityProfiles).mockResolvedValue([PROFILE]);
    renderDetail();

    const select = await screen.findByRole('combobox', { name: 'Quality profile' });
    // The select stays disabled until the profile list lands — wait for an
    // option before interacting.
    await screen.findByRole('option', { name: 'Lossless' });
    await user.selectOptions(select, 'qp-1');
    expect(api.setArtistQualityProfile).toHaveBeenCalledWith('artist-1', 'qp-1');

    await user.selectOptions(select, '');
    expect(api.setArtistQualityProfile).toHaveBeenCalledWith('artist-1', null);
  });

  it('shows a management failure as inline text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setArtistMonitored).mockRejectedValue(
      new ApiError(404, { error: 'artist_not_found' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Monitored' }));
    expect(await screen.findByText('Artist not found.')).toBeInTheDocument();
  });

  it('hides the management controls from non-admin users', async () => {
    renderDetail(VIEWER);

    expect(await screen.findByRole('heading', { name: 'The Beatels' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Monitored' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Quality profile' })).not.toBeInTheDocument();
  });
});

describe('artist release search (issue #42)', () => {
  it('searches with the artist name prefilled', async () => {
    const user = userEvent.setup();
    vi.mocked(api.musicReleasesSearch).mockResolvedValue({
      results: [
        {
          guid: 'r1',
          title: 'The Beatels - Please Please Me (1963) [FLAC]',
          size: 209_715_200,
          seeders: 12,
          leechers: null,
          category: 3000,
          downloadUrl: 'https://example.invalid/nzb',
        },
      ],
      errors: [],
    });
    renderDetail();

    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('The Beatels');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.musicReleasesSearch).toHaveBeenCalledWith('The Beatels');
    expect(
      await screen.findByText('The Beatels - Please Please Me (1963) [FLAC]'),
    ).toBeInTheDocument();
  });
});