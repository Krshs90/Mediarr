import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DOWNLOAD_IMPORT_MODE,
  parseStoredFileMode,
  parseStoredMode,
} from './settings.js';

describe('download import settings (#32)', () => {
  it('defaults to hardlink — seeding continues', () => {
    expect(DEFAULT_DOWNLOAD_IMPORT_MODE).toBe('hardlink');
  });

  it('parses stored modes', () => {
    expect(parseStoredMode('hardlink')).toBe('hardlink');
    expect(parseStoredMode('move')).toBe('move');
  });

  it('defaults to hardlink when no mode is stored', () => {
    expect(parseStoredMode(null)).toBe(DEFAULT_DOWNLOAD_IMPORT_MODE);
  });

  it('rejects corrupted mode values', () => {
    expect(() => parseStoredMode('copy')).toThrow('Stored download import mode is invalid');
    expect(() => parseStoredMode('')).toThrow('Stored download import mode is invalid');
  });

  it('names the corrupt setting in a code that job-failure logging records', () => {
    expect(() => parseStoredMode('copy')).toThrow(
      expect.objectContaining({ code: 'invalid_setting.download.import-mode' }),
    );
    expect(() => parseStoredFileMode('999')).toThrow(
      expect.objectContaining({ code: 'invalid_setting.download.import-file-mode' }),
    );
  });

  it('parses stored file modes: null passes through, octal validates', () => {
    expect(parseStoredFileMode(null)).toBeNull();
    expect(parseStoredFileMode('644')).toBe('644');
    expect(parseStoredFileMode('0644')).toBe('0644');
    expect(parseStoredFileMode('0755')).toBe('0755');
  });

  it('rejects corrupted file-mode values', () => {
    expect(() => parseStoredFileMode('999')).toThrow(
      'Stored download import file mode is invalid',
    );
    expect(() => parseStoredFileMode('abc')).toThrow(
      'Stored download import file mode is invalid',
    );
    // Too short / too long for the 3–4 octal-digit shape.
    expect(() => parseStoredFileMode('64')).toThrow(
      'Stored download import file mode is invalid',
    );
    expect(() => parseStoredFileMode('64444')).toThrow(
      'Stored download import file mode is invalid',
    );
  });
});