import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import {
  createTvCalendarStore,
  toCalendarEpisodeDto,
  type TvCalendarEpisodeRow,
} from './store.js';

function row(overrides: Partial<TvCalendarEpisodeRow> = {}): TvCalendarEpisodeRow {
  return {
    episodeId: 'ep-1',
    seriesId: 'series-1',
    seriesTitle: 'Dexter: Resurrection',
    seasonNumber: 2,
    episodeNumber: '7',
    title: 'Game On',
    airDate: new Date('2026-12-13T00:00:00.000Z'),
    stillUrl: null,
    monitored: true,
    mediaItemId: null,
    filePath: null,
    quality: null,
    ...overrides,
  };
}

describe('toCalendarEpisodeDto — quality slot (issue #112)', () => {
  it('passes a graded quality through for the UI badges', () => {
    const dto = toCalendarEpisodeDto(
      row({ quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' } }),
    );
    expect(dto.quality).toEqual({ resolution: '1080p', source: 'web', gradedFrom: 'filename' });
  });

  it('reports ungraded episodes as null quality', () => {
    expect(toCalendarEpisodeDto(row()).quality).toBeNull();
  });

  // The jsonb slot predates the TV_EPISODE_QUALITY contract (#110) and can
  // hold anything; a shape that doesn't validate is ungraded, never guessed.
  it('reports malformed or incomplete jsonb as null instead of guessing', () => {
    const cases: Array<[string, unknown]> = [
      ['missing gradedFrom', { resolution: '1080p', source: 'web' }],
      ['unknown resolution', { resolution: '4K', source: 'web', gradedFrom: 'filename' }],
      ['unknown source', { resolution: '1080p', source: 'webrip', gradedFrom: 'filename' }],
      ['wrong gradedFrom', { resolution: '1080p', source: 'web', gradedFrom: 'probe' }],
      ['not an object', '1080p'],
      ['array', []],
    ];
    for (const [name, quality] of cases) {
      expect(toCalendarEpisodeDto(row({ quality })).quality, name).toBeNull();
    }
  });

  it('keeps the rest of the row shape intact', () => {
    expect(toCalendarEpisodeDto(row({ filePath: '/tv/Show/Show S02E07.mkv' }))).toEqual({
      episodeId: 'ep-1',
      seriesId: 'series-1',
      seriesTitle: 'Dexter: Resurrection',
      seasonNumber: 2,
      episodeNumber: '7',
      title: 'Game On',
      airDate: '2026-12-13T00:00:00.000Z',
      stillUrl: null,
      monitored: true,
      hasFile: true,
      quality: null,
    });
  });
});

describe('listMissingEpisodes — specials (#297)', () => {
  it('leaves season 0 out of the missing list but not out of the calendar', async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db = drizzle(
      async (sql, params) => {
        queries.push({ sql, params });
        return { rows: [] };
      },
      { schema },
    ) as unknown as MediarrDb;
    const now = new Date('2026-12-23T12:00:00.000Z');
    const store = createTvCalendarStore(db);

    await store.listMissingEpisodes(now);
    await store.listEpisodesInWindow(now, now);

    const [missing, calendar] = queries;
    expect(missing?.sql).toContain('"tv_seasons"."season_number" <>');
    expect(missing?.params).toContain(0);
    expect(calendar?.sql).not.toContain('"season_number" <>');
  });
});
