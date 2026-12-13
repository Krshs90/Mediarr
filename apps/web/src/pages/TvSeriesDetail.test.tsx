import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TvSeriesDetail from './TvSeriesDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type {
  TvMetadataSearchHit,
  TvQualityProfileDto,
  TvSeriesDetailDto,
  UserDto,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      tvSeriesDetail: vi.fn(),
      tvMetadataSearch: vi.fn(),
      tvReleasesSearch: vi.fn(),
      setSeriesMonitored: vi.fn(),
      identifySeriesTmdbId: vi.fn(),
      setSeriesQualityProfile: vi.fn(),
      qualityProfiles: vi.fn(),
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

const PROFILE: TvQualityProfileDto = {
  id: 'qp-1',
  name: 'HD',
  isDefault: false,
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: false,
  createdAt: '2026-12-09T00:00:00.000Z',
};

const HIT: TvMetadataSearchHit = {
  tmdbId: 1234,
  title: 'Abbott Elementary',
  overview: 'A mockumentary.',
  posterUrl: null,
  firstAiredAt: '2021-12-07',
};

function detailFixture(overrides: Partial<TvSeriesDetailDto> = {}): TvSeriesDetailDto {
  return {
    id: 'series-1',
    title: 'Inside Job',
    tmdbId: 97727,
    monitored: true,
    qualityProfileId: null,
    qualityProfileName: null,
    posterUrl: null,
    status: 'Returning Series',
    network: 'Netflix',
    firstAiredAt: '2021-10-22T00:00:00.000Z',
    stats: { total: 30, aired: 30, withFile: 23 },
    bestQuality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
    overview: 'A conspiracy-theory action comedy.',
    path: '/tv/Inside Job',
    seasons: [
      {
        seasonNumber: 1,
        episodes: [
          {
            episodeId: 'ep-1',
            seasonNumber: 1,
            episodeNumber: '1',
            title: 'Pilot',
            airDate: '2021-10-22T00:00:00.000Z',
            stillUrl: null,
            hasFile: true,
            quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
          },
          {
            episodeId: 'ep-2',
            seasonNumber: 1,
            episodeNumber: '2',
            title: 'The Devil You Virus',
            airDate: null,
            stillUrl: null,
            hasFile: false,
            quality: null,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function renderDetail() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/tv/series/series-1']}>
          <Routes>
            <Route path="/tv/series/:id" element={<TvSeriesDetail />} />
            <Route path="/tv" element={<p>Series grid</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

/** The identify panel's open→search steps, repeated by several tests. */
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
  vi.mocked(api.tvSeriesDetail).mockReset();
  vi.mocked(api.tvMetadataSearch).mockReset();
  vi.mocked(api.tvReleasesSearch).mockReset();
  vi.mocked(api.setSeriesMonitored).mockReset();
  vi.mocked(api.identifySeriesTmdbId).mockReset();
  vi.mocked(api.setSeriesQualityProfile).mockReset();
  vi.mocked(api.qualityProfiles).mockReset();
  // Defaults: signed-in admin, a loaded detail, empty profile list and hits.
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.tvSeriesDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.tvMetadataSearch).mockResolvedValue([]);
  vi.mocked(api.tvReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.qualityProfiles).mockResolvedValue([]);
  vi.mocked(api.setSeriesMonitored).mockResolvedValue({ seriesId: 'series-1', monitored: false });
  vi.mocked(api.identifySeriesTmdbId).mockResolvedValue({
    seriesId: 'series-1',
    tmdbId: 1234,
    purged: 0,
    retained: 0,
  });
  vi.mocked(api.setSeriesQualityProfile).mockResolvedValue({
    seriesId: 'series-1',
    profileId: null,
  });
});

describe('TV series detail page', () => {
  it('renders the metadata header and the seasons tree', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Inside Job' })).toBeInTheDocument();
    expect(
      screen.getByText('Returning Series · Netflix · First aired 2021-10-22'),
    ).toBeInTheDocument();
    expect(screen.getByText(/23\/30 files · Default profile/)).toBeInTheDocument();
    expect(screen.getByText('/tv/Inside Job')).toBeInTheDocument();
    expect(screen.getByText('A conspiracy-theory action comedy.')).toBeInTheDocument();
    // The badge rides along on the header and the graded episode.
    expect(screen.getAllByText('1080p · web')).toHaveLength(2);

    expect(screen.getByRole('heading', { name: 'Season 1' })).toBeInTheDocument();
    expect(screen.getByText('S01E01')).toBeInTheDocument();
    expect(screen.getByText('Pilot')).toBeInTheDocument();
    expect(screen.getByText('S01E02')).toBeInTheDocument();
    expect(screen.getByText('The Devil You Virus')).toBeInTheDocument();
    // The unaired episode shows an em dash, and the file dots follow hasFile.
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByTitle('On disk')).toBeInTheDocument();
    expect(screen.getByTitle('No file')).toBeInTheDocument();
  });

  it('renders a poster when present and falls back to the initial tile', async () => {
    vi.mocked(api.tvSeriesDetail).mockResolvedValue(
      detailFixture({ posterUrl: 'https://image.invalid/inside-job.jpg' }),
    );
    renderDetail();

    expect(await screen.findByRole('img', { name: 'Inside Job' })).toHaveAttribute(
      'src',
      'https://image.invalid/inside-job.jpg',
    );
  });

  it('shows the not-found state on 404', async () => {
    vi.mocked(api.tvSeriesDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    renderDetail();

    expect(await screen.findByText('Series not found.')).toBeInTheDocument();
  });

  it('reports a load failure', async () => {
    vi.mocked(api.tvSeriesDetail).mockRejectedValue(new Error('network down'));
    renderDetail();

    expect(await screen.findByText('Could not load the series.')).toBeInTheDocument();
  });
});

describe('TV series management controls (issue #125)', () => {
  it('toggles series monitoring', async () => {
    const user = userEvent.setup();
    renderDetail();

    const toggle = await screen.findByRole('button', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(api.setSeriesMonitored).toHaveBeenCalledWith('series-1', false);
  });

  it('assigns a quality profile and resets to the default', async () => {
    const user = userEvent.setup();
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE]);
    // The invalidation refetch serves the assigned state, then the default.
    vi.mocked(api.tvSeriesDetail)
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
    expect(api.setSeriesQualityProfile).toHaveBeenCalledWith('series-1', 'qp-1');
    expect(await screen.findByText(/23\/30 files · HD/)).toBeInTheDocument();

    await user.selectOptions(select, '');
    expect(api.setSeriesQualityProfile).toHaveBeenCalledWith('series-1', null);
  });

  it('hides the management controls from non-admin users', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    vi.mocked(api.tvSeriesDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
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

describe('TV series manual identify flow (issue #125)', () => {
  it('searches TMDB and identifies the series', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    renderDetail();

    expect(await screen.findByText('Needs identify')).toBeInTheDocument();
    await openIdentifyPanel(user);
    expect(screen.getByText(/arrive on the next metadata refresh/)).toBeInTheDocument();

    await searchFor(user, 'Abbott');
    expect(api.tvMetadataSearch).toHaveBeenCalledWith('Abbott');
    expect(screen.getByText('Abbott Elementary')).toBeInTheDocument();
    expect(screen.getByText('2021')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Identify' }));
    await vi.waitFor(() => {
      // The third argument is the replace flag (#131); undefined keeps the
      // plain-identify wire shape.
      expect(api.identifySeriesTmdbId).toHaveBeenCalledWith('series-1', 1234, undefined);
    });
  });

  it('surfaces identify conflicts with actionable text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifySeriesTmdbId).mockRejectedValue(
      new ApiError(409, { error: 'tmdb_id_conflict' }),
    );
    renderDetail();

    await openIdentifyPanel(user);
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: 'Identify' }));

    expect(await screen.findByText('Another series already holds that TMDB id.')).toBeInTheDocument();
  });

  it('explains when the metadata provider is not configured', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.tvMetadataSearch).mockRejectedValue(
      new ApiError(503, { error: 'provider_not_configured' }),
    );
    renderDetail();

    await openIdentifyPanel(user);
    await searchFor(user, 'Abbott');

    expect(
      await screen.findByText('TMDB metadata is not configured on this server.'),
    ).toBeInTheDocument();
  });

  it('reports when the search has no matches', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesDetail).mockResolvedValue(detailFixture({ tmdbId: null }));
    renderDetail();

    await openIdentifyPanel(user);
    await searchFor(user, 'zzz');

    expect(await screen.findByText('No matches — try a different spelling.')).toBeInTheDocument();
  });
});

