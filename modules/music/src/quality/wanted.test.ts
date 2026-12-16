import { describe, expect, it } from 'vitest';
import type { MusicFileQuality } from '@mediarr/shared';
import type {
  MusicQualityProfileRow,
  MusicTrackCandidateRow,
} from '../library/store.js';
import { selectMusicUpgradeCandidates } from './wanted.js';

function track(overrides: Partial<MusicTrackCandidateRow> = {}): MusicTrackCandidateRow {
  return {
    id: 'track-1',
    albumId: 'album-1',
    discNumber: 1,
    trackNumber: 1,
    title: 'Love Me Do',
    durationMs: null,
    isrc: null,
    mediaItemId: 'mi-1',
    filePath: '/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3',
    quality: { format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' },
    artistQualityProfileId: null,
    artistName: 'The Beatles',
    albumTitle: 'Please Please Me',
    ...overrides,
  };
}

function profile(overrides: Partial<MusicQualityProfileRow> = {}): MusicQualityProfileRow {
  return {
    id: 'qp-1',
    name: 'Any',
    isDefault: true,
    qualities: [{ format: 'flac' }],
    upgradeAllowed: true,
    createdAt: new Date('2026-12-15T00:00:00Z'),
    ...overrides,
  };
}

function quality(format: MusicFileQuality['format']): MusicFileQuality {
  return { format, bitrateKbps: null, gradedFrom: 'filename' };
}

describe('selectMusicUpgradeCandidates', () => {
  it('selects tracks below their artist\'s effective profile cutoff', () => {
    const selected = selectMusicUpgradeCandidates([track()], [profile()]);
    expect(selected.map((row) => row.id)).toEqual(['track-1']);
  });

  it('excludes tracks at or above the cutoff', () => {
    const atCutoff = track({ quality: quality('flac') });
    const aboveCutoff = track({ id: 'track-2', quality: quality('flac') });
    expect(selectMusicUpgradeCandidates([atCutoff, aboveCutoff], [profile()])).toEqual([]);
  });

  it('excludes ungraded and corruptly graded tracks — never guessed', () => {
    const ungraded = track({ quality: null });
    const corrupt = track({ id: 'track-2', quality: { bogus: true } });
    expect(selectMusicUpgradeCandidates([ungraded, corrupt], [profile()])).toEqual([]);
  });

  it('excludes tracks when upgrades are disallowed', () => {
    const locked = profile({ upgradeAllowed: false });
    expect(selectMusicUpgradeCandidates([track()], [locked])).toEqual([]);
  });

  it('uses the assigned artist profile over the default', () => {
    const assigned = profile({
      id: 'qp-2',
      name: 'Lossy',
      isDefault: false,
      qualities: [{ format: 'mp3' }],
    });
    // mp3 sits AT the assigned cutoff but BELOW the default's flac-only
    // one: the assignment wins, so it is not a candidate.
    const atAssignedCutoff = track({ artistQualityProfileId: 'qp-2', quality: quality('mp3') });
    const belowDefaultCutoff = track({ id: 'track-2', quality: quality('mp3') });
    expect(
      selectMusicUpgradeCandidates([atAssignedCutoff, belowDefaultCutoff], [profile(), assigned]),
    ).toEqual([belowDefaultCutoff]);
  });

  it('falls back to the default for null and dangling assignments', () => {
    const onlyNonDefault = profile({ id: 'qp-2', name: 'HD', isDefault: false });
    const nullAssignment = track();
    const dangling = track({ id: 'track-2', artistQualityProfileId: 'qp-deleted' });
    // No default profile exists: neither track has a usable profile.
    expect(selectMusicUpgradeCandidates([nullAssignment, dangling], [onlyNonDefault])).toEqual([]);

    // With the seeded default present, both fall back to it and grade
    // against its cutoff.
    const fallbackRows = selectMusicUpgradeCandidates([nullAssignment, dangling], [profile()]);
    expect(fallbackRows.map((row) => row.id)).toEqual(['track-1', 'track-2']);
  });

  it('selects nothing when there are no tracks or no profiles', () => {
    expect(selectMusicUpgradeCandidates([], [profile()])).toEqual([]);
    expect(selectMusicUpgradeCandidates([track()], [])).toEqual([]);
  });

  it('is order-independent in the profile list (cutoff comes from ranks)', () => {
    // flac is the best allowed quality even listed last: the mp3 track
    // is still below the cutoff and still selected.
    const worstFirst = profile({
      qualities: [{ format: 'mp3' }, { format: 'flac' }],
    });
    const selected = selectMusicUpgradeCandidates([track({ quality: quality('mp3') })], [worstFirst]);
    expect(selected.map((row) => row.id)).toEqual(['track-1']);
  });
});