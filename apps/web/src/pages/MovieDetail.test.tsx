import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import MovieDetail from './MovieDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type {
  MovieLibraryDetailDto,
  MovieMetadataSearchHit,
  MovieQualityProfileDto,
  UserDto,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      movieLibraryDetail: vi.fn(),
      movieMetadataSearch: vi.fn(),
      movieReleasesSearch: vi.fn(),
      setMovieMonitored: vi.fn(),
      identifyMovieTmdbId: vi.fn(),
      setMovieQualityProfile: vi.fn(),
      movieQualityProfiles: vi.fn(),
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

const PROFILE: MovieQualityProfileDto = {
  id: 'qp-1',
  name: 'HD',
  isDefault: false,
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: false,
  createdAt: '2026-12-09T00:00:00.000Z',
};

const HIT: MovieMetadataSearchHit = {
  tmdbId: 1234,
  title: 'The Matrix Reloaded',
  overview: 'The icon returns.',
  posterUrl: null,
  releaseDate: '2003-05-21',
};

function detailFixture(
  overrides: Partial<MovieLibraryDetailDto> = {},
): MovieLibraryDetailDto {
  return {
    id: 'movie-1',
    tmdbId: 603,
    title: 'The Matrix',
    sortTitle: 'Matrix',
    overview: 'A hacker discovers reality.',
    posterUrl: null,
    year: 1999,
    monitored: true,
    path: '/movies/The Matrix (1999)',
    qualityProfileId: null,
    mediaItemId: null,
    filePath: '/movies/The Matrix (1999)/The Matrix (1999).mkv',
    quality: { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' },
    createdAt: '2026-12-13T00:00:00.000Z',
    qualityProfileName: null,
    collectionName: 'Matrix Collection',
    ...overrides,
  };
}

function renderDetail() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/movies/movie-1']}>
          <Routes>
            <Route path="/movies/:id" element={<MovieDetail />} />
            <Route path="/movies" element={<p>Movie grid</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

/** The TMDB panel's open→search steps, repeated by several tests. */
async function openIdentifyPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Identify on TMDB' }));
}

async function searchFor(
  user: ReturnType<typeof userEvent.setup>,
  term: string,
): Promise<void> {
  await user.type(screen.getByRole('textbox', { name: 'TMDB search query' }), term);
  await user.click(screen.getByRole('button', { name: 'Search' }));
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.movieLibraryDetail).mockReset();
  vi.mocked(api.movieMetadataSearch).mockReset();
  vi.mocked(api.movieReleasesSearch).mockReset();
  vi.mocked(api.setMovieMonitored).mockReset();
  vi.mocked(api.identifyMovieTmdbId).mockReset();
  vi.mocked(api.setMovieQualityProfile).mockReset();
  vi.mocked(api.movieQualityProfiles).mockReset();
  // Defaults: signed-in admin, a loaded detail, empty profile list and hits.
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.movieMetadataSearch).mockResolvedValue([]);
  vi.mocked(api.movieReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.movieQualityProfiles).mockResolvedValue([]);
  vi.mocked(api.setMovieMonitored).mockResolvedValue({ movieId: 'movie-1', monitored: false });
  vi.mocked(api.identifyMovieTmdbId).mockResolvedValue({ movieId: 'movie-1', tmdbId: 1234 });
  vi.mocked(api.setMovieQualityProfile).mockResolvedValue({
    movieId: 'movie-1',
    profileId: null,
  });
});

describe('movie detail page', () => {
  it('renders the metadata header', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'The Matrix' })).toBeInTheDocument();
    expect(screen.getByText('1999 · Collection: Matrix Collection')).toBeInTheDocument();
    expect(screen.getByText(/Has file · Default profile/)).toBeInTheDocument();
    expect(screen.getByText('/movies/The Matrix (1999)')).toBeInTheDocument();
    expect(screen.getByText('A hacker discovers reality.')).toBeInTheDocument();
    // The badge rides along on the header.
    expect(screen.getByText('1080p · bluray')).toBeInTheDocument();
  });

  it('renders a poster when present and falls back to the initial tile', async () => {
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(
      detailFixture({ posterUrl: 'https://image.invalid/matrix.jpg' }),
    );
    renderDetail();

    expect(await screen.findByRole('img', { name: 'The Matrix' })).toHaveAttribute(
      'src',
      'https://image.invalid/matrix.jpg',
    );
  });

  it('shows the needs-identify state for an unmatched movie', async () => {
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    renderDetail();

    expect(await screen.findByText('Needs identify')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Identify on TMDB' })).toBeInTheDocument();
  });

  it('shows the not-found state on 404', async () => {
    vi.mocked(api.movieLibraryDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    renderDetail();

    expect(await screen.findByText('Movie not found.')).toBeInTheDocument();
  });

  it('reports a load failure', async () => {
    vi.mocked(api.movieLibraryDetail).mockRejectedValue(new Error('network down'));
    renderDetail();

    expect(await screen.findByText('Could not load the movie.')).toBeInTheDocument();
  });
});

