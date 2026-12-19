/**
 * Unit tests for the MCP auth adapter (issue #216): the session→AuthInfo
 * mapping the SDK transport forwards to tool handlers, and the fail-closed
 * guard for the case where requireAuth was somehow skipped.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import type { SessionData } from '../auth/sessions.js';
import { mcpAuthContext } from './auth.js';

const SESSION: SessionData = {
  userId: 'user-1',
  username: 'agent-owner',
  role: 'user',
  epoch: '0',
  createdAt: '2026-12-19T00:00:00.000Z',
};

function run(options: { session?: SessionData; authorization?: string }) {
  const req = {
    session: options.session,
    get: (header: string) =>
      header.toLowerCase() === 'authorization' ? options.authorization : undefined,
  } as unknown as Request;
  const status = vi.fn().mockReturnThis();
  const json = vi.fn();
  const res = { status, json } as unknown as Response;
  const next = vi.fn();
  mcpAuthContext()(req, res, next);
  return { req, status, json, next };
}

describe('mcpAuthContext', () => {
  it('maps a cookie session onto AuthInfo with the caller context in extra', () => {
    const { req, next } = run({ session: SESSION });
    expect(req.auth).toEqual({
      token: 'session-cookie',
      clientId: 'mediarr',
      scopes: [],
      extra: { userId: 'user-1', username: 'agent-owner', role: 'user' },
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('labels a bearer-authenticated request differently', () => {
    const { req, next } = run({
      session: SESSION,
      authorization: 'Bearer mdr_whatever',
    });
    expect(req.auth?.token).toBe('api-token');
    expect(req.auth?.extra).toEqual({
      userId: 'user-1',
      username: 'agent-owner',
      role: 'user',
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('fails closed with the REST 401 envelope when no session is present', () => {
    const { status, json, next } = run({});
    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith({ error: 'unauthenticated' });
    expect(next).not.toHaveBeenCalled();
  });
});
