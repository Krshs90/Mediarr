// Regression tests for #279: the settings managers seed their edit form's
// state from the edited row once (useState initializers), so clicking Edit on
// a second row without cancelling kept the first row's values — and Save then
// wrote them under the second row's id. Each form is keyed on the edited row
// id so switching targets remounts it; these tests pin that for all five
// managers the audit flagged: media servers, indexers, download clients, root
// folders and quality profiles.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MediaServersManager } from './MediaServersManager';
import { IndexersManager } from './IndexersManager';
import { DownloadClientsManager } from './DownloadClientsManager';
import { RootFoldersManager } from './RootFoldersManager';
import { QualityProfilesManager } from './QualityProfilesManager';
import { TV_QUALITY_PROFILES } from './module-config';
import { api } from '../../lib/api';
import type {
  DownloadAcquisitionDefaults,
  DownloadClientDto,
  IndexerDto,
  MediaServerDto,
  RootFolderDto,
  TvQualityProfileDto,
} from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      mediaServers: vi.fn(),
      updateMediaServer: vi.fn(),
      indexers: vi.fn(),
      indexerDefinitions: vi.fn(),
      updateIndexer: vi.fn(),
      downloadClients: vi.fn(),
      downloadClientDefaults: vi.fn(),
      updateDownloadClient: vi.fn(),
      rootFolders: vi.fn(),
      libraries: vi.fn(),
      updateRootFolder: vi.fn(),
      qualityProfiles: vi.fn(),
      updateQualityProfile: vi.fn(),
    },
  };
});

const TS = '2026-12-18T00:00:00.000Z';

const SERVER_A: MediaServerDto = {
  id: 'srv-a',
  name: 'Alpha',
  type: 'plex',
  url: 'http://alpha.local:32400',
  createdAt: TS,
  health: null,
};
const SERVER_B: MediaServerDto = {
  id: 'srv-b',
  name: 'Beta',
  type: 'jellyfin',
  url: 'http://beta.local:8096',
  createdAt: TS,
  health: null,
};

const INDEXER_A: IndexerDto = {
  id: 'idx-a',
  name: 'Alpha',
  protocol: 'torznab',
  definition: null,
  baseUrl: 'https://alpha.example.org/api',
  categories: [5040],
  enabled: true,
  createdAt: TS,
  health: null,
};
// A different protocol on purpose: the stale form would keep Alpha's
// Torznab shape (base URL, categories) instead of Beta's feed shape.
const INDEXER_B: IndexerDto = {
  id: 'idx-b',
  name: 'Beta',
  protocol: 'rss',
  definition: null,
  baseUrl: 'https://beta.example.org/rss',
  categories: [],
  enabled: true,
  createdAt: TS,
  health: null,
};

const CLIENT_A: DownloadClientDto = {
  id: 'dl-a',
  name: 'Alpha',
  type: 'transmission',
  url: 'http://alpha.local:9091',
  username: null,
  createdAt: TS,
  health: null,
  seedRatioLimit: 2,
  seedLimitMinutes: null,
  // Alpha carries one remote path mapping, Beta none — the mapping rows
  // re-seed from the stored row just like the seed limits do (#279 pattern).
  remotePathMappings: [{ clientPath: '/downloads', serverPath: '/data/torrents' }],
};
// Both seed limits differ on purpose — they re-seed from the stored row, so
// the stale form would carry Alpha's ratio into Beta's minutes field.
const CLIENT_B: DownloadClientDto = {
  id: 'dl-b',
  name: 'Beta',
  type: 'qbittorrent',
  url: 'http://beta.local:8080',
  username: null,
  createdAt: TS,
  health: null,
  seedRatioLimit: null,
  seedLimitMinutes: 300,
  remotePathMappings: [],
};

const DEFAULTS: DownloadAcquisitionDefaults = {
  defaultClients: { tv: null, movies: null, music: null, books: null },
  categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books' },
};

const FOLDER_A: RootFolderDto = {
  id: 'rf-a',
  moduleId: 'tv',
  path: '/media/tv-a',
  createdAt: TS,
};
const FOLDER_B: RootFolderDto = {
  id: 'rf-b',
  moduleId: 'movies',
  path: '/media/movies-b',
  createdAt: TS,
};

const PROFILE_A: TvQualityProfileDto = {
  id: 'qp-a',
  name: 'Alpha HD',
  isDefault: false,
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: true,
  createdAt: TS,
};
const PROFILE_B: TvQualityProfileDto = {
  id: 'qp-b',
  name: 'Beta UHD',
  isDefault: false,
  qualities: [{ resolution: '2160p', source: 'web' }],
  upgradeAllowed: false,
  createdAt: TS,
};

type UserEvent = ReturnType<typeof userEvent.setup>;

function renderManager(manager: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>{manager}</QueryClientProvider>,
  );
}

/** findAllByRole returns a plain array; the guard narrows the undefined a
 *  positional read can yield and fails loudly instead of clicking nothing. */
