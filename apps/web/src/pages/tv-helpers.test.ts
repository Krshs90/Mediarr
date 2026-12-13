import { describe, expect, it } from 'vitest';
import type { TvCalendarEpisodeDto, TvEpisodeQuality } from '@mediarr/shared';
import { ApiError } from '../lib/api';
import {
  CALENDAR_WINDOW_DAYS,
  calendarWindow,
  formatReleaseSize,
  formatSeasonEpisode,
  groupEpisodesByDate,
  needsIdentifyLabel,
  qualityBadgeText,
  releaseSearchErrorText,
  releaseSearchFailureNote,
  seedersLabel,
  seriesFileCountLabel,
  seriesInitial,
  seriesManagementErrorText,
  seriesReplaceConfirmLabel,
  seriesReplaceSummaryLabel,
  shiftDateOnly,
  toDateOnly,
} from './tv-helpers';

function episode(overrides: Partial<TvCalendarEpisodeDto> = {}): TvCalendarEpisodeDto {
  return {
    episodeId: 'ep-1',
    seriesId: 'series-1',
    seriesTitle: 'Breaking Bad',
    seasonNumber: 1,
    episodeNumber: '1',
    title: 'Pilot',
    airDate: '2026-12-13T00:00:00.000Z',
    stillUrl: null,
    monitored: true,
    hasFile: false,
    quality: null,
    ...overrides,
  };
}

