import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate } from 'react-router-dom';
import { api, ApiError, onUnauthorized } from './api';
import type { UserDto } from '@mediarr/shared';

interface AuthContextValue {
  user: UserDto | null;
  isLoading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** The signed-in user, or null when the server says there is no session. */
async function fetchSession(): Promise<{ user: UserDto } | null> {
  try {
    return await api.me();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: fetchSession,
    retry: false,
  });

  // One refused call does not prove the session is gone: it may have been sent
  // under an earlier session, or landed while a password change re-stamped this
  // one. Ask the server; concurrent refusals share a single check.
  useEffect(
    () =>
      onUnauthorized(() => {
        void queryClient.invalidateQueries({ queryKey: ['me'] }, { cancelRefetch: false });
      }),
    [queryClient],
  );

  const user = meQuery.data?.user ?? null;

  async function login(username: string, password: string): Promise<void> {
    await api.login({ username, password });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  }

  async function logout(): Promise<void> {
    await api.logout();
    queryClient.setQueryData(['me'], null);
  }

  return (
    <AuthContext.Provider value={{ user, isLoading: meQuery.isLoading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-zinc-400">
        Loading…
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function formatRetryWait(seconds: number | undefined): string | null {
  if (seconds === undefined || seconds <= 0) return null;
  if (seconds < 60) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

function isInsecureRemoteOrigin(): boolean {
  const { protocol, hostname } = window.location;
  return (
    protocol === 'http:' &&
    hostname !== 'localhost' &&
    hostname !== '127.0.0.1' &&
    hostname !== '[::1]'
  );
}

export function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Invalid username or password.';
    if (err.status === 429) {
      const wait = formatRetryWait(err.retryAfterSeconds);
      return wait
        ? `Too many failed attempts. Try again in ${wait}.`
        : 'Too many failed attempts. Please wait before trying again.';
    }
  }
  return 'Sign-in failed. Is the server reachable?';
}

export function LoginPage() {
  const { user, login } = useAuth();
  const [error, setError] = useState<string | null>(null);

  if (user) return <Navigate to="/" replace />;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const form = new FormData(event.currentTarget);
    try {
      await login(String(form.get('username') ?? ''), String(form.get('password') ?? ''));
    } catch (err) {
      setError(loginErrorMessage(err));
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-8 shadow-lg">
        <h1 className="mb-1 text-2xl font-bold tracking-tight text-indigo-400">Mediarr</h1>
        <p className="mb-6 text-sm text-zinc-400">Sign in to your media suite</p>
        {isInsecureRemoteOrigin() && (
          <p className="mb-4 rounded-lg border border-amber-900 bg-amber-950/40 px-3 py-2 text-xs text-amber-300">
            You are connecting over plain HTTP. Production builds mark session cookies as
            Secure, so browsers will only keep you signed in over HTTPS.
          </p>
        )}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="username" className="mb-1 block text-sm font-medium text-zinc-300">
              Username
            </label>
            <input
              id="username"
              name="username"
              required
              autoComplete="username"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-indigo-500"
            />
          </div>
          <div>
            <label htmlFor="password" className="mb-1 block text-sm font-medium text-zinc-300">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-indigo-500"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-red-400">
              {error}
            </p>
          )}
          <button
            type="submit"
            className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          >
            Sign in
          </button>
        </form>
      </div>
    </div>
  );
}