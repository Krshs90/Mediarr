import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Music from './Music';
import { api } from '../lib/api';
import type {
  MusicArtistDto,
  MusicLibraryListResponse,
  MusicWantedResponse,
  MusicWantedTrackDto,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { musicLibrary: vi.fn(), musicWanted: vi.fn() },
  };
});

function artistDto(overrides: Partial<MusicArtistDto> = {}): MusicArtistDto {
  return {
    id: 'artist-1',
    artistMbid: 'b10bbbfc-cf9e-42e4-be9e-49eafdd54694',
    name: 'The Beatels',
    sortName: 'Beatels, The',
    monitored: true,
    path: null,
    qualityProfileId: null,
    artworkUrl: null,
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function wantedTrack(overrides: Partial<MusicWantedTrackDto> = {}): MusicWantedTrackDto {
  return {
    id: 'track-1',
    albumId: 'album-1',
    discNumber: 1,
    trackNumber: 1,
    title: 'Love Me Do',
    durationMs: 124_000,
    isrc: null,
    mediaItemId: 'mi-1',
    filePath: '/data/media/music/album/01 - Love Me Do.mp3',
    quality: { format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' },
    artistName: 'The Beatels',
    albumTitle: 'Please Please Me',
    ...overrides,
  };
}

// One monitored artist and one unmonitored artist — the two grid states.
const LIBRARY: MusicLibraryListResponse = {
  artists: [artistDto(), artistDto({ id: 'artist-2', name: 'Akon', monitored: false })],
};

const WANTED: MusicWantedResponse = {
  upgradeCandidates: [
    wantedTrack(),
    wantedTrack({
      id: 'track-2',
      albumId: 'album-2',
      trackNumber: null,
      title: null,
      quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' },
      artistName: 'AFI',
      albumTitle: 'Bodies',
    }),
  ],
};

function renderMusic() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Music />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The grid is the default view; the wanted list lives behind the toggle. */
async function openWantedView(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Wanted' }));
}

beforeEach(() => {
  vi.mocked(api.musicLibrary).mockReset();
  vi.mocked(api.musicWanted).mockReset();
  // Sensible defaults so tests that do not exercise a view stay quiet.
  vi.mocked(api.musicLibrary).mockResolvedValue({ artists: [] });
  vi.mocked(api.musicWanted).mockResolvedValue({ upgradeCandidates: [] });
});

describe('music artist grid (issue #42)', () => {
  it('renders the artist grid by default with initial tiles', async () => {
    vi.mocked(api.musicLibrary).mockResolvedValue(LIBRARY);
    renderMusic();

    expect(await screen.findByText('The Beatels')).toBeInTheDocument();
    expect(screen.getByText('Akon')).toBeInTheDocument();
    // No artwork linked — every card is an initial tile (#172 fallback).
    expect(screen.getByText('T')).toBeInTheDocument();
    expect(screen.getByText('A')).toBeInTheDocument();
  });

  it('renders media-server artwork when the artist row carries an artworkUrl (#172)', async () => {
    vi.mocked(api.musicLibrary).mockResolvedValue({
      artists: [artistDto({ artworkUrl: '/api/v1/media-servers/items/mi-9/artwork' })],
    });
    renderMusic();

    await screen.findByText('The Beatels');
    // The image is decorative (alt=""), so it carries no accessible role —
    // query the DOM directly.
    const image = document.querySelector('img');
    expect(image).not.toBeNull();
    expect(image).toHaveAttribute('src', '/api/v1/media-servers/items/mi-9/artwork');
    // The image replaces the initial tile, it doesn't stack on it.
    expect(screen.queryByText('T')).not.toBeInTheDocument();
  });

  it('links every card to its artist detail route', async () => {
    vi.mocked(api.musicLibrary).mockResolvedValue(LIBRARY);
    renderMusic();

    await screen.findByText('The Beatels');
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/music/artists/artist-1',
      '/music/artists/artist-2',
    ]);
  });

  it('shows the empty-library state', async () => {
    renderMusic();

    expect(await screen.findByText('No artists tracked yet.')).toBeInTheDocument();
  });

  it('reports a library load failure', async () => {
    vi.mocked(api.musicLibrary).mockRejectedValue(new Error('network down'));
    renderMusic();

    expect(await screen.findByText('Could not load your music library.')).toBeInTheDocument();
  });
});

describe('music wanted view (issue #42)', () => {
  it('renders the upgrade candidates behind the toggle', async () => {
    const user = userEvent.setup();
    vi.mocked(api.musicLibrary).mockResolvedValue(LIBRARY);
    vi.mocked(api.musicWanted).mockResolvedValue(WANTED);
    renderMusic();

    expect(await screen.findByText('The Beatels')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wanted' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await openWantedView(user);
    expect(await screen.findByText('The Beatels — Please Please Me')).toBeInTheDocument();
    expect(screen.getByText('AFI — Bodies')).toBeInTheDocument();
    // The row carries the stored format grade and the track position.
    expect(screen.getByText('01 · Love Me Do')).toBeInTheDocument();
    expect(screen.getByText('MP3')).toBeInTheDocument();
    expect(screen.getByText('FLAC')).toBeInTheDocument();
    // An unnumbered, untitled track still names its album context.
    expect(screen.getByText('Unknown title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wanted' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'Library' }));
    expect(await screen.findByText('The Beatels')).toBeInTheDocument();
  });

  it('links wanted rows to the album detail route', async () => {
    const user = userEvent.setup();
    vi.mocked(api.musicWanted).mockResolvedValue(WANTED);
    renderMusic();
    await openWantedView(user);

    const rowLinks = await screen.findAllByRole('link');
    expect(rowLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/music/albums/album-1',
      '/music/albums/album-2',
    ]);
  });

  it('shows the empty state when nothing is wanted', async () => {
    const user = userEvent.setup();
    renderMusic();
    await openWantedView(user);

    expect(
      await screen.findByText(
        "No upgrade candidates — every graded track meets its artist's profile cutoff.",
      ),
    ).toBeInTheDocument();
  });

  it('reports a wanted load failure', async () => {
    const user = userEvent.setup();
    vi.mocked(api.musicWanted).mockRejectedValue(new Error('network down'));
    renderMusic();
    await openWantedView(user);

    expect(await screen.findByText('Could not load your wanted list.')).toBeInTheDocument();
  });
});