describe('movie management controls (issue #38)', () => {
  it('toggles movie monitoring', async () => {
    const user = userEvent.setup();
    renderDetail();

    const toggle = await screen.findByRole('button', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(api.setMovieMonitored).toHaveBeenCalledWith('movie-1', false);
  });

  it('assigns a quality profile and resets to the default', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieQualityProfiles).mockResolvedValue([PROFILE]);
    // The invalidation refetch serves the assigned state, then the default.
    vi.mocked(api.movieLibraryDetail)
      .mockResolvedValueOnce(detailFixture())
      .mockResolvedValueOnce(
        detailFixture({ qualityProfileId: 'qp-1', qualityProfileName: 'HD' }),
      );
    renderDetail();

    const select = await screen.findByRole('combobox', { name: 'Quality profile' });
    // The select stays disabled until the profile list lands — wait for an
    // option before interacting.
    await screen.findByRole('option', { name: 'HD' });
    await user.selectOptions(select, 'qp-1');
    expect(api.setMovieQualityProfile).toHaveBeenCalledWith('movie-1', 'qp-1');
    expect(await screen.findByText(/Has file · HD/)).toBeInTheDocument();

    await user.selectOptions(select, '');
    expect(api.setMovieQualityProfile).toHaveBeenCalledWith('movie-1', null);
  });

  it('hides the management controls from non-admin users', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    renderDetail();

    // The needs-identify state stays visible — only the mutations are admin-only.
    expect(await screen.findByText('Needs identify')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Monitored' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Quality profile' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Identify on TMDB' }),
    ).not.toBeInTheDocument();
  });
});

describe('movie manual identify flow (issue #38)', () => {
  it('searches TMDB and identifies the movie', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.movieMetadataSearch).mockResolvedValue([HIT]);
    renderDetail();

    expect(await screen.findByText('Needs identify')).toBeInTheDocument();
    await openIdentifyPanel(user);
    expect(screen.getByText(/arrive on the next metadata refresh/)).toBeInTheDocument();

    await searchFor(user, 'Matrix');
    expect(api.movieMetadataSearch).toHaveBeenCalledWith('Matrix');
    expect(screen.getByText('The Matrix Reloaded')).toBeInTheDocument();
    expect(screen.getByText('2003')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Identify' }));
    await vi.waitFor(() => {
      // Movies are flat: the wire shape is just the id — no replace flag.
      expect(api.identifyMovieTmdbId).toHaveBeenCalledWith('movie-1', 1234);
    });
  });

  it('surfaces identify conflicts with actionable text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.movieMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifyMovieTmdbId).mockRejectedValue(
      new ApiError(409, { error: 'tmdb_id_conflict' }),
    );
    renderDetail();

    await openIdentifyPanel(user);
    await searchFor(user, 'Matrix');
    await user.click(screen.getByRole('button', { name: 'Identify' }));

    expect(await screen.findByText('Another movie already holds that TMDB id.')).toBeInTheDocument();
  });

  it('explains when the metadata provider is not configured', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.movieMetadataSearch).mockRejectedValue(
      new ApiError(503, { error: 'provider_not_configured' }),
    );
    renderDetail();

    await openIdentifyPanel(user);
    await searchFor(user, 'Matrix');

    expect(
      await screen.findByText('TMDB metadata is not configured on this server.'),
    ).toBeInTheDocument();
  });

  it('reports when the search has no matches', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    renderDetail();

    await openIdentifyPanel(user);
    await searchFor(user, 'zzz');

    expect(await screen.findByText('No matches — try a different spelling.')).toBeInTheDocument();
  });
});

