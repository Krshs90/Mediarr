import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { IndexersManager } from './IndexersManager';
import { api } from '../../lib/api';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: { indexers: vi.fn(), indexerDefinitions: vi.fn(), createIndexer: vi.fn() },
  };
});

beforeEach(() => {
  vi.mocked(api.indexers).mockResolvedValue([]);
  vi.mocked(api.indexerDefinitions).mockResolvedValue([]);
});

describe('IndexersManager (#303)', () => {
  it('saves an RSS indexer despite invalid text left in the hidden categories field', async () => {
    // The request is what matters here; the save itself can stay pending.
    vi.mocked(api.createIndexer).mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <IndexersManager />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole('button', { name: 'Add indexer' }));
    await user.type(screen.getByLabelText('Name'), 'Feed');
    await user.type(screen.getByLabelText(/^Categories/), 'not a number');
    await user.selectOptions(screen.getByLabelText('Protocol'), 'rss');
    await user.type(screen.getByLabelText('Feed URL'), 'https://tracker.example.org/rss');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.createIndexer).toHaveBeenCalledWith({
        name: 'Feed',
        protocol: 'rss',
        baseUrl: 'https://tracker.example.org/rss',
        categories: [],
        enabled: true,
      }),
    );
  });
});
