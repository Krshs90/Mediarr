import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import {
  formatTrackDuration,
  musicFormatLabel,
  musicManagementErrorText,
  musicQualityBadgeText,
  trackPositionLabel,
  wantedTrackLabel,
} from './music-helpers';

describe('musicQualityBadgeText', () => {
  it('renders the format label, uppercased', () => {
    expect(musicQualityBadgeText({ format: 'flac', bitrateKbps: null, gradedFrom: 'filename' })).toBe(
      'FLAC',
    );
    expect(musicQualityBadgeText({ format: 'opus', bitrateKbps: null, gradedFrom: 'filename' })).toBe(
      'OPUS',
    );
  });

  it('appends an explicitly-parsed bitrate only', () => {
    expect(
      musicQualityBadgeText({ format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' }),
    ).toBe('MP3 · 320kbps');
    expect(
      musicQualityBadgeText({ format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' }),
    ).toBe('MP3');
  });

  it('renders no badge for ungraded rows', () => {
    expect(musicQualityBadgeText(null)).toBeNull();
  });
});

describe('musicFormatLabel', () => {
  it('uppercases the catalog format', () => {
    expect(musicFormatLabel('aac')).toBe('AAC');
  });
});

describe('formatTrackDuration', () => {
  it('renders m:ss with padded seconds', () => {
    expect(formatTrackDuration(124_000)).toBe('2:04');
    expect(formatTrackDuration(65_000)).toBe('1:05');
    expect(formatTrackDuration(0)).toBe('0:00');
  });

  it('rounds to the nearest second', () => {
    expect(formatTrackDuration(1_499)).toBe('0:01');
    expect(formatTrackDuration(60_400)).toBe('1:00');
  });

  it('renders an em dash for unknown durations', () => {
    expect(formatTrackDuration(null)).toBe('—');
  });
});

describe('trackPositionLabel', () => {
  it('zero-pads single-disc positions', () => {
    expect(trackPositionLabel(1, 5)).toBe('05');
    expect(trackPositionLabel(1, 12)).toBe('12');
  });

  it('prefixes the disc for multi-disc releases', () => {
    expect(trackPositionLabel(2, 7)).toBe('2-07');
  });

  it('renders an em dash for unestablished positions', () => {
    expect(trackPositionLabel(1, null)).toBe('—');
  });
});

describe('wantedTrackLabel', () => {
  it('combines position and title', () => {
    expect(
      wantedTrackLabel({ discNumber: 1, trackNumber: 3, title: 'Love Me Do' }),
    ).toBe('03 · Love Me Do');
  });

  it('falls back to "Unknown title" for nullable titles', () => {
    expect(wantedTrackLabel({ discNumber: 1, trackNumber: 3, title: null })).toBe('03 · Unknown title');
    expect(wantedTrackLabel({ discNumber: 1, trackNumber: null, title: null })).toBe('Unknown title');
  });
});

describe('musicManagementErrorText', () => {
  it('maps the actionable codes to specific sentences', () => {
    expect(musicManagementErrorText(new ApiError(404, { error: 'artist_not_found' }))).toBe(
      'Artist not found.',
    );
    expect(musicManagementErrorText(new ApiError(404, { error: 'album_not_found' }))).toBe(
      'Album not found.',
    );
    expect(musicManagementErrorText(new ApiError(400, { error: 'unknown_profile' }))).toBe(
      'That quality profile no longer exists.',
    );
  });

  it('falls back for generic 404s and other statuses', () => {
    expect(musicManagementErrorText(new ApiError(404, { error: 'not_found' }))).toBe('Not found.');
    expect(musicManagementErrorText(new ApiError(500, null))).toBe('Request failed (HTTP 500).');
  });

  it('handles non-API errors', () => {
    expect(musicManagementErrorText(new Error('boom'))).toBe('Something went wrong.');
  });
});