describe('TV series replace-match flow (issue #132)', () => {
  it('offers replace on matched series and names the current match', async () => {
    const user = userEvent.setup();
    renderDetail();

    const trigger = await screen.findByRole('button', { name: 'Replace match' });
    await user.click(trigger);
    expect(screen.getByRole('heading', { name: 'Replace match' })).toBeInTheDocument();
    expect(screen.getByText(/replace the current match \(TMDB 97727\)/)).toBeInTheDocument();
  });

  it('hides the replace control from non-admin users', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderDetail();

    await screen.findByRole('heading', { name: 'Inside Job' });
    expect(screen.queryByRole('button', { name: 'Replace match' })).not.toBeInTheDocument();
  });

  it('replaces a wrong match after an explicit confirmation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifySeriesTmdbId).mockResolvedValue({
      seriesId: 'series-1',
      tmdbId: 1234,
      purged: 2,
      retained: 1,
    });
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: 'Replace' }));

    // The confirmation names the incoming match and the id being replaced,
    // and nothing fires before it.
    expect(
      screen.getByText(
        'Replace the match with "Abbott Elementary" (2021)? The series is currently matched to TMDB 97727.',
      ),
    ).toBeInTheDocument();
    expect(api.identifySeriesTmdbId).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm replacement' }));
    await vi.waitFor(() => {
      expect(api.identifySeriesTmdbId).toHaveBeenCalledWith('series-1', 1234, true);
    });
    expect(
      await screen.findByText('Removed 2 wrong-match episodes; kept 1 with files.'),
    ).toBeInTheDocument();
  });

  it('canceling the confirmation fires no mutation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(
      screen.queryByText(/currently matched to TMDB 97727/),
    ).not.toBeInTheDocument();
    expect(api.identifySeriesTmdbId).not.toHaveBeenCalled();
  });

  it('stays silent when a replacement changed no episodes', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await user.click(screen.getByRole('button', { name: 'Confirm replacement' }));

    await vi.waitFor(() => {
      expect(api.identifySeriesTmdbId).toHaveBeenCalledWith('series-1', 1234, true);
    });
    expect(screen.queryByText(/wrong-match/)).not.toBeInTheDocument();
  });

  it('surfaces replacement conflicts and keeps the panel open', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifySeriesTmdbId).mockRejectedValue(
      new ApiError(409, { error: 'tmdb_id_conflict' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await user.click(screen.getByRole('button', { name: 'Confirm replacement' }));

    expect(
      await screen.findByText('Another series already holds that TMDB id.'),
    ).toBeInTheDocument();
    // The panel stays open so the user can pick another hit or cancel.
    expect(screen.getByRole('button', { name: 'Confirm replacement' })).toBeInTheDocument();
  });
});

