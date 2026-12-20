import { describe, expect, it } from 'vitest';
import { MODULE_HIDDEN_KEY, parseStoredHidden } from './visibility.js';

describe('module visibility settings (#166)', () => {
  it('stores under the dot-namespaced settings key', () => {
    expect(MODULE_HIDDEN_KEY).toBe('modules.hidden');
  });

  it('parses stored hidden lists', () => {
    expect(parseStoredHidden([])).toEqual([]);
    expect(parseStoredHidden(['tv', 'books'])).toEqual(['tv', 'books']);
  });

  it('rejects corrupted values', () => {
    const message = 'Stored module visibility setting is not a string array';
    expect(() => parseStoredHidden(null)).toThrow(message);
    expect(() => parseStoredHidden(undefined)).toThrow(message);
    // A bare string is not a list — the corruption is caught, not spread.
    expect(() => parseStoredHidden('books')).toThrow(message);
    // A map of flags is the shape a per-user scheme would have used.
    expect(() => parseStoredHidden({ books: true })).toThrow(message);
    // One non-string element invalidates the whole list.
    expect(() => parseStoredHidden(['tv', 3])).toThrow(message);
  });
});