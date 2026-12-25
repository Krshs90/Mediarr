// Session expiry end to end in the browser: the real api client and
// AuthProvider over a stubbed fetch, unlike auth.test.tsx, which mocks api.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { UserDto } from '@mediarr/shared';
import { ChangePasswordForm } from '../pages/settings/ChangePasswordForm';
import { AuthProvider, RequireAuth } from './auth';
import { api } from './api';

const USER: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

const ME = '/api/v1/auth/me';
const NO_SESSION = () => Response.json({ error: 'unauthenticated' }, { status: 401 });
const SIGNED_IN = () => Response.json({ user: USER });

let routes: Record<string, () => Response | Promise<Response>>;
let calls: string[];

beforeEach(() => {
  calls = [];
  routes = { [ME]: SIGNED_IN };
  vi.stubGlobal('fetch', async (path: string) => {
    calls.push(path);
    const respond = routes[path];
    if (!respond) throw new Error(`no stubbed response for ${path}`);
    return respond();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderSignedIn(ui: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter>
          <Routes>
            <Route
              path="/"
              element={
                <RequireAuth>
                  <div>protected content</div>
                  {ui}
                </RequireAuth>
              }
            />
            <Route path="/login" element={<div>login route</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  await screen.findByText('protected content');
}

const meCalls = () => calls.filter((path) => path === ME).length;

describe('expired sessions', () => {
  it('returns to the login page once the server confirms the session is gone', async () => {
    await renderSignedIn(null);
    routes[ME] = NO_SESSION;
    routes['/api/v1/modules'] = NO_SESSION;

    await expect(api.modules()).rejects.toMatchObject({ status: 401 });

    expect(await screen.findByText('login route')).toBeInTheDocument();
    expect(screen.queryByText('protected content')).not.toBeInTheDocument();
  });

  it('keeps the user signed in when the session turns out to be live', async () => {
    await renderSignedIn(null);
    routes['/api/v1/modules'] = NO_SESSION;

    await expect(api.modules()).rejects.toMatchObject({ status: 401 });

    await waitFor(() => expect(meCalls()).toBe(2));
    // Let the check's answer reach the page before looking at it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('protected content')).toBeInTheDocument();
  });

  it('keeps the user signed in when the check cannot reach the server', async () => {
    await renderSignedIn(null);
    routes['/api/v1/modules'] = NO_SESSION;
    routes[ME] = () => Promise.reject(new TypeError('network down'));

    await expect(api.modules()).rejects.toMatchObject({ status: 401 });

    await waitFor(() => expect(meCalls()).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('protected content')).toBeInTheDocument();
  });

  it('checks the session once for a burst of refused calls', async () => {
    await renderSignedIn(null);
    routes[ME] = NO_SESSION;
    routes['/api/v1/modules'] = NO_SESSION;

    await Promise.allSettled([api.modules(), api.modules(), api.modules()]);

    await screen.findByText('login route');
    expect(meCalls()).toBe(2);
  });
});

describe('changing the password', () => {
  it('reports a wrong current password without signing the user out', async () => {
    routes['/api/v1/auth/password'] = () =>
      Response.json({ error: 'invalid_credentials' }, { status: 401 });
    await renderSignedIn(<ChangePasswordForm />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Current password'), 'not-my-password');
    await user.type(screen.getByLabelText('New password'), 'hunter3-long');
    await user.type(screen.getByLabelText('Confirm new password'), 'hunter3-long');
    await user.click(screen.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('Your current password is incorrect.')).toBeInTheDocument();
    expect(screen.getByText('protected content')).toBeInTheDocument();
    expect(meCalls()).toBe(1);
  });
});
