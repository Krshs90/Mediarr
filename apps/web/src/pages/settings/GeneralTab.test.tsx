import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import GeneralTab from './GeneralTab';
import { api } from '../../lib/api';
import { AuthProvider } from '../../lib/auth';
import type { HealthResponse, ModuleDto, UserDto } from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      health: vi.fn(),
      modules: vi.fn(),
      moduleVisibility: vi.fn(),
      setModuleVisibility: vi.fn(),
      changePassword: vi.fn(),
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

const HEALTH: HealthResponse = {
  status: 'ok',
  version: '0.1.0',
  uptimeSeconds: 1,
  checks: { database: 'up', redis: 'up' },
};

const MODULES: ModuleDto[] = [
  { id: 'tv', name: 'TV', version: '0.1.0', description: '', path: '/api/v1/modules/tv' },
  { id: 'books', name: 'Books', version: '0.1.0', description: '', path: '/api/v1/modules/books' },
];

function renderGeneralTab() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <GeneralTab />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.health).mockReset();
  vi.mocked(api.modules).mockReset();
  vi.mocked(api.moduleVisibility).mockReset();
  vi.mocked(api.setModuleVisibility).mockReset();
  vi.mocked(api.changePassword).mockReset();
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.health).mockResolvedValue(HEALTH);
  vi.mocked(api.modules).mockResolvedValue(MODULES);
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['books'] });
  vi.mocked(api.setModuleVisibility).mockResolvedValue({ hidden: [] });
});

describe('GeneralTab modules section (#166)', () => {
  it('renders a visibility switch per module for admins, including the games stub', async () => {
    renderGeneralTab();

    expect(await screen.findByRole('switch', { name: 'TV visible' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'TV visible' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // Books is on the hidden list; the web-only games stub is visible.
    expect(screen.getByRole('switch', { name: 'Books visible' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('switch', { name: 'Games visible' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('PUTs the toggled list when a hidden module becomes visible', async () => {
    const user = userEvent.setup();
    renderGeneralTab();

    const booksSwitch = await screen.findByRole('switch', { name: 'Books visible' });
    // The switch enables once both queries land; clicking before that is a
    // no-op, so wait for the enabled state first.
    await vi.waitFor(() => expect(booksSwitch).toBeEnabled());
    await user.click(booksSwitch);

    expect(vi.mocked(api.setModuleVisibility)).toHaveBeenCalledWith({ hidden: [] });
  });

  it('shows the admin gating for non-admins', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderGeneralTab();

    expect(
      await screen.findByText('Only admins can manage module visibility.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
});