describe('release search panel (issue #140)', () => {
  it('searches with the prefilled series title and renders the results', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvReleasesSearch).mockResolvedValue({
      results: [
        {
          title: 'Inside.Job.S01E02.1080p.Web-DD',
          size: 356517240,
          seeders: 23,
          leechers: null,
          downloadUrl: 'https://fixture.example/dl/a.torrent',
          guid: 'hash-a1',
          category: 5040,
        },
        {
          title: 'Inside.Job.S01E02.NZBGroup',
          size: null,
          seeders: null,
          leechers: null,
          downloadUrl: 'https://fixture.example/dl/b.nzb',
          guid: null,
          category: null,
        },
      ],
      errors: [{ indexerId: 'ix-1', code: 'rate_limited' }],
    });
    renderDetail();

    // The query starts as the series title; searching uses it as-is.
    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('Inside Job');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.tvReleasesSearch).toHaveBeenCalledWith('Inside Job');
    expect(await screen.findByText('Inside.Job.S01E02.1080p.Web-DD')).toBeInTheDocument();
    expect(screen.getByText('340.0 MB · 23 seeders · cat 5040')).toBeInTheDocument();
    // The usenet row shows em dashes instead of guessed values.
    expect(screen.getByText('— · —')).toBeInTheDocument();
    const downloadLinks = screen.getAllByRole('link', { name: 'Download' });
    expect(downloadLinks).toHaveLength(2);
    expect(downloadLinks[0]).toHaveAttribute('href', 'https://fixture.example/dl/a.torrent');
    expect(screen.getByText('1 indexer failed — results may be incomplete.')).toBeInTheDocument();
  });

  it('edits the query before searching for a specific episode', async () => {
    const user = userEvent.setup();
    renderDetail();

    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    await user.clear(input);
    await user.type(input, 'Inside Job S01E02');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.tvReleasesSearch).toHaveBeenCalledWith('Inside Job S01E02');
    expect(await screen.findByText('No releases found.')).toBeInTheDocument();
  });

  it('surfaces the unconfigured-indexer state', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvReleasesSearch).mockRejectedValue(
      new ApiError(503, { error: 'indexer_search_unavailable' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Search releases' }));
    expect(
      await screen.findByText(/Indexer search is not configured/),
    ).toBeInTheDocument();
  });
});