import { describe, expect, it } from 'vitest';
import type { BookFileQuality, BookQuality } from '@mediarr/shared';
import { isUpgrade, meetsProfile, qualityRank } from './grade.js';

function quality(format: BookFileQuality['format']): BookFileQuality {
  return { format, gradedFrom: 'filename' };
}

function rank(format: BookFileQuality['format']): number {
  const result = qualityRank({ format, gradedFrom: 'filename' });
  if (result === null) {
    throw new Error('catalog quality unexpectedly unranked');
  }
  return result;
}

// Best-first allow-list, matching the #109 contract. The catalog's best
// format (epub) is deliberately NOT on it, so the "better than the
// cutoff but disallowed" case exists — mirroring the music test's
// flac-above-an-alac-mp3-profile setup (#41).
const PROFILE_READER: BookQuality[] = [{ format: 'pdf' }, { format: 'azw3' }];

describe('qualityRank', () => {
  // The catalog order is the user-approved portability-first ranking
  // (2026-12-16, #45): open reflowable standard first, universal
  // fixed-layout PDF second, modern Kindle AZW3 third, legacy MOBI last.
  // Pin the full chain here so an accidental vocabulary reorder fails
  // the suite (smaller rank = better).
  it('orders the catalog best-first (smaller rank is better)', () => {
    expect(rank('epub')).toBe(0);
    expect(rank('epub')).toBeLessThan(rank('pdf'));
    expect(rank('pdf')).toBeLessThan(rank('azw3'));
    expect(rank('azw3')).toBeLessThan(rank('mobi'));
  });
});

describe('meetsProfile', () => {
  it('accepts a quality on the allow-list', () => {
    expect(meetsProfile(quality('pdf'), PROFILE_READER)).toBe(true);
    expect(meetsProfile(quality('azw3'), PROFILE_READER)).toBe(true);
  });

  it('rejects a format that is not allowed', () => {
    expect(meetsProfile(quality('epub'), PROFILE_READER)).toBe(false);
    expect(meetsProfile(quality('mobi'), PROFILE_READER)).toBe(false);
  });

  it('rejects ungraded and empty-profile cases', () => {
    expect(meetsProfile(null, PROFILE_READER)).toBe(false);
    expect(meetsProfile(quality('pdf'), [])).toBe(false);
  });

  it('is order-independent (membership, not position)', () => {
    const worstFirst: BookQuality[] = [...PROFILE_READER].reverse();
    expect(meetsProfile(quality('azw3'), worstFirst)).toBe(true);
  });
});

describe('isUpgrade', () => {
  it('upgrades a format below the cutoff while upgrades are allowed', () => {
    expect(isUpgrade(quality('mobi'), PROFILE_READER, true)).toBe(true);
  });

  it('does not upgrade a quality at or above the cutoff', () => {
    expect(isUpgrade(quality('pdf'), PROFILE_READER, true)).toBe(false);
    // Better than the cutoff but not on the allow-list: still no upgrade.
    expect(isUpgrade(quality('epub'), PROFILE_READER, true)).toBe(false);
  });

  it('upgrades below-cutoff qualities that are not themselves allowed', () => {
    // Readarr/Radarr semantics: below the cutoff means upgradeable even
    // when the exact format is disallowed (mobi is not on
    // PROFILE_READER).
    expect(isUpgrade(quality('mobi'), PROFILE_READER, true)).toBe(true);
  });

  it('never upgrades when upgrades are disallowed', () => {
    expect(isUpgrade(quality('mobi'), PROFILE_READER, false)).toBe(false);
  });

  it('never upgrades ungraded or empty-profile cases', () => {
    expect(isUpgrade(null, PROFILE_READER, true)).toBe(false);
    expect(isUpgrade(quality('mobi'), [], true)).toBe(false);
  });

  it('computes the cutoff from catalog rank, not list order', () => {
    const worstFirst: BookQuality[] = [...PROFILE_READER].reverse();
    // pdf is the best allowed quality either way: at-cutoff is not an
    // upgrade, below-cutoff is.
    expect(isUpgrade(quality('pdf'), worstFirst, true)).toBe(false);
    expect(isUpgrade(quality('mobi'), worstFirst, true)).toBe(true);
  });
});
