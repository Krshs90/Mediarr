import { describe, expect, it } from 'vitest';
import {
  BOOK_NAMING_FORMAT_MAX_LENGTH,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  MOVIE_NAMING_FORMAT_MAX_LENGTH,
  MUSIC_NAMING_FORMAT_MAX_LENGTH,
  parseBookNamingFormat,
  parseEpisodeNamingFormat,
  parseMovieNamingFormat,
  parseMusicNamingFormat,
  type BookQuality,
  type MusicQuality,
  type TvQuality,
} from '@mediarr/shared';
import {
  DOWNLOAD_CLIENT_TYPE_LABEL,
  INDEXER_PROTOCOL_LABEL,
  addQuality,
  apiErrorText,
  bookAddQuality,
  bookMoveQuality,
  bookNamingErrorText,
  bookNamingFormatIssueText,
  bookQualityKey,
  bookQualityProfileErrorText,
  bookRemoveQuality,
  downloadClientErrorText,
  downloadClientHealthText,
  downloadClientProbeMessageText,
  downloadClientTestResultText,
  downloadDefaultsErrorText,
  downloadImportSettingsErrorText,
  episodeNamingErrorText,
  filenameAttributionErrorText,
  healthText,
  indexerCategoriesText,
  indexerErrorText,
  indexerHealthText,
  indexerRefetchInterval,
  indexerProbeMessageText,
  indexerTestResultText,
  moveQuality,
  movieNamingErrorText,
  movieNamingFormatIssueText,
  musicAddQuality,
  musicMoveQuality,
  musicNamingErrorText,
  musicNamingFormatIssueText,
  musicQualityKey,
  musicQualityProfileErrorText,
  musicRemoveQuality,
  namingFormatIssueText,
  parseIndexerCategories,
  qualityKey,
  qualityProfileErrorText,
  removeQuality,
  rootFolderErrorText,
  solverSettingsErrorText,
  syncErrorText,
  testResultText,
  userErrorText,
} from './helpers';
import { ApiError } from '../../lib/api';

function apiError(status: number, code: string): ApiError {
  return new ApiError(status, { error: code });
}

describe('apiErrorText', () => {
  it('maps known credential and request codes', () => {
    expect(apiErrorText(apiError(422, 'credential_required'))).toContain('A credential is required');
    expect(apiErrorText(apiError(422, 'invalid_credentials'))).toBe(
      'The media server rejected those credentials.',
    );
    expect(apiErrorText(apiError(422, 'credential_key_required'))).toContain('CREDENTIAL_KEY');
    expect(apiErrorText(apiError(400, 'invalid_request'))).toContain('plain http(s) address');
  });

  it('falls back to the HTTP status for unknown codes', () => {
    expect(apiErrorText(apiError(500, 'something_else'))).toBe('Request failed (HTTP 500).');
  });

  it('falls back for non-ApiError values', () => {
    expect(apiErrorText(new Error('boom'))).toBe('Something went wrong.');
    expect(apiErrorText(null)).toBe('Something went wrong.');
  });
});

describe('syncErrorText', () => {
  it('maps static sync reason codes', () => {
    expect(syncErrorText('not_found')).toBe('The library or its media server no longer exists.');
    expect(syncErrorText('malformed_payload')).toContain('unexpected payload');
    expect(syncErrorText('empty_listing')).toContain('its items were kept');
    expect(syncErrorText('credential_key_required')).toContain('CREDENTIAL_KEY');
  });

  it('delegates probe-style codes to the probe mapper', () => {
    expect(syncErrorText('timeout')).toBe('The server did not respond in time.');
    expect(syncErrorText('unexpected_status_503')).toBe('The server returned HTTP 503.');
  });

  it('falls back for null', () => {
    expect(syncErrorText(null)).toBe('Connection failed.');
  });
});

