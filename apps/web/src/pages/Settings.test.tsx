import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import Settings from './Settings';
import { api } from '../lib/api';
import type { ModuleDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      modules: vi.fn(),
      moduleVisibility: vi.fn(),
    },
  };
});

const MODULES: ModuleDto[] = [
  { id: 'tv', name: 'TV', version: '0.1.0', description: '', path: '/api/v1/modules/tv' },
  {
    id: 'movies',
    name: 'Movies',
    version: '0.1.0',
    description: '',
    path: '/api/v1/modules/movies',
  },
  { id: 'music', name: 'Music', version: '0.1.0', description: '', path: '/api/v1/modules/music' },
  { id: 'books', name: 'Books', version: '0.1.0', description: '', path: '/api/v1/modules/books' },
];

function renderSettings(initialEntry: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        {/* Mirrors the settings route block in App.tsx (issue #206). */}
        <Routes>
          <Route path="/settings" element={<Settings />}>
            <Route index element={<Navigate to="general" replace />} />
            <Route path="general" element={<div>General panel</div>} />
            <Route path="infrastructure" element={<div>Infrastructure panel</div>} />
            <Route path="users" element={<div>Users panel</div>} />
            <Route path="tv" element={<div>TV panel</div>} />
            <Route path="movies" element={<div>Movies panel</div>} />
            <Route path="music" element={<div>Music panel</div>} />
            <Route path="books" element={<div>Books panel</div>} />
            <Route path="*" element={<Navigate to="/settings/general" replace />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.modules).mockReset();
  vi.mocked(api.modules).mockResolvedValue(MODULES);
  vi.mocked(api.moduleVisibility).mockReset();
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
});

describe('Settings shell', () => {
  it('redirects /settings to General and renders the static tabs', async () => {
    renderSettings('/settings');

    expect(await screen.findByText('General panel')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'General' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Infrastructure' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Users' })).toBeInTheDocument();
  });

  it('derives module tabs from the module registry and deep-links', async () => {
    const user = userEvent.setup();
    renderSettings('/settings');

    expect(await screen.findByRole('link', { name: 'TV' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Movies' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Music' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Books' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'TV' }));
    expect(await screen.findByText('TV panel')).toBeInTheDocument();
  });

  it('renders a deep-linked module tab directly', async () => {
    renderSettings('/settings/music');

    expect(await screen.findByText('Music panel')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Music' })).toBeInTheDocument();
  });

  it('omits tabs for modules missing from the registry', async () => {
    vi.mocked(api.modules).mockResolvedValue(MODULES.filter((mod) => mod.id !== 'books'));
    renderSettings('/settings');

    // Wait for the registry-driven tabs to render, then assert Books is absent.
    expect(await screen.findByRole('link', { name: 'TV' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Books' })).not.toBeInTheDocument();
  });

  it('omits tabs for hidden modules (#166)', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['books', 'music'] });
    renderSettings('/settings');

    expect(await screen.findByRole('link', { name: 'TV' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Movies' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Music' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Books' })).not.toBeInTheDocument();
  });

  it('redirects unknown settings paths to General', async () => {
    renderSettings('/settings/nope');

    expect(await screen.findByText('General panel')).toBeInTheDocument();
  });
});