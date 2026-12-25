import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AuthProvider, loginErrorMessage, LoginPage, RequireAuth } from './auth';
import { api, ApiError } from './api';
import type { UserDto } from '@mediarr/shared';

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    api: { me: vi.fn(), login: vi.fn(), logout: vi.fn() },
  };
});

const USER: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

function renderWithAuth(ui: ReactNode, { route = '/', login = <div>login route</div> } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/" element={ui} />
            <Route path="/login" element={login} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.login).mockReset();
});

describe('RequireAuth', () => {
  it('shows a loading state while the session check is in flight', () => {
    vi.mocked(api.me).mockReturnValue(new Promise(() => undefined));
    renderWithAuth(
      <RequireAuth>
        <div>protected content</div>
      </RequireAuth>,
    );
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByText('protected content')).not.toBeInTheDocument();
  });

  it('redirects to /login when there is no session', async () => {
    vi.mocked(api.me).mockRejectedValue(new ApiError(401, null));
    renderWithAuth(
      <RequireAuth>
        <div>protected content</div>
      </RequireAuth>,
    );
    await screen.findByText('login route');
    expect(screen.queryByText('protected content')).not.toBeInTheDocument();
  });

  it('renders children when a session exists', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: USER });
    renderWithAuth(
      <RequireAuth>
        <div>protected content</div>
      </RequireAuth>,
    );
    await screen.findByText('protected content');
  });
});

describe('LoginPage', () => {
  it('maps a 401 to the invalid-credentials message', async () => {
    vi.mocked(api.me).mockRejectedValue(new ApiError(401, null));
    vi.mocked(api.login).mockRejectedValue(new ApiError(401, null));
    const user = userEvent.setup();
    renderWithAuth(<div />, { route: '/login', login: <LoginPage /> });

    await user.type(screen.getByLabelText('Username'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Invalid username or password.')).toBeInTheDocument();
  });

  it('maps other failures to the reachability message', async () => {
    vi.mocked(api.me).mockRejectedValue(new ApiError(401, null));
    vi.mocked(api.login).mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderWithAuth(<div />, { route: '/login', login: <LoginPage /> });

    await user.type(screen.getByLabelText('Username'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'hunter2-long');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Sign-in failed. Is the server reachable?')).toBeInTheDocument();
  });

  it('shows the lockout wait on a 429', async () => {
    vi.mocked(api.me).mockRejectedValue(new ApiError(401, null));
    vi.mocked(api.login).mockRejectedValue(new ApiError(429, { error: 'rate_limited' }, 900));
    const user = userEvent.setup();
    renderWithAuth(<div />, { route: '/login', login: <LoginPage /> });

    await user.type(screen.getByLabelText('Username'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'hunter2-long');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(
      await screen.findByText('Too many failed attempts. Try again in 15 minutes.'),
    ).toBeInTheDocument();
  });

  it('submits the credentials on a successful sign-in', async () => {
    vi.mocked(api.me).mockRejectedValue(new ApiError(401, null));
    vi.mocked(api.login).mockResolvedValue({ user: USER });
    const user = userEvent.setup();
    renderWithAuth(<div />, { route: '/login', login: <LoginPage /> });

    await user.type(screen.getByLabelText('Username'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'hunter2-long');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(api.login).toHaveBeenCalledWith({ username: 'admin', password: 'hunter2-long' });
    });
    expect(screen.queryByText('Invalid username or password.')).not.toBeInTheDocument();
    expect(screen.queryByText('Sign-in failed. Is the server reachable?')).not.toBeInTheDocument();
  });
});

describe('loginErrorMessage (issue #296)', () => {
  it('explains invalid credentials on 401', () => {
    expect(loginErrorMessage(new ApiError(401, null))).toBe('Invalid username or password.');
  });

  it('includes the wait time on 429 when Retry-After is known', () => {
    expect(loginErrorMessage(new ApiError(429, null, 45))).toBe(
      'Too many failed attempts. Try again in 45 seconds.',
    );
    expect(loginErrorMessage(new ApiError(429, null, 120))).toBe(
      'Too many failed attempts. Try again in 2 minutes.',
    );
    expect(loginErrorMessage(new ApiError(429, null))).toBe(
      'Too many failed attempts. Please wait before trying again.',
    );
  });

  it('keeps the reachability hint for network or unexpected failures', () => {
    expect(loginErrorMessage(new Error('network'))).toBe('Sign-in failed. Is the server reachable?');
    expect(loginErrorMessage(new ApiError(500, null))).toBe(
      'Sign-in failed. Is the server reachable?',
    );
  });
});
