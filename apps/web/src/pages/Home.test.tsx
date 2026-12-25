import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Home from './Home';
import { ApiError, api } from '../lib/api';
import type { HealthResponse, ModuleDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { health: vi.fn(), modules: vi.fn(), moduleVisibility: vi.fn() },
  };
});

const HEALTH: HealthResponse = {
  status: 'ok',
  version: '0.1.0',
  uptimeSeconds: 42,
  checks: { database: 'up', redis: 'down' },
};

const MODULES: ModuleDto[] = [
  {
    id: 'tv',
    name: 'TV',
    description: 'TV library management',
    path: '/api/v1/modules/tv',
  },
];

const BOOKS_MODULE: ModuleDto = {
  id: 'books',
  name: 'Books',
  description: 'Books library management',
  path: '/api/v1/modules/books',
};

function renderHome(cachedHealth?: HealthResponse) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (cachedHealth !== undefined) {
    queryClient.setQueryData(['health'], cachedHealth);
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <Home />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.health).mockReset();
  vi.mocked(api.modules).mockReset();
  vi.mocked(api.moduleVisibility).mockReset();
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
});

describe('Home dashboard', () => {
  it('maps health checks to status pills', async () => {
    vi.mocked(api.health).mockResolvedValue(HEALTH);
    vi.mocked(api.modules).mockResolvedValue([]);
    renderHome();

    expect(await screen.findByText('API: up')).toBeInTheDocument();
    expect(screen.getByText('Database: up')).toBeInTheDocument();
    expect(screen.getByText('Redis: down')).toBeInTheDocument();
    expect(screen.getByText('v0.1.0 · uptime 42s')).toBeInTheDocument();
  });

  it('shows a reachability error when the health check fails', async () => {
    vi.mocked(api.health).mockRejectedValue(new Error('network down'));
    vi.mocked(api.modules).mockResolvedValue([]);
    renderHome();

    expect(await screen.findByText('Could not reach the API.')).toBeInTheDocument();
  });

  it('names the down service when health returns a degraded 503 payload', async () => {
    vi.mocked(api.health).mockRejectedValue(
      new ApiError(503, {
        status: 'degraded',
        version: '0.1.0',
        uptimeSeconds: 42,
        checks: { database: 'down', redis: 'up' },
      }),
    );
    vi.mocked(api.modules).mockResolvedValue([]);
    renderHome();

    expect(await screen.findByText('API: up')).toBeInTheDocument();
    expect(screen.getByText('Database: down')).toBeInTheDocument();
    expect(screen.getByText('Redis: up')).toBeInTheDocument();
    expect(screen.getByText('Database is down.')).toBeInTheDocument();
  });

  it('names the down service when an earlier healthy response is still cached', async () => {
    vi.mocked(api.health).mockRejectedValue(
      new ApiError(503, {
        status: 'degraded',
        version: '0.1.0',
        uptimeSeconds: 42,
        checks: { database: 'down', redis: 'up' },
      }),
    );
    vi.mocked(api.modules).mockResolvedValue([]);
    renderHome({ ...HEALTH, checks: { database: 'up', redis: 'up' } });

    expect(await screen.findByText('Database is down.')).toBeInTheDocument();
    expect(screen.getByText('API: up')).toBeInTheDocument();
    expect(screen.getByText('Database: down')).toBeInTheDocument();
    expect(screen.queryByText('Could not reach the API.')).not.toBeInTheDocument();
  });

  it('drops a cached healthy response once the API is unreachable', async () => {
    vi.mocked(api.health).mockRejectedValue(new Error('network down'));
    vi.mocked(api.modules).mockResolvedValue([]);
    renderHome({ ...HEALTH, checks: { database: 'up', redis: 'up' } });

    expect(await screen.findByText('Could not reach the API.')).toBeInTheDocument();
    expect(screen.getByText('API: down')).toBeInTheDocument();
    expect(screen.getByText('Database: unknown')).toBeInTheDocument();
    expect(screen.getByText('Redis: unknown')).toBeInTheDocument();
  });

  it('renders module cards from the modules API', async () => {
    vi.mocked(api.health).mockResolvedValue(HEALTH);
    vi.mocked(api.modules).mockResolvedValue(MODULES);
    renderHome();

    expect(await screen.findByText('TV')).toBeInTheDocument();
    expect(screen.getByText('M3')).toBeInTheDocument();
    expect(screen.getByText('TV library management')).toBeInTheDocument();
  });

  it('hides cards for modules on the visibility list (#166)', async () => {
    vi.mocked(api.health).mockResolvedValue(HEALTH);
    vi.mocked(api.modules).mockResolvedValue([...MODULES, BOOKS_MODULE]);
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['books'] });
    renderHome();

    expect(await screen.findByText('TV')).toBeInTheDocument();
    expect(screen.queryByText('Books')).not.toBeInTheDocument();
    expect(screen.queryByText('Books library management')).not.toBeInTheDocument();
  });
});