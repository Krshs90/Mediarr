// Regression tests for #295: editing a row without retyping its credential.
// The stored credential is kept and reused for Test only while the type and
// URL are unchanged, so it can never reach a different host.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MediaServersManager } from './MediaServersManager';
import { DownloadClientsManager } from './DownloadClientsManager';
import { api } from '../../lib/api';
import type { DownloadClientDto, MediaServerDto } from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      mediaServers: vi.fn(),
      updateMediaServer: vi.fn(),
      testMediaServer: vi.fn(),
      testMediaServerConfig: vi.fn(),
      downloadClients: vi.fn(),
      downloadClientDefaults: vi.fn(),
      updateDownloadClient: vi.fn(),
      testDownloadClient: vi.fn(),
      testDownloadClientConfig: vi.fn(),
    },
  };
});

const TS = '2026-12-18T00:00:00.000Z';
const REENTER = 'Changing the URL or type requires entering the username and password again.';

const CLIENT: DownloadClientDto = {
  id: 'dl-a',
  name: 'Alpha',
  type: 'qbittorrent',
  url: 'http://alpha.local:8080',
  username: 'admin',
  createdAt: TS,
  health: { ok: false, message: 'unreachable', checkedAt: TS },
  seedRatioLimit: null,
  seedLimitMinutes: null,
  remotePathMappings: [],
};
const SERVER: MediaServerDto = {
  id: 'srv-a',
  name: 'Alpha',
  type: 'plex',
  url: 'http://alpha.local:32400',
  createdAt: TS,
  health: { ok: false, message: 'unreachable', checkedAt: TS },
};
const HEALTHY = { ok: true, version: '5.0.2', checkedAt: TS };

async function openEdit(manager: ReactNode) {
  const user = userEvent.setup();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}>{manager}</QueryClientProvider>);
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  return user;
}

function testButton() {
  return screen.getByRole('button', { name: 'Test connection' });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.downloadClients).mockResolvedValue([CLIENT]);
  vi.mocked(api.downloadClientDefaults).mockResolvedValue({
    defaultClients: { tv: null, movies: null, music: null, books: null },
    categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books' },
  });
  vi.mocked(api.mediaServers).mockResolvedValue([SERVER]);
});

describe('download client edit form', () => {
  it('saves without the password and leaves the credential out of the request', async () => {
    vi.mocked(api.updateDownloadClient).mockResolvedValue(CLIENT);
    const user = await openEdit(<DownloadClientsManager />);
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Renamed');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.updateDownloadClient).toHaveBeenCalledTimes(1));
    const [id, body] = vi.mocked(api.updateDownloadClient).mock.calls[0]!;
    expect(id).toBe('dl-a');
    expect(body.name).toBe('Renamed');
    expect(body).not.toHaveProperty('username');
    expect(body).not.toHaveProperty('password');
  });

  it.each([
    { what: 'URL', username: 'admin' },
    { what: 'URL with the username cleared', username: '' },
  ])('neither tests nor saves a changed $what without the password', async ({ username }) => {
    const user = await openEdit(<DownloadClientsManager />);
    await user.clear(screen.getByLabelText('URL'));
    await user.type(screen.getByLabelText('URL'), 'http://beta.local:8080');
    if (username === '') await user.clear(screen.getByLabelText('Username'));

    await user.click(testButton());
    expect(await screen.findByText(REENTER)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(REENTER)).toBeInTheDocument();

    expect(api.testDownloadClient).not.toHaveBeenCalled();
    expect(api.testDownloadClientConfig).not.toHaveBeenCalled();
    expect(api.updateDownloadClient).not.toHaveBeenCalled();
  });

  it('does not test a changed type without the password', async () => {
    const user = await openEdit(<DownloadClientsManager />);
    await user.selectOptions(screen.getByLabelText('Type'), 'transmission');
    await user.click(testButton());
    expect(await screen.findByText(REENTER)).toBeInTheDocument();
    expect(api.testDownloadClientConfig).not.toHaveBeenCalled();
  });

  it('tests a changed URL with a re-entered password', async () => {
    vi.mocked(api.testDownloadClientConfig).mockResolvedValue({ ok: true });
    const user = await openEdit(<DownloadClientsManager />);
    await user.clear(screen.getByLabelText('URL'));
    await user.type(screen.getByLabelText('URL'), 'http://beta.local:8080');
    await user.type(screen.getByLabelText(/^Password/), 'typed');
    await user.click(testButton());

    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(api.testDownloadClientConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://beta.local:8080',
        username: 'admin',
        password: 'typed',
      }),
    );
  });

  it('treats a trailing slash as the same URL', async () => {
    vi.mocked(api.testDownloadClient).mockResolvedValue({ ok: true });
    const user = await openEdit(<DownloadClientsManager />);
    await user.type(screen.getByLabelText('URL'), '/');
    await user.click(testButton());
    await waitFor(() => expect(api.testDownloadClient).toHaveBeenCalledWith('dl-a'));
  });
});

describe.each([
  {
    name: 'download client',
    manager: <DownloadClientsManager />,
    id: 'dl-a',
    probe: () => vi.mocked(api.testDownloadClient),
    probeConfig: () => vi.mocked(api.testDownloadClientConfig),
    healthyList: () =>
      vi.mocked(api.downloadClients).mockResolvedValue([{ ...CLIENT, health: HEALTHY }]),
  },
  {
    name: 'media server',
    manager: <MediaServersManager />,
    id: 'srv-a',
    probe: () => vi.mocked(api.testMediaServer),
    probeConfig: () => vi.mocked(api.testMediaServerConfig),
    healthyList: () =>
      vi.mocked(api.mediaServers).mockResolvedValue([{ ...SERVER, health: HEALTHY }]),
  },
])('$name form — testing the stored credential', ({ manager, id, probe, probeConfig, healthyList }) => {
  it('probes the saved row once and refreshes its health', async () => {
    let finish: (result: { ok: boolean }) => void = () => {};
    probe().mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const user = await openEdit(manager);
    expect(screen.getByText('Alpha is unhealthy.', { exact: false })).toBeInTheDocument();

    await user.click(testButton());
    await waitFor(() => expect(testButton()).toBeDisabled());
    await user.click(testButton());
    expect(probe()).toHaveBeenCalledTimes(1);
    expect(probe()).toHaveBeenCalledWith(id);
    expect(probeConfig()).not.toHaveBeenCalled();

    healthyList();
    finish({ ok: true });
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Alpha is unhealthy.', { exact: false })).not.toBeInTheDocument(),
    );
    expect(testButton()).toBeEnabled();
  });

  it('refreshes the health even when the form closed first', async () => {
    let finish: (result: { ok: boolean }) => void = () => {};
    probe().mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const user = await openEdit(manager);
    await user.click(testButton());
    await waitFor(() => expect(probe()).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    healthyList();
    finish({ ok: true });
    await waitFor(() =>
      expect(screen.queryByText('Alpha is unhealthy.', { exact: false })).not.toBeInTheDocument(),
    );
  });
});

describe('media server edit form', () => {
  it('never probes a changed URL with the stored credential', async () => {
    vi.mocked(api.testMediaServerConfig).mockResolvedValue({ ok: false, message: 'unauthorized' });
    const user = await openEdit(<MediaServersManager />);
    await user.clear(screen.getByLabelText('URL'));
    await user.type(screen.getByLabelText('URL'), 'http://beta.local:32400');
    await user.click(testButton());
    await waitFor(() => expect(api.testMediaServerConfig).toHaveBeenCalledTimes(1));
    expect(api.testMediaServer).not.toHaveBeenCalled();
  });
});
