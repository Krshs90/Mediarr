import { describe, expect, it } from 'vitest';
import { normalizeTitle, releaseCarriesNames, titlesMatch } from './release-selection.js';

describe('normalizeTitle & titlesMatch (issue #286)', () => {
  it('folds apostrophes, accents, and ampersands', () => {
    expect(titlesMatch("Grey's Anatomy", 'Greys Anatomy')).toBe(true);
    expect(titlesMatch('Pokémon', 'Pokemon')).toBe(true);
    expect(titlesMatch('Law & Order', 'Law and Order')).toBe(true);
  });

  it('preserves non-Latin scripts and never matches on empty normalized strings', () => {
    expect(normalizeTitle('鬼滅の刃')).toBe('鬼滅の刃');
    expect(titlesMatch('鬼滅の刃', '進撃の巨人')).toBe(false);
    expect(titlesMatch('鬼滅の刃', '鬼滅の刃')).toBe(true);
    expect(titlesMatch('!!!', '???')).toBe(false);
    expect(titlesMatch(null, 'Dune')).toBe(false);
  });

  it('matches Unicode entity names with releaseCarriesNames', () => {
    expect(releaseCarriesNames('Pokémon - Greatest Hits [FLAC]', ['Pokemon', 'Greatest Hits'])).toBe(true);
    expect(releaseCarriesNames('鬼滅の刃 S01E01 1080p', ['進撃の巨人'])).toBe(false);
  });
});
