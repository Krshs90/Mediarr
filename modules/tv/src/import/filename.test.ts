import { describe, expect, it } from 'vitest';
import { parseEpisodePath, parseQuality, parseSeriesTitle } from './filename.js';

describe('parseEpisodePath — parsed patterns', () => {
  const cases: Array<[string, number, number[]]> = [
    // Standard SxxExx with release-style separators.
    ['Show.S01E02.1080p.BluRay.mkv', 1, [2]],
    ['/tv/Shows/show - s01e02 - pilot.mp4', 1, [2]],
    // Single-digit season/episode and spaced forms.
    ['Show S1 E2.mkv', 1, [2]],
    ['show s01 e02.avi', 1, [2]],
    // 1x02 shorthand.
    ['Show_1x02_epic.mkv', 1, [2]],
    ['Daredevil.S01E01.720p.x264.mkv', 1, [1]],
    // Multi-episode: joined, dashed, spaced.
    ['Show.S01E02E03.mkv', 1, [2, 3]],
    ['Show - S01E02-E03.mp4', 1, [2, 3]],
    ['Show S01E02 03.mkv', 1, [2, 3]],
    ['Show.S02E10E11E12.1080p.mkv', 2, [10, 11, 12]],
    // Specials land in season 0.
    ['show.s00e05.special.mkv', 0, [5]],
    // Windows paths.
    ['C:\\tv\\Show\\Season 1\\Show S01E04.mkv', 1, [4]],
    // Three- and four-digit episode numbers.
    ['Show.S01E103.mkv', 1, [103]],
    ['One.Piece.S01E1071.1080p.mkv', 1, [1071]],
    // Hyphenated multi-episode ranges expand intermediate episodes.
    ['Show.S01E01-E03.mkv', 1, [1, 2, 3]],
    ['Show.S01E01-03.mkv', 1, [1, 2, 3]],
    // Bare 4-digit years after the episode token are ignored, not split.
    ['Show.S01E05.2024.1080p.mkv', 1, [5]],
    ['Show.S01E01-2024.mkv', 1, [1]],
    // Hyphenated season and episode halves.
    ['Show.S01-E02.mkv', 1, [2]],
    ['Show - S01 - E02 - Pilot.mkv', 1, [2]],
    // A spaced hyphen needs the "e" to be a range; without it a number
    // starts the episode title.
    ['Show - S01E01 - E03.mkv', 1, [1, 2, 3]],
    ['Show - S01E05 - 24 Hours.mkv', 1, [5]],
    ['Show - S01E05 - 1984.mkv', 1, [5]],
    ['Show.S01E05-10bit.mkv', 1, [5]],
    // An air date ends the numbering — its month and day are no range.
    ['Show.S01E05.2024-01-15.mkv', 1, [5]],
    ['Show - S01E05 - 2024-01-15 - Title.mkv', 1, [5]],
    ['Show.S01E05-2024-01-15.mkv', 1, [5]],
    // Explicit ends too far apart to expand keep both ends.
    ['Show.S01E01-E60.mkv', 1, [1, 60]],
    // Ranges and single episodes combine.
    ['Show.S01E01-E04E06.mkv', 1, [1, 2, 3, 4, 6]],
    // Leading punctuation/brackets around the token.
    ['[Group] Show (S03E07) [1080p].mkv', 3, [7]],
    // Extensionless release names containing dots must not be truncated (#286).
    ['Mr. Robot S01E05 1080p WEB-DL x264-GRP', 1, [5]],
    // The codec behind an audio format is not 1x02 shorthand.
    ['Show.S01E05.1080p.WEB-DL.DD5.1x264-GRP', 1, [5]],
    ['Show.S01E05.1080p.WEB-DL.AAC2.0x265-GRP.mkv', 1, [5]],
    ['Show.1x05.1080p.WEB-DL.DD5.1x264-GRP', 1, [5]],
    // On its own it still is: long-running shows do reach episode 264.
    ['Show 1x264.mkv', 1, [264]],
  ];
  it.each(cases)('parses %s', (path, seasonNumber, episodes) => {
    expect(parseEpisodePath(path)).toEqual({ kind: 'parsed', seasonNumber, episodes });
  });
});