describe('toDateOnly / shiftDateOnly', () => {
  it('formats local dates zero-padded', () => {
    expect(toDateOnly(new Date(2026, 11, 5))).toBe('2026-12-05');
    expect(toDateOnly(new Date(2026, 0, 1))).toBe('2026-01-01');
  });

  it('shifts across month and year boundaries in both directions', () => {
    expect(shiftDateOnly('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDateOnly('2027-01-01', -1)).toBe('2026-12-31');
    expect(shiftDateOnly('2026-01-31', 1)).toBe('2026-02-01');
    // 2026 is not a leap year.
    expect(shiftDateOnly('2026-02-28', 1)).toBe('2026-03-01');
    expect(shiftDateOnly('2024-02-28', 1)).toBe('2024-02-29');
  });
});

describe('calendarWindow', () => {
  const today = new Date(2026, 11, 12);

  it('offset 0 starts today and spans the full window', () => {
    expect(calendarWindow(0, today)).toEqual({
      start: '2026-12-12',
      end: shiftDateOnly('2026-12-12', CALENDAR_WINDOW_DAYS - 1),
    });
  });

  it('negative offsets walk to previous windows', () => {
    const range = calendarWindow(-CALENDAR_WINDOW_DAYS, today);
    expect(range.start).toBe('2026-11-12');
    expect(range.end).toBe('2026-12-11');
  });

  it('adjacent windows do not overlap', () => {
    const current = calendarWindow(0, today);
    const next = calendarWindow(CALENDAR_WINDOW_DAYS, today);
    expect(next.start).toBe(shiftDateOnly(current.end, 1));
  });
});

describe('groupEpisodesByDate', () => {
  it('groups by UTC air-date day, dates ascending', () => {
    const groups = groupEpisodesByDate([
      episode({ episodeId: 'b', airDate: '2026-12-20T00:00:00.000Z' }),
      episode({ episodeId: 'a', airDate: '2026-12-13T00:00:00.000Z' }),
      episode({ episodeId: 'c', airDate: '2026-12-13T12:00:00.000Z' }),
    ]);
    expect(groups.map((g) => g.date)).toEqual(['2026-12-13', '2026-12-20']);
    expect(groups[0]?.episodes.map((e) => e.episodeId)).toEqual(['a', 'c']);
  });

  it('returns an empty list for no episodes', () => {
    expect(groupEpisodesByDate([])).toEqual([]);
  });
});

describe('qualityBadgeText (issue #112)', () => {
  const graded: TvEpisodeQuality = {
    resolution: '1080p',
    source: 'web',
    gradedFrom: 'filename',
  };

  it('renders a graded quality as "resolution · source"', () => {
    expect(qualityBadgeText(graded)).toBe('1080p · web');
  });

  it('accepts the bare catalog pair used by profile chips', () => {
    expect(qualityBadgeText({ resolution: '2160p', source: 'bluray' })).toBe('2160p · bluray');
  });

  it('renders nothing for ungraded episodes', () => {
    expect(qualityBadgeText(null)).toBeNull();
  });
});

describe('formatSeasonEpisode', () => {
  it('zero-pads season and single-digit episodes', () => {
    expect(formatSeasonEpisode(1, '5')).toBe('S01E05');
    expect(formatSeasonEpisode(0, '3')).toBe('S00E03');
    expect(formatSeasonEpisode(12, '10')).toBe('S12E10');
  });

  it('pads each side of a multi-episode range', () => {
    expect(formatSeasonEpisode(1, '5-6')).toBe('S01E05-06');
  });
});

describe('series grid helpers (issue #124)', () => {
  it('renders the file count as withFile over total', () => {
    expect(seriesFileCountLabel({ total: 30, aired: 28, withFile: 23 })).toBe('23/30');
    expect(seriesFileCountLabel({ total: 0, aired: 0, withFile: 0 })).toBe('0/0');
  });

  it('takes the first meaningful character, uppercased, for the fallback tile', () => {
    expect(seriesInitial('Inside Job')).toBe('I');
    expect(seriesInitial('  abbott elementary')).toBe('A');
    expect(seriesInitial('')).toBe('?');
    expect(seriesInitial('   ')).toBe('?');
  });

  it('only labels the needs-identify state while tmdbId is null', () => {
    expect(needsIdentifyLabel(null)).toBe('Needs identify');
    expect(needsIdentifyLabel(97727)).toBeNull();
  });
});

describe('seriesManagementErrorText (issue #125)', () => {
  it('maps the identify conflicts to actionable sentences', () => {
    expect(seriesManagementErrorText(new ApiError(409, { error: 'already_matched' }))).toBe(
      'This series is already matched to a different TMDB id.',
    );
    expect(seriesManagementErrorText(new ApiError(409, { error: 'tmdb_id_conflict' }))).toBe(
      'Another series already holds that TMDB id.',
    );
  });

  it('maps the unconfigured provider and the missing series', () => {
    expect(
      seriesManagementErrorText(new ApiError(503, { error: 'provider_not_configured' })),
    ).toBe('TMDB metadata is not configured on this server.');
    expect(seriesManagementErrorText(new ApiError(404, { error: 'series_not_found' }))).toBe(
      'Series not found.',
    );
  });

  it('falls back the way the settings helpers do', () => {
    expect(seriesManagementErrorText(new ApiError(500, 'weird'))).toBe(
      'Request failed (HTTP 500).',
    );
    expect(seriesManagementErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('replacement helpers (issue #132)', () => {
  it('summarizes what a replacement did to the wrong-match episodes', () => {
    expect(seriesReplaceSummaryLabel({ purged: 4, retained: 1 })).toBe(
      'Removed 4 wrong-match episodes; kept 1 with files.',
    );
    expect(seriesReplaceSummaryLabel({ purged: 1, retained: 0 })).toBe(
      'Removed 1 wrong-match episode.',
    );
    expect(seriesReplaceSummaryLabel({ purged: 0, retained: 2 })).toBe('Kept 2 with files.');
  });

  it('stays silent when a replacement changed nothing', () => {
    expect(seriesReplaceSummaryLabel({ purged: 0, retained: 0 })).toBeNull();
  });

  it('names the incoming match and the replaced id in the confirmation', () => {
    expect(
      seriesReplaceConfirmLabel(97727, {
        title: 'Abbott Elementary',
        firstAiredAt: '2021-12-07',
      }),
    ).toBe(
      'Replace the match with "Abbott Elementary" (2021)? The series is currently matched to TMDB 97727.',
    );
    expect(
      seriesReplaceConfirmLabel(1396, { title: 'Unknown', firstAiredAt: null }),
    ).toBe('Replace the match with "Unknown"? The series is currently matched to TMDB 1396.');
  });
});

describe('release search helpers (issue #140)', () => {
  it('formatReleaseSize renders binary units and an em dash for null', () => {
    expect(formatReleaseSize(null)).toBe('—');
    expect(formatReleaseSize(0)).toBe('0 B');
    expect(formatReleaseSize(999)).toBe('999 B');
    expect(formatReleaseSize(1024)).toBe('1.0 KB');
    expect(formatReleaseSize(356517240)).toBe('340.0 MB');
    expect(formatReleaseSize(5 * 1024 ** 3)).toBe('5.0 GB');
    // Sizes above the last unit stay in TB rather than overflowing.
    expect(formatReleaseSize(2048 * 1024 ** 3)).toBe('2.0 TB');
  });

  it('seedersLabel pluralizes and hides usenet rows', () => {
    expect(seedersLabel(null)).toBe('—');
    expect(seedersLabel(1)).toBe('1 seeder');
    expect(seedersLabel(23)).toBe('23 seeders');
  });

  it('releaseSearchErrorText gives actionable sentences for the known codes', () => {
    expect(releaseSearchErrorText(new ApiError(400, { error: 'invalid_query' }))).toContain(
      'Enter a search query',
    );
    expect(releaseSearchErrorText(new ApiError(503, { error: 'indexer_search_unavailable' }))).toContain(
      'not configured',
    );
    expect(releaseSearchErrorText(new ApiError(500, { error: 'internal_error' }))).toBe(
      'Request failed (HTTP 500).',
    );
    expect(releaseSearchErrorText(new Error('boom'))).toBe('Something went wrong.');
  });

  it('releaseSearchFailureNote counts fan-out failures without leaking codes', () => {
    expect(releaseSearchFailureNote([])).toBeNull();
    expect(releaseSearchFailureNote([{ indexerId: 'ix-1', code: 'invalid_api_key' }])).toBe(
      '1 indexer failed — results may be incomplete.',
    );
    expect(
      releaseSearchFailureNote([
        { indexerId: 'ix-1', code: 'unreachable' },
        { indexerId: 'ix-2', code: 'rate_limited' },
      ]),
    ).toBe('2 indexers failed — results may be incomplete.');
  });
});