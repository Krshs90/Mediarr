import { describe, expect, it } from 'vitest';
import type { MovieFileQuality } from '@mediarr/shared';
import type { MovieLibraryRow, MovieQualityProfileRow } from '../library/store.js';
import { selectUpgradeCandidates } from './wanted.js';

function movie(overrides: Partial<MovieLibraryRow> = {}): MovieLibraryRow {
  return {
    id: 'movie-1',
    tmdbId: 603,
    title: 'The Matrix',
    sortTitle: null,
    overview: null,
    posterUrl: null,
    year: 1999,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    filePath: '/movies/the.matrix.1999.1080p.WEB-DL.mkv',
    quality: { resolution: '720p', source: 'web', gradedFrom: 'filename' },
    createdAt: new Date('2026-12-13T00:00:00.000Z'),
    ...overrides,
  };
}

function profile(overrides: Partial<MovieQualityProfileRow> = {}): MovieQualityProfileRow {
  return {
    id: 'qp-1',
    name: 'Any',
    isDefault: true,
    qualities: [{ resolution: '1080p', source: 'web' }],
    upgradeAllowed: true,
    ...overrides,
  };
}

function quality(
  resolution: MovieFileQuality['resolution'],
  source: MovieFileQuality['source'],
): MovieFileQuality {
  return { resolution, source, gradedFrom: 'filename' };
}

describe('selectUpgradeCandidates', () => {
  it('selects movies below their effective profile cutoff', () => {
    const selected = selectUpgradeCandidates([movie()], [profile()]);
    expect(selected.map((row) => row.id)).toEqual(['movie-1']);
  });

  it('excludes movies at or above the cutoff', () => {
    const atCutoff = movie({ quality: quality('1080p', 'web') });
    const aboveCutoff = movie({ quality: quality('2160p', 'bluray') });
    expect(selectUpgradeCandidates([atCutoff, aboveCutoff], [profile()])).toEqual([]);
  });

  it('excludes ungraded and corruptly graded movies — never guessed', () => {
    const ungraded = movie({ quality: null });
    const corrupt = movie({ quality: { bogus: true } });
    expect(selectUpgradeCandidates([ungraded, corrupt], [profile()])).toEqual([]);
  });

  it('excludes movies when upgrades are disallowed', () => {
    const locked = profile({ upgradeAllowed: false });
    expect(selectUpgradeCandidates([movie()], [locked])).toEqual([]);
  });

  it('uses the assigned profile over the default', () => {
    const assigned = profile({
      id: 'qp-2',
      name: '4K',
      isDefault: false,
      qualities: [{ resolution: '2160p', source: 'bluray' }],
    });
    const atDefaultCutoff = movie({ qualityProfileId: 'qp-2', quality: quality('2160p', 'bluray') });
    const belowAssignedCutoff = movie({ qualityProfileId: 'qp-2', quality: quality('1080p', 'web') });
    // 1080p web sits AT the default's cutoff but BELOW the assigned one:
    // the assignment wins, so it is a candidate.
    expect(selectUpgradeCandidates([atDefaultCutoff, belowAssignedCutoff], [profile(), assigned])).toEqual(
      [belowAssignedCutoff],
    );
  });

  it('falls back to the default for null and dangling assignments', () => {
    const onlyNonDefault = profile({ id: 'qp-2', name: 'HD', isDefault: false });
    const nullAssignment = movie({ qualityProfileId: null });
    const dangling = movie({ qualityProfileId: 'qp-deleted' });
    // No default profile exists: neither movie has a usable profile.
    expect(selectUpgradeCandidates([nullAssignment, dangling], [onlyNonDefault])).toEqual([]);

    // With the seeded default present, both fall back to it and grade
    // against its cutoff.
    const fallbackRows = selectUpgradeCandidates(
      [nullAssignment, movie({ id: 'movie-2', qualityProfileId: 'qp-deleted' })],
      [profile()],
    );
    expect(fallbackRows.map((row) => row.id)).toEqual(['movie-1', 'movie-2']);
  });

  it('selects nothing when there are no movies or no profiles', () => {
    expect(selectUpgradeCandidates([], [profile()])).toEqual([]);
    expect(selectUpgradeCandidates([movie()], [])).toEqual([]);
  });

  it('is order-independent in the profile list (cutoff comes from ranks)', () => {
    const worstFirst = profile({
      qualities: [
        { resolution: '720p', source: 'web' },
        { resolution: '1080p', source: 'web' },
      ],
    });
    const selected = selectUpgradeCandidates([movie()], [worstFirst]);
    expect(selected.map((row) => row.id)).toEqual(['movie-1']);
  });
});