function rowItem<T>(items: readonly T[], index: number): T {
  const item = items.at(index);
  if (item === undefined) {
    throw new Error(`expected element ${index}, found ${items.length} matches`);
  }
  return item;
}

/** Clicks the Edit button of the row at `index` (rows render in list order). */
async function clickRowEdit(user: UserEvent, index: number): Promise<void> {
  const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
  expect(editButtons).toHaveLength(2);
  await user.click(rowItem(editButtons, index));
}

beforeEach(() => {
  vi.mocked(api.mediaServers).mockReset();
  vi.mocked(api.updateMediaServer).mockReset();
  vi.mocked(api.indexers).mockReset();
  vi.mocked(api.indexerDefinitions).mockReset();
  vi.mocked(api.updateIndexer).mockReset();
  vi.mocked(api.downloadClients).mockReset();
  vi.mocked(api.downloadClientDefaults).mockReset();
  vi.mocked(api.updateDownloadClient).mockReset();
  vi.mocked(api.rootFolders).mockReset();
  vi.mocked(api.libraries).mockReset();
  vi.mocked(api.updateRootFolder).mockReset();
  vi.mocked(api.qualityProfiles).mockReset();
  vi.mocked(api.updateQualityProfile).mockReset();
});

describe('settings manager edit forms (#279)', () => {
  it('re-seeds and saves the switched-to row for media servers', async () => {
    const user = userEvent.setup();
    vi.mocked(api.mediaServers).mockResolvedValue([SERVER_A, SERVER_B]);
    vi.mocked(api.updateMediaServer).mockResolvedValue(SERVER_B);
    renderManager(<MediaServersManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha');

    // The bug: the heading says "Edit Beta" while the fields keep Alpha.
    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta');
    expect(screen.getByLabelText('URL')).toHaveValue(SERVER_B.url);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    // The form closing on success proves the mutation resolved.
    expect(await screen.findByRole('button', { name: 'Add media server' })).toBeInTheDocument();
    expect(vi.mocked(api.updateMediaServer)).toHaveBeenCalledWith(
      'srv-b',
      expect.objectContaining({ name: 'Beta', type: 'jellyfin', url: SERVER_B.url }),
    );
  });

  it('re-seeds and saves the switched-to row for indexers', async () => {
    const user = userEvent.setup();
    vi.mocked(api.indexers).mockResolvedValue([INDEXER_A, INDEXER_B]);
    vi.mocked(api.indexerDefinitions).mockResolvedValue([]);
    vi.mocked(api.updateIndexer).mockResolvedValue(INDEXER_B);
    renderManager(<IndexersManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha');
    expect(screen.getByLabelText('Base URL')).toHaveValue(INDEXER_A.baseUrl);

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta');
    // Beta is an RSS feed: the form re-seeds to the feed shape, not Alpha's
    // Torznab fields.
    expect(screen.getByLabelText('Feed URL')).toHaveValue(INDEXER_B.baseUrl);
    expect(screen.queryByLabelText('Base URL')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Add indexer' })).toBeInTheDocument();
    expect(vi.mocked(api.updateIndexer)).toHaveBeenCalledWith('idx-b', {
      name: 'Beta',
      protocol: 'rss',
      baseUrl: INDEXER_B.baseUrl,
      categories: [],
      enabled: true,
    });
  });

  it('re-seeds and saves the switched-to row for download clients', async () => {
    const user = userEvent.setup();
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    vi.mocked(api.updateDownloadClient).mockResolvedValue(CLIENT_B);
    renderManager(<DownloadClientsManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha');
    // jest-dom reads type=number inputs numerically (empty as null).
    expect(screen.getByLabelText('Seed ratio limit')).toHaveValue(2);
    expect(screen.getByLabelText('Client path 1')).toHaveValue('/downloads');
    expect(screen.getByLabelText('Server path 1')).toHaveValue('/data/torrents');

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta');
    // Beta's limits replace Alpha's: empty ratio field, 300 minutes.
    expect(screen.getByLabelText('Seed ratio limit')).toHaveValue(null);
    // Named for what it limits: idle time, not total seeding time (#284).
    expect(screen.getByLabelText('Idle-seeding limit (minutes)')).toHaveValue(300);
    expect(screen.getByText('Seed limits: 300 min idle')).toBeInTheDocument();
    // Beta has no mappings: its rows replace Alpha's, not merge into them.
    expect(screen.queryByLabelText('Client path 1')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('button', { name: 'Add download client' }),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateDownloadClient)).toHaveBeenCalledWith('dl-b', {
      name: 'Beta',
      type: 'qbittorrent',
      url: CLIENT_B.url,
      seedRatioLimit: null,
      seedLimitMinutes: 300,
      remotePathMappings: [],
    });
  });

  it('edits remote path mappings and saves them as the full replacement list', async () => {
    const user = userEvent.setup();
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    vi.mocked(api.updateDownloadClient).mockResolvedValue(CLIENT_A);
    renderManager(<DownloadClientsManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Client path 1')).toHaveValue('/downloads');

    await user.click(screen.getByRole('button', { name: 'Add mapping' }));
    await user.type(screen.getByLabelText('Client path 2'), '/media');
    await user.type(screen.getByLabelText('Server path 2'), '/srv/media');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('button', { name: 'Add download client' }),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateDownloadClient)).toHaveBeenCalledWith('dl-a', {
      name: 'Alpha',
      type: 'transmission',
      url: CLIENT_A.url,
      seedRatioLimit: 2,
      seedLimitMinutes: null,
      remotePathMappings: [
        { clientPath: '/downloads', serverPath: '/data/torrents' },
        { clientPath: '/media', serverPath: '/srv/media' },
      ],
    });
  });

  it('refuses a half-filled mapping row before saving', async () => {
    const user = userEvent.setup();
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    renderManager(<DownloadClientsManager />);

    await clickRowEdit(user, 1);
    await user.click(screen.getByRole('button', { name: 'Add mapping' }));
    await user.type(screen.getByLabelText('Client path 1'), '/downloads');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Every remote path mapping needs both a client path and a server path.',
      ),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateDownloadClient)).not.toHaveBeenCalled();
  });

  it('re-seeds and saves the switched-to row for root folders', async () => {
    const user = userEvent.setup();
    vi.mocked(api.rootFolders).mockResolvedValue([FOLDER_A, FOLDER_B]);
    vi.mocked(api.libraries).mockResolvedValue([]);
    vi.mocked(api.updateRootFolder).mockResolvedValue(FOLDER_B);
    renderManager(<RootFoldersManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Path')).toHaveValue('/media/tv-a');

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit root folder' })).toBeInTheDocument();
    expect(screen.getByLabelText('Module')).toHaveValue('movies');
    expect(screen.getByLabelText('Path')).toHaveValue('/media/movies-b');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Add root folder' })).toBeInTheDocument();
    expect(vi.mocked(api.updateRootFolder)).toHaveBeenCalledWith('rf-b', {
      moduleId: 'movies',
      path: '/media/movies-b',
    });
  });

  it('re-seeds and saves the switched-to row for quality profiles', async () => {
    const user = userEvent.setup();
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_A, PROFILE_B]);
    vi.mocked(api.updateQualityProfile).mockResolvedValue(PROFILE_B);
    renderManager(<QualityProfilesManager config={TV_QUALITY_PROFILES} />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha HD');

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta UHD' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta UHD');
    // Beta disallows upgrades; the stale form would keep Alpha's checked box.
    expect(
      screen.getByRole('checkbox', { name: 'Allow automatic upgrades within the list' }),
    ).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('button', { name: 'Add quality profile' }),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateQualityProfile)).toHaveBeenCalledWith('qp-b', {
      name: 'Beta UHD',
      qualities: [{ resolution: '2160p', source: 'web' }],
      upgradeAllowed: false,
    });
  });

  // A remount drops the callbacks passed to mutate(), so switching rows while
  // a save is in flight would lose its error and its list refetch.
  it.each([
    {
      name: 'media servers',
      manager: <MediaServersManager />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.mediaServers).mockResolvedValue([SERVER_A, SERVER_B]);
        vi.mocked(api.updateMediaServer).mockReturnValue(save);
      },
    },
    {
      name: 'indexers',
      manager: <IndexersManager />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.indexers).mockResolvedValue([INDEXER_A, INDEXER_B]);
        vi.mocked(api.indexerDefinitions).mockResolvedValue([]);
        vi.mocked(api.updateIndexer).mockReturnValue(save);
      },
    },
    {
      name: 'download clients',
      manager: <DownloadClientsManager />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
        vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
        vi.mocked(api.updateDownloadClient).mockReturnValue(save);
      },
    },
    {
      name: 'root folders',
      manager: <RootFoldersManager />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.rootFolders).mockResolvedValue([FOLDER_A, FOLDER_B]);
        vi.mocked(api.libraries).mockResolvedValue([]);
        vi.mocked(api.updateRootFolder).mockReturnValue(save);
      },
    },
    {
      name: 'quality profiles',
      manager: <QualityProfilesManager config={TV_QUALITY_PROFILES} />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_A, PROFILE_B]);
        vi.mocked(api.updateQualityProfile).mockReturnValue(save);
      },
    },
  ])('keeps a failed in-flight save visible for $name', async ({ manager, arrange }) => {
    const user = userEvent.setup();
    let failSave: (error: Error) => void = () => {};
    arrange(
      new Promise<never>((_resolve, reject) => {
        failSave = reject;
      }),
    );
    renderManager(manager);

    await clickRowEdit(user, 0);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    // The attempted switch must not unmount the form that owns the save.
    await clickRowEdit(user, 1);

    failSave(new Error('save failed'));
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    // Settled: switching rows works again.
    for (const button of screen.getAllByRole('button', { name: 'Edit' })) {
      expect(button).toBeEnabled();
    }
  });
});
