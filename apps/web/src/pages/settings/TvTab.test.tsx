import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TvTab from './TvTab';
import { api } from '../../lib/api';
import { AuthProvider } from '../../lib/auth';
import { EPISODE_NAMING_DEFAULT_FORMAT } from '@mediarr/shared';
import type { TvCalendarEpisodeDto, TvQualityProfileDto, UserDto } from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      qualityProfiles: vi.fn(),
      episodeNaming: vi.fn(),
      tvMissing: vi.fn(),
      previewEpisodeNaming: vi.fn(),
      filenameAttribution: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-18T00:00:00.000Z',
};

const VIEWER: UserDto = {
  id: 'u2',
  username: 'viewer',
  role: 'user',
  createdAt: '2026-12-18T00:00:00.000Z',
};

const PROFILE: TvQualityProfileDto = {
  id: 'qp-1',
  name: 'HD-1080p',
  isDefault: false,
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: true,
  createdAt: '2026-12-18T00:00:00.000Z',
};

const EPISODE: TvCalendarEpisodeDto = {
  episodeId: 'ep-1',
  seriesId: 's1',
  seriesTitle: 'Inside Job',
  seasonNumber: 1,
  episodeNumber: '1',
  title: 'Pilot',
  airDate: '2026-12-01T00:00:00.000Z',
  stillUrl: null,
  monitored: true,
  hasFile: false,
  quality: null,
};

function renderTvTab() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TvTab />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

/** The admin defaults every admin-side test builds on. */
function mockAdminData() {
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE]);
  vi.mocked(api.episodeNaming).mockResolvedValue({ format: EPISODE_NAMING_DEFAULT_FORMAT });
  vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [] });
  vi.mocked(api.filenameAttribution).mockResolvedValue({ enabled: false });
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.qualityProfiles).mockReset();
  vi.mocked(api.episodeNaming).mockReset();
  vi.mocked(api.tvMissing).mockReset();
  vi.mocked(api.previewEpisodeNaming).mockReset();
  vi.mocked(api.filenameAttribution).mockReset();
});

describe('TvTab', () => {
  it('renders the TV sections for admins', async () => {
    mockAdminData();
    renderTvTab();

    expect(await screen.findByText('HD-1080p')).toBeInTheDocument();
    expect(screen.getByLabelText('Format')).toHaveValue(EPISODE_NAMING_DEFAULT_FORMAT);
    expect(
      screen.getByText('No missing episodes to preview right now.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('switch', {
        name: 'Use filename as series attribution fallback',
        checked: false,
      }),
    ).toBeInTheDocument();
  });

  it('shows the admin gating for non-admins', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderTvTab();

    expect(await screen.findByText('Only admins can manage quality profiles.')).toBeInTheDocument();
    expect(screen.getByText('Only admins can configure episode naming.')).toBeInTheDocument();
    expect(
      screen.getByText('Only admins can configure series attribution.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('HD-1080p')).not.toBeInTheDocument();
  });

  it('previews the stored format against a tracked episode', async () => {
    mockAdminData();
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [EPISODE] });
    vi.mocked(api.previewEpisodeNaming).mockResolvedValue({
      episodeId: 'ep-1',
      fileName: 'Inside Job - S01E01 - Pilot.mkv',
      path: '/tv/Inside Job',
    });
    renderTvTab();

    // The debounced server-side preview lands inside the default wait window.
    expect(
      await screen.findByText('/tv/Inside Job', {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(vi.mocked(api.previewEpisodeNaming)).toHaveBeenCalledWith(
      'ep-1',
      EPISODE_NAMING_DEFAULT_FORMAT,
    );
  });
});