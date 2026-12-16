import { describe, expect, it } from 'vitest';
import type { MusicFileQuality, MusicQuality } from '@mediarr/shared';
import { isUpgrade, meetsProfile, qualityRank } from './grade.js';

function quality(format: MusicFileQuality['format']): MusicFileQuality {
  return { format, bitrateKbps: null, gradedFrom: 'filename' };
}

function rank(format: MusicFileQuality['format']): number {
  const result = qualityRank({ format, bitrateKbps: null, gradedFrom: 'filename' });
  if (result === null) {
    throw new Error('catalog quality unexpectedly unranked');
  }
  return result;
}

// Best-first allow-list, matching the #109 contract. The catalog's best
// format (flac) is deliberately NOT on it, so the "better than the
// cutoff but disallowed" case exists — mirroring the movies test's
// 2160p-bluray-above-a-1080p-profile setup.
const PROFILE_LOSSLESS: MusicQuality[] = [{ format: 'alac' }, { format: 'mp3' }];

describe('qualityRank', () => {
  it('orders the catalog best-first (smaller rank is better)', () => {
    expect(rank('flac')).toBe(0);
    expect(rank('flac')).toBeLessThan(rank('alac'));
    expect(rank('alac')).toBeLessThan(rank('wav'));
    expect(rank('wav')).toBeLessThan(rank('aiff'));
    expect(rank('aiff')).toBeLessThan(rank('mp3'));
    expect(rank('mp3')).toBeLessThan(rank('aac'));
    expect(rank('aac')).toBeLessThan(rank('opus'));
  });

  it('ranks every lossless format above every lossy one', () => {
    for (const lossless of ['flac', 'alac', 'wav', 'aiff'] as const) {
      for (const lossy of ['mp3', 'aac', 'ogg', 'opus'] as const) {
        expect(rank(lossless)).toBeLessThan(rank(lossy));
      }
    }
  });
});

describe('meetsProfile', () => {
  it('accepts a quality on the allow-list', () => {
    expect(meetsProfile(quality('alac'), PROFILE_LOSSLESS)).toBe(true);
    expect(meetsProfile(quality('mp3'), PROFILE_LOSSLESS)).toBe(true);
  });

  it('rejects a format that is not allowed', () => {
    expect(meetsProfile(quality('flac'), PROFILE_LOSSLESS)).toBe(false);
  });

  it('rejects ungraded and empty-profile cases', () => {
    expect(meetsProfile(null, PROFILE_LOSSLESS)).toBe(false);
    expect(meetsProfile(quality('alac'), [])).toBe(false);
  });

  it('is order-independent (membership, not position)', () => {
    const worstFirst: MusicQuality[] = [...PROFILE_LOSSLESS].reverse();
    expect(meetsProfile(quality('mp3'), worstFirst)).toBe(true);
  });
});

describe('isUpgrade', () => {
  it('upgrades a format below the cutoff while upgrades are allowed', () => {
    expect(isUpgrade(quality('mp3'), PROFILE_LOSSLESS, true)).toBe(true);
  });

  it('does not upgrade a quality at or above the cutoff', () => {
    expect(isUpgrade(quality('alac'), PROFILE_LOSSLESS, true)).toBe(false);
    // Better than the cutoff but not on the allow-list: still no upgrade.
    expect(isUpgrade(quality('flac'), PROFILE_LOSSLESS, true)).toBe(false);
  });

  it('upgrades below-cutoff qualities that are not themselves allowed', () => {
    // Lidarr/Radarr semantics: below the cutoff means upgradeable even
    // when the exact format is disallowed (opus is not on
    // PROFILE_LOSSLESS).
    expect(isUpgrade(quality('opus'), PROFILE_LOSSLESS, true)).toBe(true);
  });

  it('never upgrades when upgrades are disallowed', () => {
    expect(isUpgrade(quality('mp3'), PROFILE_LOSSLESS, false)).toBe(false);
  });

  it('never upgrades ungraded or empty-profile cases', () => {
    expect(isUpgrade(null, PROFILE_LOSSLESS, true)).toBe(false);
    expect(isUpgrade(quality('mp3'), [], true)).toBe(false);
  });

  it('computes the cutoff from catalog rank, not list order', () => {
    const worstFirst: MusicQuality[] = [...PROFILE_LOSSLESS].reverse();
    // alac is the best allowed quality either way: at-cutoff is not an
    // upgrade, below-cutoff is.
    expect(isUpgrade(quality('alac'), worstFirst, true)).toBe(false);
    expect(isUpgrade(quality('mp3'), worstFirst, true)).toBe(true);
  });

  it('ignores bitrate for ranking — format is the only ranking input (#41)', () => {
    const withBitrate: MusicFileQuality = {
      format: 'mp3',
      bitrateKbps: 320,
      gradedFrom: 'filename',
    };
    expect(qualityRank(withBitrate)).toBe(rank('mp3'));
    expect(isUpgrade(withBitrate, PROFILE_LOSSLESS, true)).toBe(true);
  });
});