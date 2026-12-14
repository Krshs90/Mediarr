import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Movies from './Movies';
import { api } from '../lib/api';
import type {
  MovieDto,
  MovieLibraryItemDto,
  MovieLibraryListResponse,
  MovieWantedResponse,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { movieLibrary: vi.fn(), movieWanted: vi.fn() },
  };
});

function movieItem(overrides: Partial<MovieLibraryItemDto> = {}): MovieLibraryItemDto {
  return {
    id: 'movie-1',
    title: 'The Matrix',
    tmdbId: 603,
    year: 1999,
    posterUrl: null,
    monitored: true,
    qualityProfileId: null,
    qualityProfileName: null,
    filePath: null,
    quality: null,
    ...overrides,
  };
}

function movieDto(overrides: Partial<MovieDto> = {}): MovieDto {
  return {
    id: 'movie-9',
    tmdbId: 603,
    title: 'The Matrix',
    sortTitle: null,
    overview: null,
    posterUrl: null,
    year: 1999,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    filePath: null,
    quality: null,
    createdAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
}

// One matched movie (poster, badge, year) and one needs-identify movie (no
// poster, no provider id, ungraded) — the two grid states together.
const LIBRARY: MovieLibraryListResponse = {
  movies: [
    movieItem({
      posterUrl: 'https://image.invalid/matrix.jpg',
      quality: { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' },
    }),
    movieItem({
      id: 'movie-2',
      title: 'Inception',
      tmdbId: null,
      year: 2010,
    }),
  ],
};

const WANTED: MovieWantedResponse = {
  missing: [movieDto({ id: 'movie-9', title: 'Oppenheimer', year: 2023 })],
  upgradeCandidates: [
    movieDto({
      id: 'movie-8',
      title: 'Interstellar',
      year: 2014,
      filePath: '/movies/Interstellar (2014)/Interstellar (2014).mkv',
      quality: { resolution: '720p', source: 'web', gradedFrom: 'filename' },
    }),
  ],
};

function renderMovies() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Movies />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The grid is the default view; the wanted list lives behind the toggle. */
async function openWantedView(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Wanted' }));
}

beforeEach(() => {
  vi.mocked(api.movieLibrary).mockReset();
  vi.mocked(api.movieWanted).mockReset();
  // Sensible defaults so tests that do not exercise a view stay quiet.
  vi.mocked(api.movieLibrary).mockResolvedValue({ movies: [] });
  vi.mocked(api.movieWanted).mockResolvedValue({ missing: [], upgradeCandidates: [] });
});

describe('movies library grid (issue #38)', () => {
  it('renders the movie grid by default with titles, years and badges', async () => {
    vi.mocked(api.movieLibrary).mockResolvedValue(LIBRARY);
    renderMovies();

    expect(await screen.findByText('The Matrix')).toBeInTheDocument();
    expect(screen.getByText('Inception')).toBeInTheDocument();
    expect(screen.getByText('1999')).toBeInTheDocument();
    expect(screen.getByText('1080p · bluray')).toBeInTheDocument();
    // The ungraded movie shows its year and no badge.
    expect(screen.getByText('2010')).toBeInTheDocument();
  });

  it('shows the needs-identify pill only for unmatched movies', async () => {
    vi.mocked(api.movieLibrary).mockResolvedValue(LIBRARY);
    renderMovies();

    expect(await screen.findByText('Needs identify')).toBeInTheDocument();
    expect(screen.getAllByText('Needs identify')).toHaveLength(1);
  });

  it('renders poster images and falls back to initial tiles', async () => {
    vi.mocked(api.movieLibrary).mockResolvedValue(LIBRARY);
    renderMovies();

    // Inception has no poster — the fallback tile shows its initial.
    expect(await screen.findByText('I')).toBeInTheDocument();
    const poster = screen.getByRole('img', { name: 'The Matrix' });
    expect(poster).toHaveAttribute('src', 'https://image.invalid/matrix.jpg');
  });

  it('links every card to its movie detail route', async () => {
    vi.mocked(api.movieLibrary).mockResolvedValue(LIBRARY);
    renderMovies();

    await screen.findByText('The Matrix');
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/movies/movie-1',
      '/movies/movie-2',
    ]);
  });

  it('shows the empty-library state', async () => {
    renderMovies();

    expect(await screen.findByText('No movies tracked yet.')).toBeInTheDocument();
  });

  it('reports a movie load failure', async () => {
    vi.mocked(api.movieLibrary).mockRejectedValue(new Error('network down'));
    renderMovies();

    expect(await screen.findByText('Could not load your movies.')).toBeInTheDocument();
  });
});

describe('movies wanted view (issue #38)', () => {
  it('renders the missing list and upgrade candidates behind the toggle', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieLibrary).mockResolvedValue(LIBRARY);
    vi.mocked(api.movieWanted).mockResolvedValue(WANTED);
    renderMovies();

    expect(await screen.findByText('The Matrix')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wanted' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await openWantedView(user);
    expect(await screen.findByText('Oppenheimer (2023)')).toBeInTheDocument();
    expect(screen.getByText('Interstellar (2014)')).toBeInTheDocument();
    // The candidate row carries the stored grade; the missing row has none.
    expect(screen.getByText('720p · web')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wanted' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByText('The Matrix')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Library' }));
    expect(await screen.findByText('The Matrix')).toBeInTheDocument();
  });

  it('links wanted rows to the movie detail route', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieWanted).mockResolvedValue(WANTED);
    renderMovies();
    await openWantedView(user);

    const rowLink = await screen.findByRole('link', { name: 'Oppenheimer (2023)' });
    expect(rowLink).toHaveAttribute('href', '/movies/movie-9');
  });

  it('shows both empty states when nothing is wanted', async () => {
    const user = userEvent.setup();
    renderMovies();
    await openWantedView(user);

    expect(
      await screen.findByText('Nothing missing — every monitored movie has a file.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText("No upgrade candidates — every graded file meets its profile's cutoff."),
    ).toBeInTheDocument();
  });

  it('reports a wanted load failure', async () => {
    const user = userEvent.setup();
    vi.mocked(api.movieWanted).mockRejectedValue(new Error('network down'));
    renderMovies();
    await openWantedView(user);

    expect(await screen.findByText('Could not load your wanted list.')).toBeInTheDocument();
  });
});