describe('userErrorText', () => {
  it('maps user-management codes', () => {
    expect(userErrorText(apiError(422, 'invalid_credentials'))).toBe(
      'Your current password is incorrect.',
    );
    expect(userErrorText(apiError(409, 'username_conflict'))).toContain('already taken');
    expect(userErrorText(apiError(409, 'last_admin'))).toContain('last admin');
    expect(userErrorText(apiError(409, 'cannot_delete_self'))).toContain('your own account');
    expect(userErrorText(apiError(404, 'not_found'))).toContain('no longer exists');
  });

  it('falls back for unknown codes and non-errors', () => {
    expect(userErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(userErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('rootFolderErrorText', () => {
  it('maps root-folder codes', () => {
    expect(rootFolderErrorText(apiError(422, 'invalid_path'))).toContain('absolute');
    expect(rootFolderErrorText(apiError(409, 'path_conflict'))).toContain('exact path');
    expect(rootFolderErrorText(apiError(409, 'path_overlap'))).toContain('overlaps');
  });

  it('maps the save-time path check codes (issue #337)', () => {
    expect(rootFolderErrorText(apiError(400, 'path_not_found'))).toContain('does not exist');
    expect(rootFolderErrorText(apiError(400, 'not_a_directory'))).toContain('not a directory');
    expect(rootFolderErrorText(apiError(400, 'path_not_writable'))).toContain('cannot write');
    expect(rootFolderErrorText(apiError(503, 'path_unresponsive'))).toContain('no answer');
  });

  it('falls back for unknown codes and non-errors', () => {
    expect(rootFolderErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(rootFolderErrorText(undefined)).toBe('Something went wrong.');
  });
});

describe('testResultText', () => {
  it('describes a successful connection', () => {
    expect(
      testResultText({ ok: true, serverName: 'My Plex', version: '1.41.3' }),
    ).toBe('Connected — My Plex · 1.41.3');
    expect(testResultText({ ok: true })).toBe('Connected');
  });

  it('describes a failed connection via probe codes', () => {
    expect(testResultText({ ok: false, message: 'unauthorized' })).toBe(
      'Rejected: the token or credentials are not valid.',
    );
    expect(testResultText({ ok: false, message: 'unexpected_status_401' })).toBe(
      'The server returned HTTP 401.',
    );
    expect(testResultText({ ok: false })).toBe('Connection failed.');
  });
});

describe('healthText', () => {
  it('describes an unhealthy server', () => {
    expect(
      healthText({ ok: false, message: 'unreachable', checkedAt: '2026-12-09T00:00:00.000Z' }),
    ).toBe('Unhealthy — Could not reach the server.');
  });

  it('describes a healthy server with name, version, and check time', () => {
    const text = healthText({
      ok: true,
      serverName: 'My Plex',
      version: '1.41.3',
      checkedAt: '2026-12-09T00:00:00.000Z',
    });
    expect(text).toMatch(/^Healthy — My Plex · 1\.41\.3 · checked .+/);
  });
});

describe('qualityProfileErrorText (issue #112)', () => {
  it('maps the quality-profile API codes', () => {
    expect(qualityProfileErrorText(apiError(400, 'duplicate_quality'))).toContain(
      'already in the list',
    );
    expect(qualityProfileErrorText(apiError(400, 'empty_qualities'))).toContain('at least one');
    expect(qualityProfileErrorText(apiError(409, 'name_conflict'))).toContain(
      'already uses that name',
    );
    expect(qualityProfileErrorText(apiError(409, 'default_protected'))).toContain(
      'cannot be deleted',
    );
    expect(qualityProfileErrorText(apiError(404, 'not_found'))).toContain('no longer exists');
    expect(qualityProfileErrorText(apiError(400, 'invalid_request'))).toContain('1-100');
  });

  it('falls back for unknown codes and non-errors', () => {
    expect(qualityProfileErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(qualityProfileErrorText(null)).toBe('Something went wrong.');
  });
});

describe('episodeNamingErrorText (issue #112)', () => {
  it('maps invalid_format with its parse reason', () => {
    expect(
      episodeNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'empty' })),
    ).toBe('The format cannot be empty.');
    expect(
      episodeNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'too_long' })),
    ).toContain(`${EPISODE_NAMING_FORMAT_MAX_LENGTH} characters`);
  });

  it('lists the offending tokens and the allowed vocabulary', () => {
    const text = episodeNamingErrorText(
      new ApiError(400, {
        error: 'invalid_format',
        reason: 'unknown_placeholder',
        unknown: ['{seasn}', '{episode}'],
      }),
    );
    expect(text).toContain('placeholders');
    expect(text).toContain('{seasn}, {episode}');
    expect(text).toContain('{series}');
  });

  it('uses the singular form for one unknown token', () => {
    const text = episodeNamingErrorText(
      new ApiError(400, {
        error: 'invalid_format',
        reason: 'unknown_placeholder',
        unknown: ['{seasn}'],
      }),
    );
    expect(text).toContain('Unknown placeholder: {seasn}.');
  });

  it('maps episode_not_found and invalid_request', () => {
    expect(episodeNamingErrorText(apiError(404, 'episode_not_found'))).toContain('no longer');
    expect(episodeNamingErrorText(apiError(400, 'invalid_request'))).toBe('Check the format.');
  });

  it('falls back for unrecognized reasons, codes and non-errors', () => {
    expect(
      episodeNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'weird' })),
    ).toBe('That format is not valid.');
    expect(episodeNamingErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(episodeNamingErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('filenameAttributionErrorText (issue #120)', () => {
  it('maps the invalid-request code', () => {
    expect(filenameAttributionErrorText(apiError(400, 'invalid_request'))).toBe(
      'The setting must be a boolean — try toggling again.',
    );
  });

  it('falls back for unknown codes and non-ApiError values', () => {
    expect(filenameAttributionErrorText(apiError(500, 'weird'))).toBe(
      'Request failed (HTTP 500).',
    );
    expect(filenameAttributionErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('namingFormatIssueText (issue #112)', () => {
  it('mirrors the shared parser through the same messages', () => {
    expect(namingFormatIssueText(parseEpisodeNamingFormat(''))).toBe(
      'The format cannot be empty.',
    );
    expect(namingFormatIssueText(parseEpisodeNamingFormat('{series} - {seasn} {seasn}'))).toContain(
      '{seasn}',
    );
    expect(namingFormatIssueText(parseEpisodeNamingFormat('{series}'))).toBeNull();
  });
});

describe('movieNamingFormatIssueText (issue #38)', () => {
  it('mirrors the shared parser through the movie vocabulary', () => {
    expect(movieNamingFormatIssueText(parseMovieNamingFormat(''))).toBe(
      'The format cannot be empty.',
    );
    expect(
      movieNamingFormatIssueText(parseMovieNamingFormat('{movie} ({production year}')),
    ).toContain('{production year}');
    expect(movieNamingFormatIssueText(parseMovieNamingFormat('{movie} ({year})'))).toBeNull();
  });

  it('does not share the episode vocabulary', () => {
    expect(movieNamingFormatIssueText(parseMovieNamingFormat('{series}'))).toContain('{series}');
    expect(movieNamingFormatIssueText(parseMovieNamingFormat('{movie}'))).toBeNull();
  });
});

describe('movieNamingErrorText (issue #38)', () => {
  it('maps the invalid_format reason through the movie vocabulary', () => {
    expect(
      movieNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'empty' })),
    ).toBe('The format cannot be empty.');
    expect(
      movieNamingErrorText(
        new ApiError(400, {
          error: 'invalid_format',
          reason: 'unknown_placeholder',
          unknown: ['{series}'],
        }),
      ),
    ).toContain('{movie}, {year}');
    expect(
      movieNamingErrorText(
        new ApiError(400, { error: 'invalid_format', reason: 'too_long' }),
      ),
    ).toContain(`at most ${MOVIE_NAMING_FORMAT_MAX_LENGTH} characters`);
  });

  it('maps the movie-not-found and invalid-request codes', () => {
    expect(movieNamingErrorText(apiError(404, 'movie_not_found'))).toContain('no longer');
    expect(movieNamingErrorText(apiError(400, 'invalid_request'))).toBe('Check the format.');
  });

  it('falls back for unrecognized reasons, codes and non-errors', () => {
    expect(
      movieNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'weird' })),
    ).toBe('That format is not valid.');
    expect(movieNamingErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(movieNamingErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('quality allow-list editing helpers (issue #112)', () => {
  const web1080: TvQuality = { resolution: '1080p', source: 'web' };
  const bluray2160: TvQuality = { resolution: '2160p', source: 'bluray' };
  const hdtv720: TvQuality = { resolution: '720p', source: 'hdtv' };

  it('qualityKey identifies a catalog pair', () => {
    expect(qualityKey(web1080)).toBe('1080p:web');
  });

  it('addQuality appends in order and ignores duplicates', () => {
    expect(addQuality([], web1080)).toEqual([web1080]);
    expect(addQuality([web1080], web1080)).toEqual([web1080]);
    expect(addQuality([web1080], bluray2160)).toEqual([web1080, bluray2160]);
  });

  it('removeQuality drops by pair, not position', () => {
    expect(removeQuality([web1080, bluray2160], bluray2160)).toEqual([web1080]);
    expect(removeQuality([web1080], hdtv720)).toEqual([web1080]);
  });

  it('moveQuality reorders one slot and no-ops at the edges', () => {
    expect(moveQuality([web1080, bluray2160, hdtv720], 2, -1)).toEqual([
      web1080,
      hdtv720,
      bluray2160,
    ]);
    expect(moveQuality([web1080, bluray2160], 0, -1)).toEqual([web1080, bluray2160]);
    expect(moveQuality([web1080, bluray2160], 1, 1)).toEqual([web1080, bluray2160]);
    expect(moveQuality([web1080, bluray2160], -1, 1)).toEqual([web1080, bluray2160]);
  });

  it('never mutates the input list', () => {
    const list = [web1080, bluray2160];
    moveQuality(list, 0, 1);
    addQuality(list, hdtv720);
    removeQuality(list, web1080);
    expect(list).toEqual([web1080, bluray2160]);
  });
});

describe('indexer helpers (issue #80)', () => {
  it('INDEXER_PROTOCOL_LABEL covers every protocol', () => {
    expect(INDEXER_PROTOCOL_LABEL).toEqual({
      torznab: 'Torznab',
      newznab: 'Newznab',
      // Feed indexers (#243).
      rss: 'RSS',
      // Definition-driven scraped sites (#244).
      scraper: 'Scraper',
    });
  });

  it('indexerErrorText maps the static API codes', () => {
    expect(indexerErrorText(apiError(409, 'name_conflict'))).toBe(
      'Another indexer already uses that name.',
    );
    expect(indexerErrorText(apiError(503, 'credential_key_required'))).toContain('CREDENTIAL_KEY');
    expect(indexerErrorText(apiError(404, 'not_found'))).toContain('no longer exists');
    expect(indexerErrorText(apiError(400, 'invalid_request'))).toContain('plain http(s) address');
  });

  it('indexerErrorText falls back like the other mappers', () => {
    expect(indexerErrorText(apiError(500, 'something_else'))).toBe('Request failed (HTTP 500).');
    expect(indexerErrorText(null)).toBe('Something went wrong.');
  });

  it('indexerProbeMessageText maps the solver codes (#245)', () => {
    expect(indexerProbeMessageText('solver_unreachable')).toContain('could not be reached');
    expect(indexerProbeMessageText('solver_error')).toContain('could not load the page');
  });

  it('solverSettingsErrorText maps the solver settings codes (#245)', () => {
    expect(solverSettingsErrorText(apiError(400, 'invalid_request'))).toContain(
      'plain http(s) address',
    );
    expect(solverSettingsErrorText(apiError(500, 'internal_error'))).toContain('HTTP 500');
    expect(solverSettingsErrorText(new Error('boom'))).toBe('Something went wrong.');
  });

  it('indexerProbeMessageText maps indexer codes and delegates network codes', () => {
    expect(indexerProbeMessageText('invalid_api_key')).toContain('API key is not valid');
    expect(indexerProbeMessageText('access_denied')).toContain('rejected the request');
    expect(indexerProbeMessageText('rate_limited')).toContain('rate limiting');
    expect(indexerProbeMessageText('malformed_feed')).toContain('not a feed');
    // Scraper-provider codes (#244).
    expect(indexerProbeMessageText('malformed_page')).toContain('could not parse');
    expect(indexerProbeMessageText('unknown_definition')).toContain('no longer built in');
    expect(indexerProbeMessageText('search_failed')).toContain('health probe failed');
    expect(indexerProbeMessageText('timeout')).toBe('The server did not respond in time.');
    expect(indexerProbeMessageText('unexpected_status_503')).toBe(
      'The server returned HTTP 503.',
    );
    expect(indexerProbeMessageText(undefined)).toBe('Connection failed.');
  });

  it('indexerTestResultText renders probe outcomes', () => {
    expect(indexerTestResultText({ ok: true, name: 'NZBGeek' })).toBe('Connected — NZBGeek');
    expect(indexerTestResultText({ ok: true })).toBe('Connected');
    expect(indexerTestResultText({ ok: false, message: 'invalid_api_key' })).toContain(
      'API key is not valid',
    );
  });

  it('indexerHealthText renders the persisted outcome', () => {
    expect(indexerHealthText({ ok: true, checkedAt: '2026-12-12T00:00:00.000Z' })).toContain(
      'Healthy',
    );
    // The sweep is hourly, so a failure must say how old it is.
    expect(
      indexerHealthText({ ok: false, message: 'unreachable', checkedAt: '2026-12-12T00:00:00.000Z' }),
    ).toMatch(/^Unhealthy — Could not reach the server\. Checked .+\.$/);
  });

  it('indexerRefetchInterval polls only while an enabled indexer is unchecked', () => {
    const checked = { ok: true, checkedAt: '2026-12-12T00:00:00.000Z' };
    expect(indexerRefetchInterval(undefined)).toBe(false);
    expect(indexerRefetchInterval([{ enabled: true, health: checked }])).toBe(false);
    expect(indexerRefetchInterval([{ enabled: false, health: null }])).toBe(false);
    expect(
      indexerRefetchInterval([
        { enabled: true, health: checked },
        { enabled: true, health: null },
      ]),
    ).toBeGreaterThan(0);
  });

  it('parseIndexerCategories accepts empty, lists, and rejects anything else', () => {
    expect(parseIndexerCategories('')).toEqual({ ok: true, categories: [] });
    expect(parseIndexerCategories('  ')).toEqual({ ok: true, categories: [] });
    expect(parseIndexerCategories('5000, 5030 ,5040')).toEqual({
      ok: true,
      categories: [5000, 5030, 5040],
    });
    // Duplicates collapse, first occurrence wins.
    expect(parseIndexerCategories('5040,5040,5000')).toEqual({
      ok: true,
      categories: [5040, 5000],
    });
    expect(parseIndexerCategories('5000, abc')).toEqual({ ok: false });
    expect(parseIndexerCategories('-1')).toEqual({ ok: false });
    expect(parseIndexerCategories('0')).toEqual({ ok: false });
    expect(parseIndexerCategories('5.5')).toEqual({ ok: false });
  });

  it('indexerCategoriesText summarizes the restriction', () => {
    expect(indexerCategoriesText([])).toBe('All categories');
    expect(indexerCategoriesText([5040, 5070])).toBe('Categories: 5040, 5070');
  });
});
describe('musicNamingFormatIssueText (issue #42)', () => {
  it('mirrors the shared parser through the music vocabulary', () => {
    expect(musicNamingFormatIssueText(parseMusicNamingFormat(''))).toBe(
      'The format cannot be empty.',
    );
    expect(musicNamingFormatIssueText(parseMusicNamingFormat('{artist} ({disc}'))).toContain(
      '{disc}',
    );
    expect(
      musicNamingFormatIssueText(
        parseMusicNamingFormat('{artist} - {album} - {track:00} - {title}'),
      ),
    ).toBeNull();
  });

  it('does not share the movie vocabulary', () => {
    expect(musicNamingFormatIssueText(parseMusicNamingFormat('{movie}'))).toContain('{movie}');
    expect(musicNamingFormatIssueText(parseMusicNamingFormat('{artist}'))).toBeNull();
  });
});

describe('musicNamingErrorText (issue #42)', () => {
  it('maps the invalid_format reason through the music vocabulary', () => {
    expect(
      musicNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'empty' })),
    ).toBe('The format cannot be empty.');
    expect(
      musicNamingErrorText(
        new ApiError(400, {
          error: 'invalid_format',
          reason: 'unknown_placeholder',
          unknown: ['{movie}'],
        }),
      ),
    ).toContain('{artist}');
    expect(
      musicNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'too_long' })),
    ).toContain(`at most ${MUSIC_NAMING_FORMAT_MAX_LENGTH} characters`);
  });

  it('maps the track-not-found and invalid-request codes', () => {
    expect(musicNamingErrorText(apiError(404, 'track_not_found'))).toContain('no longer');
    expect(musicNamingErrorText(apiError(400, 'invalid_request'))).toBe('Check the format.');
  });

  it('falls back for unrecognized reasons, codes and non-errors', () => {
    expect(
      musicNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'weird' })),
    ).toBe('That format is not valid.');
    expect(musicNamingErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(musicNamingErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('musicQualityProfileErrorText (issue #42)', () => {
  it('maps the profile codes with music wording', () => {
    expect(musicQualityProfileErrorText(apiError(400, 'duplicate_quality'))).toContain(
      'each format can appear only once',
    );
    expect(musicQualityProfileErrorText(apiError(400, 'empty_qualities'))).toContain('format');
    expect(musicQualityProfileErrorText(apiError(409, 'name_conflict'))).toContain('name');
    expect(musicQualityProfileErrorText(apiError(409, 'default_protected'))).toContain(
      'cannot be deleted',
    );
    expect(musicQualityProfileErrorText(apiError(404, 'not_found'))).toContain('no longer');
    expect(musicQualityProfileErrorText(apiError(404, 'artist_not_found'))).toContain('artist');
    expect(musicQualityProfileErrorText(apiError(400, 'unknown_profile'))).toContain('no longer');
  });

  it('falls back for unknown codes and non-errors', () => {
    expect(musicQualityProfileErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(musicQualityProfileErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('music quality allow-list editing helpers (issue #42)', () => {
  const flac: MusicQuality = { format: 'flac' };
  const mp3: MusicQuality = { format: 'mp3' };

  it('musicQualityKey identifies a catalog format', () => {
    expect(musicQualityKey(flac)).toBe('flac');
  });

  it('musicAddQuality appends and ignores duplicates', () => {
    expect(musicAddQuality([], flac)).toEqual([flac]);
    expect(musicAddQuality([flac], mp3)).toEqual([flac, mp3]);
    expect(musicAddQuality([flac], flac)).toEqual([flac]);
  });

  it('musicRemoveQuality removes by format', () => {
    expect(musicRemoveQuality([flac, mp3], flac)).toEqual([mp3]);
    expect(musicRemoveQuality([flac], mp3)).toEqual([flac]);
  });

  it('musicMoveQuality reorders and no-ops out of range', () => {
    expect(musicMoveQuality([flac, mp3], 0, 1)).toEqual([mp3, flac]);
    expect(musicMoveQuality([flac, mp3], 1, -1)).toEqual([mp3, flac]);
    expect(musicMoveQuality([flac, mp3], 0, -1)).toEqual([flac, mp3]);
    expect(musicMoveQuality([flac, mp3], 1, 1)).toEqual([flac, mp3]);
  });
});

describe('bookNamingFormatIssueText (issue #46)', () => {
  it('mirrors the shared parser through the books vocabulary', () => {
    expect(bookNamingFormatIssueText(parseBookNamingFormat(''))).toBe(
      'The format cannot be empty.',
    );
    expect(bookNamingFormatIssueText(parseBookNamingFormat('{author} ({album}'))).toContain(
      '{album}',
    );
    expect(bookNamingFormatIssueText(parseBookNamingFormat('{author} - {title}'))).toBeNull();
  });

  it('does not share the music vocabulary', () => {
    expect(bookNamingFormatIssueText(parseBookNamingFormat('{album}'))).toContain('{album}');
    expect(bookNamingFormatIssueText(parseBookNamingFormat('{author}'))).toBeNull();
  });
});

describe('bookNamingErrorText (issue #46)', () => {
  it('maps the invalid_format reason through the books vocabulary', () => {
    expect(
      bookNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'empty' })),
    ).toBe('The format cannot be empty.');
    expect(
      bookNamingErrorText(
        new ApiError(400, {
          error: 'invalid_format',
          reason: 'unknown_placeholder',
          unknown: ['{album}'],
        }),
      ),
    ).toContain('{author}');
    expect(
      bookNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'too_long' })),
    ).toContain(`at most ${BOOK_NAMING_FORMAT_MAX_LENGTH} characters`);
  });

  it('maps the edition-not-found and invalid-request codes', () => {
    expect(bookNamingErrorText(apiError(404, 'edition_not_found'))).toContain('no longer');
    expect(bookNamingErrorText(apiError(400, 'invalid_request'))).toBe('Check the format.');
  });

  it('falls back for unrecognized reasons, codes and non-errors', () => {
    expect(
      bookNamingErrorText(new ApiError(400, { error: 'invalid_format', reason: 'weird' })),
    ).toBe('That format is not valid.');
    expect(bookNamingErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(bookNamingErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('bookQualityProfileErrorText (issue #46)', () => {
  it('maps the profile codes with books wording', () => {
    expect(bookQualityProfileErrorText(apiError(400, 'duplicate_quality'))).toContain(
      'each format can appear only once',
    );
    expect(bookQualityProfileErrorText(apiError(400, 'empty_qualities'))).toContain('format');
    expect(bookQualityProfileErrorText(apiError(409, 'name_conflict'))).toContain('name');
    expect(bookQualityProfileErrorText(apiError(409, 'default_protected'))).toContain(
      'cannot be deleted',
    );
    expect(bookQualityProfileErrorText(apiError(404, 'not_found'))).toContain('no longer');
    expect(bookQualityProfileErrorText(apiError(404, 'author_not_found'))).toContain('author');
    expect(bookQualityProfileErrorText(apiError(400, 'unknown_profile'))).toContain('no longer');
  });

  it('falls back for unknown codes and non-errors', () => {
    expect(bookQualityProfileErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(bookQualityProfileErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('books quality allow-list editing helpers (issue #46)', () => {
  const epub: BookQuality = { format: 'epub' };
  const mobi: BookQuality = { format: 'mobi' };

  it('bookQualityKey identifies a catalog format', () => {
    expect(bookQualityKey(epub)).toBe('epub');
  });

  it('bookAddQuality appends and ignores duplicates', () => {
    expect(bookAddQuality([], epub)).toEqual([epub]);
    expect(bookAddQuality([epub], mobi)).toEqual([epub, mobi]);
    expect(bookAddQuality([epub], epub)).toEqual([epub]);
  });

  it('bookRemoveQuality removes by format', () => {
    expect(bookRemoveQuality([epub, mobi], epub)).toEqual([mobi]);
    expect(bookRemoveQuality([epub], mobi)).toEqual([epub]);
  });

  it('bookMoveQuality reorders and no-ops out of range', () => {
    expect(bookMoveQuality([epub, mobi], 0, 1)).toEqual([mobi, epub]);
    expect(bookMoveQuality([epub, mobi], 1, -1)).toEqual([mobi, epub]);
    expect(bookMoveQuality([epub, mobi], 0, -1)).toEqual([epub, mobi]);
    expect(bookMoveQuality([epub, mobi], 1, 1)).toEqual([epub, mobi]);
  });
});

describe('download-client settings helpers (issue #33)', () => {
  it('labels the client types', () => {
    expect(DOWNLOAD_CLIENT_TYPE_LABEL).toEqual({
      transmission: 'Transmission',
      qbittorrent: 'qBittorrent',
    });
  });

  it('maps the download-client probe codes', () => {
    expect(downloadClientProbeMessageText('rpc_error')).toContain('rejected the request');
    // The shared network codes delegate to the media-server mapper.
    expect(downloadClientProbeMessageText('unreachable')).toContain('Could not reach');
    expect(downloadClientProbeMessageText('timeout')).toContain('did not respond in time');
    expect(downloadClientProbeMessageText('unexpected_status_503')).toContain('503');
    expect(downloadClientProbeMessageText(undefined)).toBe('Connection failed.');
  });

  it('renders probe and health outcomes', () => {
    expect(downloadClientTestResultText({ ok: true, version: '4.0.6' })).toBe(
      'Connected — 4.0.6',
    );
    expect(downloadClientTestResultText({ ok: true })).toBe('Connected');
    expect(downloadClientTestResultText({ ok: false, message: 'unauthorized' })).toContain(
      'not valid',
    );
    expect(
      downloadClientHealthText({ ok: true, version: 'v5.0.2', checkedAt: '2026-12-18T00:00:00Z' }),
    ).toContain('Healthy — v5.0.2');
    expect(downloadClientHealthText({ ok: true, checkedAt: '2026-12-18T00:00:00Z' })).toContain(
      'Healthy',
    );
    expect(
      downloadClientHealthText({ ok: false, message: 'timeout', checkedAt: '2026-12-18T00:00:00Z' }),
    ).toContain('Unhealthy');
  });

  it('maps the download-client API codes', () => {
    expect(downloadClientErrorText(apiError(400, 'credential_required'))).toContain(
      'both required',
    );
    expect(downloadClientErrorText(apiError(503, 'credential_key_required'))).toContain(
      'CREDENTIAL_KEY',
    );
    expect(downloadClientErrorText(apiError(404, 'not_found'))).toContain('no longer exists');
    expect(downloadClientErrorText(apiError(400, 'invalid_request'))).toContain('plain http(s)');
    expect(downloadClientErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(downloadClientErrorText('nope')).toBe('Something went wrong.');
  });

  it('maps the acquisition-defaults API codes', () => {
    expect(downloadDefaultsErrorText(apiError(400, 'not_found'))).toContain('no longer exists');
    expect(downloadDefaultsErrorText(apiError(400, 'invalid_request'))).toContain('sonarr');
    expect(downloadDefaultsErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
  });

  it('maps the download-import settings API codes', () => {
    expect(downloadImportSettingsErrorText(apiError(400, 'invalid_request'))).toContain('0644');
    expect(downloadImportSettingsErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
  });
});
