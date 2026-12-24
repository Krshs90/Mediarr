import { DOWNLOAD_IMPORT_REASON } from '@mediarr/shared';
import { describe, expect, it } from 'vitest';
import { LOCAL_FAILURE_REASONS, STALE_GRAB_MS, selectExpiredSentGrabs } from './failures.js';

describe('LOCAL_FAILURE_REASONS', () => {
  it('sends auto-search after another release only when the download was at fault', () => {
    const searchesAgain = DOWNLOAD_IMPORT_REASON.options.filter(
      (reason) => !LOCAL_FAILURE_REASONS.includes(reason),
    );
    // #281's expiry verdicts search again: the download died or never
    // finished — the item is still wanted.
    expect(searchesAgain).toEqual([
      'no_files',
      'unparseable',
      'torrent_gone',
      'stale',
      'add_rejected',
    ]);
  });
});

describe('selectExpiredSentGrabs', () => {
  const now = new Date('2026-12-24T00:00:00Z');

  function sent(
    id: string,
    overrides: { torrentId?: string | null; createdAt?: Date } = {},
  ) {
    return {
      id,
      title: `title-${id}`,
      torrentId: `t-${id}`,
      createdAt: new Date('2026-12-23T00:00:00Z'),
      ...overrides,
    };
  }

  it('expires grabs whose torrent left the client and ones past the stale window', () => {
    const result = selectExpiredSentGrabs(
      [
        sent('gone'),
        sent('old', { createdAt: new Date(now.getTime() - STALE_GRAB_MS - 1) }),
        sent('young'),
        sent('noid-old', {
          torrentId: null,
          createdAt: new Date(now.getTime() - STALE_GRAB_MS - 1),
        }),
        sent('noid-young', { torrentId: null }),
      ],
      new Set(['t-old', 't-young']),
      now,
    );
    expect(result).toEqual({ goneIds: ['gone'], staleIds: ['old', 'noid-old'] });
  });

  it('lets gone win over stale — the removal is the sharper verdict', () => {
    const result = selectExpiredSentGrabs(
      [
        sent('both', {
          torrentId: 'absent',
          createdAt: new Date(now.getTime() - STALE_GRAB_MS * 2),
        }),
      ],
      new Set(),
      now,
    );
    expect(result).toEqual({ goneIds: ['both'], staleIds: [] });
  });

  it('counts a grab as stale once the window has fully passed', () => {
    const result = selectExpiredSentGrabs(
      [sent('edge', { createdAt: new Date(now.getTime() - STALE_GRAB_MS) })],
      new Set(['t-edge']),
      now,
    );
    expect(result).toEqual({ goneIds: [], staleIds: ['edge'] });
  });
});