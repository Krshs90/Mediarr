import { describe, expect, it } from 'vitest';
import type { MovieFileQuality, TvQuality } from '@mediarr/shared';
import { isUpgrade, meetsProfile, qualityRank } from './grade.js';

function quality(
  resolution: TvQuality['resolution'],
  source: TvQuality['source'],
): MovieFileQuality {
  return { resolution, source, gradedFrom: 'filename' };
}

function rank(value: TvQuality['resolution'], source: TvQuality['source']): number {
  const result = qualityRank({ resolution: value, source });
  if (result === null) {
    throw new Error('catalog quality unexpectedly unranked');
  }
  return result;
}

// Best-first allow-list, matching the #109 contract.
const PROFILE_1080: TvQuality[] = [
  { resolution: '1080p', source: 'web' },
  { resolution: '720p', source: 'web' },
];

describe('qualityRank', () => {
  it('orders the catalog best-first (smaller rank is better)', () => {
    expect(rank('2160p', 'bluray')).toBe(0);
    expect(rank('2160p', 'bluray')).toBeLessThan(rank('1080p', 'bluray'));
    expect(rank('1080p', 'bluray')).toBeLessThan(rank('1080p', 'web'));
    expect(rank('1080p', 'web')).toBeLessThan(rank('1080p', 'hdtv'));
    expect(rank('1080p', 'hdtv')).toBeLessThan(rank('1080p', 'dvd'));
    expect(rank('1080p', 'dvd')).toBeLessThan(rank('720p', 'bluray'));
    expect(rank('720p', 'bluray')).toBeLessThan(rank('480p', 'dvd'));
  });
});

describe('meetsProfile', () => {
  it('accepts a quality on the allow-list', () => {
    expect(meetsProfile(quality('1080p', 'web'), PROFILE_1080)).toBe(true);
    expect(meetsProfile(quality('720p', 'web'), PROFILE_1080)).toBe(true);
  });

  it('rejects a same-resolution quality from a disallowed source', () => {
    expect(meetsProfile(quality('1080p', 'bluray'), PROFILE_1080)).toBe(false);
  });

  it('rejects ungraded and empty-profile cases', () => {
    expect(meetsProfile(null, PROFILE_1080)).toBe(false);
    expect(meetsProfile(quality('1080p', 'web'), [])).toBe(false);
  });

  it('is order-independent (membership, not position)', () => {
    const worstFirst: TvQuality[] = [...PROFILE_1080].reverse();
    expect(meetsProfile(quality('720p', 'web'), worstFirst)).toBe(true);
  });
});

describe('isUpgrade', () => {
  it('upgrades a quality below the cutoff while upgrades are allowed', () => {
    expect(isUpgrade(quality('720p', 'web'), PROFILE_1080, true)).toBe(true);
  });

  it('does not upgrade a quality at or above the cutoff', () => {
    expect(isUpgrade(quality('1080p', 'web'), PROFILE_1080, true)).toBe(false);
    // Better than the cutoff but not on the allow-list: still no upgrade.
    expect(isUpgrade(quality('2160p', 'bluray'), PROFILE_1080, true)).toBe(false);
  });

  it('upgrades below-cutoff qualities that are not themselves allowed', () => {
    // Radarr/Sonarr semantics: below the cutoff means upgradeable even
    // when the exact quality is disallowed (1080p bluray is not on
    // PROFILE_1080).
    expect(isUpgrade(quality('480p', 'bluray'), PROFILE_1080, true)).toBe(true);
  });

  it('never upgrades when upgrades are disallowed', () => {
    expect(isUpgrade(quality('720p', 'web'), PROFILE_1080, false)).toBe(false);
  });

  it('never upgrades ungraded or empty-profile cases', () => {
    expect(isUpgrade(null, PROFILE_1080, true)).toBe(false);
    expect(isUpgrade(quality('720p', 'web'), [], true)).toBe(false);
  });

  it('computes the cutoff from catalog rank, not list order', () => {
    const worstFirst: TvQuality[] = [...PROFILE_1080].reverse();
    // 1080p web is the best allowed quality either way: at-cutoff is not
    // an upgrade, below-cutoff is.
    expect(isUpgrade(quality('1080p', 'web'), worstFirst, true)).toBe(false);
    expect(isUpgrade(quality('720p', 'web'), worstFirst, true)).toBe(true);
  });
});