describe('parseEpisodePath — unparsed reporting', () => {
  it('reports no_season for episode words without a season token', () => {
    expect(parseEpisodePath('Show - Episode 5.mkv')).toEqual({
      kind: 'unparsed',
      reason: 'no_season',
    });
    expect(parseEpisodePath('Show ep 12.avi')).toEqual({
      kind: 'unparsed',
      reason: 'no_season',
    });
  });

  it('reports ambiguous when conflicting numbering tokens appear', () => {
    expect(parseEpisodePath('Show S01E01 S02E05.mkv')).toEqual({
      kind: 'unparsed',
      reason: 'ambiguous',
    });
    expect(parseEpisodePath('Show 1x01 S02E05.mkv')).toEqual({
      kind: 'unparsed',
      reason: 'ambiguous',
    });
  });

  it('reports no_numbering when only quality/release tokens are present', () => {
    for (const path of [
      'Show.720p.WEB-DL.x264.mkv',
      'Some.Show.2011.1080p.BluRay.DDPA5.1.mkv',
      'Show.1080x1920.mkv',
      'random files.mkv',
      'Show (2017).mkv',
    ]) {
      expect(parseEpisodePath(path)).toEqual({ kind: 'unparsed', reason: 'no_numbering' });
    }
  });

  it('never mistakes resolution or codec tokens for numbering', () => {
    // "1080p" after the token must not become a second episode number.
    expect(parseEpisodePath('Show.S01E02.1080p.mkv')).toEqual({
      kind: 'parsed',
      seasonNumber: 1,
      episodes: [2],
    });
    expect(parseEpisodePath('Show.S01E02.x264-GROUP.mkv')).toEqual({
      kind: 'parsed',
      seasonNumber: 1,
      episodes: [2],
    });
  });

  it('stays fast on hostile input (#100)', () => {
    const started = performance.now();
    for (const filler of [' ', '-', '- ', 'e', '9', ' 1', '-1']) {
      parseEpisodePath(`Show S01E02${filler.repeat(20_000)}p.mkv`);
      parseEpisodePath(`Show S01${filler.repeat(20_000)}p.mkv`);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('handles empty and dotless names gracefully', () => {
    expect(parseEpisodePath('')).toEqual({ kind: 'unparsed', reason: 'no_numbering' });
    expect(parseEpisodePath('/tv/Show/S01E02')).toEqual({
      kind: 'parsed',
      seasonNumber: 1,
      episodes: [2],
    });
  });
});

describe('parseQuality — token matrix (issue #110)', () => {
  const cases: Array<[string, string, string]> = [
    // [path, resolution, source]
    ['Show.S01E02.1080p.WEB-DL.mkv', '1080p', 'web'],
    ['Show.S01E02.1080p.BluRay.x264-GROUP.mkv', '1080p', 'bluray'],
    ['Show.S01E02.720p.HDTV.x264.mkv', '720p', 'hdtv'],
    ['Show.S01E02.2160p.WEBDL.x265.mkv', '2160p', 'web'],
    ['show.s01e02.480p.dvdrip.xvid.avi', '480p', 'dvd'],
    ['Show.S01E02.576p.DVD.mkv', '576p', 'dvd'],
    // Service tags fold onto their source; position vs resolution is
    // irrelevant because each category picks its own first occurrence.
    ['Show.S01E02.AMZN.WEBRip.1080p.mkv', '1080p', 'web'],
    ['Some.Show.2011.1080p.BluRay.DDPA5.1.mkv', '1080p', 'bluray'],
    ['Show.S01E02.PDTV.720p.mkv', '720p', 'hdtv'],
    ['Show BDRip 1080p.mkv', '1080p', 'bluray'],
    // Spaced, non-scene style still grades.
    ['/tv/Show/Season 1/Show S01E04 1080p WEB-DL.mkv', '1080p', 'web'],
  ];
  it.each(cases)('grades %s', (path, resolution, source) => {
    expect(parseQuality(path)).toEqual({ resolution, source, gradedFrom: 'filename' });
  });
});

describe('parseQuality — ungraded, never guessed', () => {
  it('returns null when only one side of the quality is present', () => {
    expect(parseQuality('Show.S01E02.1080p.mkv')).toBeNull();
    expect(parseQuality('Show.S01E02.BluRay.mkv')).toBeNull();
  });

  it('returns null when no quality tokens are present', () => {
    expect(parseQuality('Show.S01E02.mkv')).toBeNull();
    expect(parseQuality('random files.mkv')).toBeNull();
    expect(parseQuality('')).toBeNull();
  });

  it('never mistakes pixel counts or codec tokens for quality', () => {
    expect(parseQuality('Show.1080x1920.mkv')).toBeNull();
    expect(parseQuality('Show.S01E02.x264.mkv')).toBeNull();
  });

  it('takes the first occurrence when the same kind appears twice', () => {
    expect(parseQuality('Show.S01E02.720p.1080p.WEB-DL.mkv')).toEqual({
      resolution: '720p',
      source: 'web',
      gradedFrom: 'filename',
    });
  });

  it('ignores quality tokens in directory names', () => {
    expect(parseQuality('/tv/1080p WEB-DL/Show/Show S01E02.mkv')).toBeNull();
  });

  it('grades files without episode numbering', () => {
    // Quality is file-level: it does not depend on numbering parsing.
    expect(parseQuality('Show.2011.1080p.BluRay.mkv')).toEqual({
      resolution: '1080p',
      source: 'bluray',
      gradedFrom: 'filename',
    });
  });
});

describe('parseSeriesTitle — filename→series fallback (issue #98)', () => {
  const cases: Array<[string, string]> = [
    // [path, expected title]
    // The case that prompted #98: loose Jellyfin items, clean layout.
    ['Abbott Elementary - S01E01 - Pilot WEBDL-1080p.mkv', 'Abbott Elementary'],
    ['/tv/Abbott Elementary/Season 1/Abbott Elementary S01E02.mkv', 'Abbott Elementary'],
    // Scene-style separators fold to spaces, like tracked titles.
    ['Abbott.Elementary.S01E01.1080p.WEB-DL.mkv', 'Abbott Elementary'],
    ['Abbott_Elementary_S01E01.mkv', 'Abbott Elementary'],
    // Quality tokens BEFORE the episode token are stripped, not leaked.
    ['Abbott.Elementary.1080p.WEBDL.S01E01.mkv', 'Abbott Elementary'],
    ['Abbott.Elementary.WEB-DL.720p.S01E01.mkv', 'Abbott Elementary'],
    // Pixel counts stay out per the #87 guardrails.
    ['Show.1080x1920.S01E02.mkv', 'Show'],
    // Interior hyphens are title characters and survive.
    ['Spider-Man.S01E01.mkv', 'Spider-Man'],
    ['Spider-Man - S01E01.mkv', 'Spider-Man'],
    // 1x02 shorthand cuts the same way.
    ['Show 1x02.mkv', 'Show'],
    ['Show_1x02_epic.mkv', 'Show'],
    // Multi-episode tokens.
    ['Show.S01E02E03.mkv', 'Show'],
    // Hyphenated season and episode halves.
    ['Show - S01 - E02.mkv', 'Show'],
    // Original case is preserved for exact-title matching.
    ['breaking bad.S01E01.mkv', 'breaking bad'],
    ['Breaking Bad S01E01.mkv', 'Breaking Bad'],
    // Windows paths.
    ['C:\\tv\\Show\\Season 1\\Show S01E04.mkv', 'Show'],
  ];
  it.each(cases)('extracts %s', (path, title) => {
    expect(parseSeriesTitle(path)).toBe(title);
  });

  it('returns null when there is no episode token to cut at', () => {
    expect(parseSeriesTitle('random files.mkv')).toBeNull();
    expect(parseSeriesTitle('Show.720p.WEB-DL.x264.mkv')).toBeNull();
    expect(parseSeriesTitle('')).toBeNull();
  });

  it('returns null when nothing survives before the token', () => {
    expect(parseSeriesTitle('S01E02.mkv')).toBeNull();
    expect(parseSeriesTitle('1x02.mkv')).toBeNull();
    expect(parseSeriesTitle('1080p.WEB-DL.S01E02.mkv')).toBeNull();
    expect(parseSeriesTitle('1080x1920.S01E02.mkv')).toBeNull();
  });

  it('keeps word-boundary titles intact — "web" inside a name is not a token', () => {
    // \b guards mean only standalone tokens strip; a title word that
    // merely contains token letters survives.
    expect(parseSeriesTitle('Webster.S01E01.mkv')).toBe('Webster');
    expect(parseSeriesTitle('Blurred.Lines.S01E01.mkv')).toBe('Blurred Lines');
  });
});