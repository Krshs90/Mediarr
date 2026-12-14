import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import { movieIdentifyConfirmLabel, movieManagementErrorText } from './movie-helpers';

describe('movieManagementErrorText (issue #38)', () => {
  it('maps the identify conflicts to actionable sentences', () => {
    expect(movieManagementErrorText(new ApiError(409, { error: 'tmdb_id_conflict' }))).toBe(
      'Another movie already holds that TMDB id.',
    );
    expect(movieManagementErrorText(new ApiError(409, { error: 'match_changed' }))).toBe(
      'The movie’s match changed — refresh the page and try again.',
    );
  });

  it('maps the unconfigured provider and the missing movie', () => {
    expect(
      movieManagementErrorText(new ApiError(503, { error: 'provider_not_configured' })),
    ).toBe('TMDB metadata is not configured on this server.');
    expect(movieManagementErrorText(new ApiError(404, { error: 'movie_not_found' }))).toBe(
      'Movie not found.',
    );
  });

  it('falls back for unknown codes and non-API errors', () => {
    expect(movieManagementErrorText(new ApiError(500, { error: 'internal_error' }))).toBe(
      'Request failed (HTTP 500).',
    );
    // A 404 without a parseable body still renders the not-found sentence —
    // the status is the actionable part.
    expect(movieManagementErrorText(new ApiError(404, null))).toBe('Movie not found.');
    expect(movieManagementErrorText(new Error('network down'))).toBe('Something went wrong.');
  });
});

describe('movieIdentifyConfirmLabel (issue #38)', () => {
  it('names the incoming match with its year and the id being replaced', () => {
    expect(
      movieIdentifyConfirmLabel(603, { title: 'The Matrix', releaseDate: '1999-03-31' }),
    ).toBe(
      'Replace the match with "The Matrix" (1999)? The movie is currently matched to TMDB 603.',
    );
  });

  it('omits the year when the provider reports no release date', () => {
    expect(
      movieIdentifyConfirmLabel(603, { title: 'The Matrix', releaseDate: null }),
    ).toBe('Replace the match with "The Matrix"? The movie is currently matched to TMDB 603.');
  });
});