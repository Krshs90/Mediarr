import { parseMovieTitle } from '@mediarr/module-movies';
import { parseEpisodePath, parseSeriesTitle } from '@mediarr/module-tv';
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

/** Names as indexers write them, through the same parsers the sweeps use. */
describe('release names against tracked titles (#286)', () => {
  it.each([
    ['Dune.1080p.BluRay.x264-GRP', 'Dune'],
    ['Dune.2160p.WEB-DL.EVO', 'Dune'],
    ['Ocean.s.Eleven.2001.1080p.BluRay.x264-GRP', "Ocean's Eleven"],
    ['Oceans.Eleven.2001.1080p.BluRay.x264-GRP', "Ocean's Eleven"],
    ['L.Auberge.Espagnole.2002.1080p.BluRay.x264-GRP', "L'Auberge espagnole"],
    ['Fast.Furious.2009.1080p.BluRay.x264-GRP', 'Fast & Furious'],
    ['Fast.and.Furious.2009.1080p.BluRay.x264-GRP', 'Fast & Furious'],
  ])('movie %s is %s', (release, title) => {
    expect(titlesMatch(parseMovieTitle(release), title)).toBe(true);
  });

  it.each([
    ['Mr. Robot S01E05 1080p WEB-DL x264-GRP', 'Mr. Robot'],
    ['Grey.s.Anatomy.S01E05.1080p.WEB-DL.x264-GRP', "Grey's Anatomy"],
    ['Greys.Anatomy.S01E05.1080p.WEB-DL.x264-GRP', 'Grey’s Anatomy'],
    ['Law.Order.S01E05.1080p.WEB-DL.x264-GRP', 'Law & Order'],
    ['Law.and.Order.S01E05.1080p.WEB-DL.x264-GRP', 'Law & Order'],
    ['鬼灭之刃.Demon.Slayer.S01E05.1080p.WEB-DL.x264', 'Demon Slayer'],
    ['Show.S01E05.1080p.WEB-DL.DD5.1x264-GRP', 'Show'],
    ['Show.S01E05.1080p.WEB-DL.AAC2.0x264-GRP', 'Show™'],
  ])('episode %s is %s', (release, title) => {
    expect(parseEpisodePath(release)).toEqual({ kind: 'parsed', seasonNumber: 1, episodes: [5] });
    expect(titlesMatch(parseSeriesTitle(release), title)).toBe(true);
  });

  it.each([
    ['Destiny s Child - Survivor [FLAC]', ["Destiny's Child", 'Survivor']],
    ['Simon + Garfunkel - Bookends [FLAC]', ['Simon & Garfunkel', 'Bookends']],
    ['Simon and Garfunkel - Bookends [FLAC]', ['Simon & Garfunkel', 'Bookends']],
  ])('album %s names %j', (release, names) => {
    expect(releaseCarriesNames(release, names)).toBe(true);
  });

  // Marks tell letters apart outside Latin, Greek and Cyrillic.
  it.each([
    ['パパ', 'ハハ'],
    ['दिल', 'दल'],
    ['कल', 'काल'],
    ['鬼滅の刃 24', '24'],
    ['Law and Order', 'Law Order'],
    ['Dune Part Two', 'Dune'],
  ])('%s is not %s', (candidate, title) => {
    expect(titlesMatch(candidate, title)).toBe(false);
  });

  it.each([
    ['ポケモン', 'ホ\u309aケモン'],
    ['한국', '한국'.normalize('NFD')],
    ['Ёлки', 'Елки'],
  ])('%s is %s', (candidate, title) => {
    expect(titlesMatch(candidate, title)).toBe(true);
  });
});
