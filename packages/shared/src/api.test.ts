import { describe, expect, it } from 'vitest';
import {
  EPISODE_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  MOVIE_NAMING_DEFAULT_FORMAT,
  MOVIE_NAMING_FORMAT_MAX_LENGTH,
  parseEpisodeNamingFormat,
  parseMovieNamingFormat,
} from './api.js';

describe('parseEpisodeNamingFormat (issue #111)', () => {
  it('accepts the default format and trims surrounding whitespace', () => {
    expect(parseEpisodeNamingFormat(EPISODE_NAMING_DEFAULT_FORMAT)).toEqual({
      ok: true,
      format: EPISODE_NAMING_DEFAULT_FORMAT,
    });
    expect(parseEpisodeNamingFormat('  {episode:00}  ')).toEqual({
      ok: true,
      format: '{episode:00}',
    });
  });

  it('accepts literal text and unpaired braces', () => {
    expect(parseEpisodeNamingFormat('Show S01E{episode:00} [GRP]')).toEqual({
      ok: true,
      format: 'Show S01E{episode:00} [GRP]',
    });
    // Unpaired braces are literal text; a `{` … `}` span is one token.
    expect(parseEpisodeNamingFormat('left { bracket')).toEqual({
      ok: true,
      format: 'left { bracket',
    });
    expect(parseEpisodeNamingFormat('lone } brace')).toEqual({
      ok: true,
      format: 'lone } brace',
    });
  });

  it('rejects empty and non-string input', () => {
    expect(parseEpisodeNamingFormat('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat(undefined)).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat(42)).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects formats over the length cap', () => {
    const tooLong = '{series}'.padEnd(EPISODE_NAMING_FORMAT_MAX_LENGTH + 1, 'x');
    expect(parseEpisodeNamingFormat(tooLong)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('rejects unknown placeholders and lists them, deduped', () => {
    expect(
      parseEpisodeNamingFormat('{series} - S{season:00}E{episode:00} - {seasn} {seasn}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{seasn}'],
    });
    expect(
      parseEpisodeNamingFormat('{Series} {episode} {simple title}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{Series}', '{episode}'],
    });
  });

  it('treats nested-brace fragments as unknown tokens', () => {
    expect(parseEpisodeNamingFormat('{a{series}}')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{a{series}'],
    });
  });
});

describe('parseMovieNamingFormat (issue #37)', () => {
  it('accepts the default format and trims surrounding whitespace', () => {
    expect(parseMovieNamingFormat(MOVIE_NAMING_DEFAULT_FORMAT)).toEqual({
      ok: true,
      format: MOVIE_NAMING_DEFAULT_FORMAT,
    });
    expect(parseMovieNamingFormat('  {movie}  ')).toEqual({
      ok: true,
      format: '{movie}',
    });
  });

  it('accepts literal text and unpaired braces', () => {
    expect(parseMovieNamingFormat('The Matrix {year} [1080p]')).toEqual({
      ok: true,
      format: 'The Matrix {year} [1080p]',
    });
    // Unpaired braces are literal text; a `{` … `}` span is one token.
    expect(parseMovieNamingFormat('left { bracket')).toEqual({
      ok: true,
      format: 'left { bracket',
    });
    expect(parseMovieNamingFormat('lone } brace')).toEqual({
      ok: true,
      format: 'lone } brace',
    });
  });

  it('rejects empty and non-string input', () => {
    expect(parseMovieNamingFormat('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseMovieNamingFormat('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseMovieNamingFormat(undefined)).toEqual({ ok: false, reason: 'empty' });
    expect(parseMovieNamingFormat(42)).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects formats over the length cap', () => {
    const tooLong = '{movie}'.padEnd(MOVIE_NAMING_FORMAT_MAX_LENGTH + 1, 'x');
    expect(parseMovieNamingFormat(tooLong)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('rejects unknown placeholders and lists them, deduped', () => {
    expect(
      parseMovieNamingFormat('{movie} ({year}) - {production year} {production year}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{production year}'],
    });
    // Case-sensitive vocabulary: {Movie} is not {movie}.
    expect(parseMovieNamingFormat('{Movie} {year}')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{Movie}'],
    });
  });

  it('does not share the episode vocabulary (issue #111 tokens are unknown here)', () => {
    expect(parseMovieNamingFormat('{series} - {simple title}')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{series}', '{simple title}'],
    });
    // ...and vice versa: the movie vocabulary never leaks into episodes.
    expect(parseEpisodeNamingFormat('{movie} ({year})')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{movie}', '{year}'],
    });
  });
});