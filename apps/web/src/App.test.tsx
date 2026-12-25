import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from './App';
import { api } from './lib/api';

vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api')>();
  return { ...actual, api: { me: vi.fn(), moduleVisibility: vi.fn() } };
});

beforeEach(() => {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'admin', role: 'admin', createdAt: '2026-12-09T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
});

describe('App routing (#303)', () => {
  it('shows a not-found page with a way back for an unknown URL', async () => {
    window.history.pushState({}, '', '/no/such/page');
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to dashboard' })).toHaveAttribute('href', '/');
  });
});