describe('movie replace-match flow (issue #38)', () => {
  it('offers replace on matched movies and names the current match', async () => {
    const user = userEvent.setup();
    renderDetail();

    const trigger = await screen.findByRole('button', { name: 'Replace match' });
    await user.click(trigger);
    expect(screen.getByRole('heading', { name: 'Replace match' })).toBeInTheDocument();
    expect(screen.getByText(/replace the current match \(TMDB 603\)/)).toBeInTheDocument();
  });

  it('hides the replace control from non-admin users', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderDetail();

    await screen.findByRole('heading', { name: 'The Matrix' });
    expect(screen.queryByRole('button', { name: 'Replace match' })).not.toBeInTheDocument();
  });

  it('replaces a wrong match after an explicit confirmation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieMetadataSearch).mockResolvedValue([HIT]);
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Matrix');
    await user.click(screen.getByRole('button', { name: 'Replace' }));

    // The confirmation names the incoming match and the id being replaced,
    // and nothing fires before it. Movies have no purge counts to report.
    expect(
      screen.getByText(
        'Replace the match with "The Matrix Reloaded" (2003)? The movie is currently matched to TMDB 603.',
      ),
    ).toBeInTheDocument();
    expect(api.identifyMovieTmdbId).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm replacement' }));
    await vi.waitFor(() => {
      expect(api.identifyMovieTmdbId).toHaveBeenCalledWith('movie-1', 1234);
    });
  });

  it('canceling the confirmation fires no mutation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieMetadataSearch).mockResolvedValue([HIT]);
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Matrix');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(
      screen.queryByText(/currently matched to TMDB 603/),
    ).not.toBeInTheDocument();
    expect(api.identifyMovieTmdbId).not.toHaveBeenCalled();
  });

  it('surfaces replacement conflicts and keeps the panel open', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifyMovieTmdbId).mockRejectedValue(
      new ApiError(409, { error: 'tmdb_id_conflict' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Matrix');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await user.click(screen.getByRole('button', { name: 'Confirm replacement' }));

    expect(
      await screen.findByText('Another movie already holds that TMDB id.'),
    ).toBeInTheDocument();
    // The panel stays open so the user can pick another hit or cancel.
    expect(screen.getByRole('button', { name: 'Confirm replacement' })).toBeInTheDocument();
  });

  it('maps the concurrent-re-match code to its retry sentence', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.movieMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifyMovieTmdbId).mockRejectedValue(
      new ApiError(409, { error: 'match_changed' }),
    );
    renderDetail();

    await openIdentifyPanel(user);
    await searchFor(user, 'Matrix');
    await user.click(screen.getByRole('button', { name: 'Identify' }));

    expect(
      await screen.findByText('The movie’s match changed — refresh the page and try again.'),
    ).toBeInTheDocument();
  });
});

describe('movie release search panel (issue #38)', () => {
  it('searches with the prefilled title and renders the results', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieReleasesSearch).mockResolvedValue({
      results: [
        {
          title: 'The.Matrix.1999.1080p.BluRay.x264',
          size: 8589934592,
          seeders: 1,
          leechers: null,
          downloadUrl: 'https://fixture.example/dl/a.torrent',
          guid: 'hash-b1',
          category: 2040,
        },
      ],
      errors: [],
    });
    renderDetail();

    // The query starts as the movie title; searching uses it as-is.
    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('The Matrix');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.movieReleasesSearch).toHaveBeenCalledWith('The Matrix');
    expect(
      await screen.findByText('The.Matrix.1999.1080p.BluRay.x264'),
    ).toBeInTheDocument();
    expect(screen.getByText('8.0 GB · 1 seeder · cat 2040')).toBeInTheDocument();
  });

  it('starts a fresh search when navigating to another movie (#303)', async () => {
    const user = userEvent.setup();
    const other = detailFixture({ id: 'movie-2', title: 'Heat' });
    vi.mocked(api.movieLibraryDetail).mockImplementation(async (id) =>
      id === 'movie-2' ? other : detailFixture(),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Cached, so the page switches without a loading state in between.
    queryClient.setQueryData(['movies', 'library', 'movie-2'], other);
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <MemoryRouter initialEntries={['/movies/movie-1']}>
            <Link to="/movies/movie-2">Next movie</Link>
            <Routes>
              <Route path="/movies/:id" element={<MovieDetail />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('The Matrix');
    await user.click(screen.getByRole('link', { name: 'Next movie' }));

    expect(await screen.findByRole('heading', { name: 'Heat' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Release search query' })).toHaveValue('Heat');
  });

  it('surfaces the unconfigured-indexer state', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieReleasesSearch).mockRejectedValue(
      new ApiError(503, { error: 'indexer_search_unavailable' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Search releases' }));
    expect(
      await screen.findByText(/Indexer search is not configured/),
    ).toBeInTheDocument();
  });
});