import { describe, expect, it } from 'vitest';
import { STALE_GRAB_MS } from './failures.js';
import { resolveTorrentId } from './sent-grabs.js';

const now = new Date('2026-12-24T00:00:00Z');

function grab(overrides: { title?: string; torrentId?: string | null; createdAt?: Date } = {}) {
  return {
    id: 'g1',
    title: 'The Matrix 1999 1080p',
    torrentId: null,
    createdAt: new Date('2026-12-23T00:00:00Z'),
    ...overrides,
  };
}

describe('resolveTorrentId', () => {
  it('keeps a known id, listed or not', () => {
    const torrents = [{ id: 'a', name: 'x' }];
    expect(resolveTorrentId(grab({ torrentId: 'a' }), torrents, new Set(), now)).toBe('a');
    expect(resolveTorrentId(grab({ torrentId: 'gone' }), torrents, new Set(), now)).toBe('gone');
  });

  it('maps a v1 hash onto the id a hybrid torrent is listed under', () => {
    const torrents = [{ id: 'v2', infoHashV1: 'v1', name: 'x' }];
    expect(resolveTorrentId(grab({ torrentId: 'v1' }), torrents, new Set(), now)).toBe('v2');
  });

  it('matches names whatever their case and separators', () => {
    const torrents = [{ id: 'a', name: 'the.matrix.1999.1080p' }];
    expect(resolveTorrentId(grab(), torrents, new Set(), now)).toBe('a');
  });

  it('prefers the exact name and refuses to choose between similar ones', () => {
    const similar = [
      { id: 'a', name: 'The.Matrix.1999.1080p' },
      { id: 'b', name: 'The_Matrix_1999_1080p' },
    ];
    expect(resolveTorrentId(grab(), similar, new Set(), now)).toBeNull();
    const exact = [...similar, { id: 'c', name: 'The Matrix 1999 1080p' }];
    expect(resolveTorrentId(grab(), exact, new Set(), now)).toBe('c');
  });

  it('never matches titles that differ only in non-Latin letters', () => {
    const torrents = [{ id: 'a', name: '君の名は 2016' }];
    expect(resolveTorrentId(grab({ title: '天気の子 2016' }), torrents, new Set(), now)).toBeNull();
    expect(resolveTorrentId(grab({ title: '...' }), [{ id: 'a', name: '--' }], new Set(), now)).toBeNull();
  });

  it('matches a settled torrent only once the grab is past the stale window', () => {
    const torrents = [{ id: 'a', name: 'The Matrix 1999 1080p' }];
    const settled = new Set(['a']);
    expect(resolveTorrentId(grab(), torrents, settled, now)).toBeNull();
    const old = grab({ createdAt: new Date(now.getTime() - STALE_GRAB_MS) });
    expect(resolveTorrentId(old, torrents, settled, now)).toBe('a');
  });
});
