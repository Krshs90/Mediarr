import { describe, expect, it } from 'vitest';
import {
  API_TOKEN_DTO,
  API_TOKEN_LIMIT_PER_USER,
  CREATE_API_TOKEN_REQUEST,
  EPISODE_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  MODULE_VISIBILITY_LIMIT,
  MODULE_VISIBILITY_REQUEST,
  MODULE_VISIBILITY_RESPONSE,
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

describe('API token schemas (issue #215)', () => {
  it('trims the token name and enforces the 1–100 bound', () => {
    expect(CREATE_API_TOKEN_REQUEST.parse({ name: '  agent  ' })).toEqual({ name: 'agent' });
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: '' }).success).toBe(false);
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: '   ' }).success).toBe(false);
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: 'x'.repeat(101) }).success).toBe(false);
    expect(CREATE_API_TOKEN_REQUEST.safeParse({ name: 'x'.repeat(100) }).success).toBe(true);
  });

  it('shapes the DTO without any plaintext or hash field', () => {
    const dto = API_TOKEN_DTO.parse({
      id: 'token-1',
      userId: 'user-1',
      name: 'agent',
      tokenPrefix: 'mdr_x7Qa1B',
      createdAt: '2026-12-18T00:00:00.000Z',
      lastUsedAt: null,
    });
    expect(dto.lastUsedAt).toBeNull();
    expect(Object.keys(dto).sort()).toEqual(
      ['createdAt', 'id', 'lastUsedAt', 'name', 'tokenPrefix', 'userId'].sort(),
    );
    // A DTO missing a required field is rejected, not defaulted.
    expect(API_TOKEN_DTO.safeParse({ id: 'token-1' }).success).toBe(false);
  });

  it('pins the per-user cap the server enforces', () => {
    expect(API_TOKEN_LIMIT_PER_USER).toBe(25);
  });
});

describe('module visibility schemas (issue #166)', () => {
  it('accepts slug-shaped module ids, including ids outside the registry', () => {
    // 'games' is no longer a web module — #213 removed its stub; slug-shaped
    // ids stay valid so a previously stored hidden value keeps parsing.
    expect(MODULE_VISIBILITY_REQUEST.parse({ hidden: ['tv', 'books', 'games'] })).toEqual({
      hidden: ['tv', 'books', 'games'],
    });
    expect(MODULE_VISIBILITY_REQUEST.parse({ hidden: [] })).toEqual({ hidden: [] });
  });

  it('rejects ids that are not lowercase slugs', () => {
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['TV'] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['tv shows'] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['-tv'] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: [''] }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: ['tv/books'] }).success).toBe(false);
  });

  it('enforces the list cap and the body shape', () => {
    const tooMany = Array.from({ length: MODULE_VISIBILITY_LIMIT + 1 }, (_, index) => `m${index}`);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: tooMany }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({ hidden: 'books' }).success).toBe(false);
    expect(MODULE_VISIBILITY_REQUEST.safeParse({}).success).toBe(false);
  });

  it('answers with the hidden list', () => {
    expect(MODULE_VISIBILITY_RESPONSE.parse({ hidden: ['books'] })).toEqual({
      hidden: ['books'],
    });
    expect(MODULE_VISIBILITY_RESPONSE.safeParse({}).success).toBe(false);
  });
});