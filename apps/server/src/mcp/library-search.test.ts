/**
 * Unit tests for the LIKE-pattern escaping in the MCP library search
 * (issue #217). Per repo convention the drizzle query layer itself is not
 * unit-tested (stores' query methods are covered by their module tests);
 * the escaping is the only decision logic here, so it gets the tests.
 */
import { describe, expect, it } from 'vitest';
import { escapeLikePattern } from './library-search.js';

describe('escapeLikePattern', () => {
  it('leaves plain text untouched', () => {
    expect(escapeLikePattern('severance')).toBe('severance');
    expect(escapeLikePattern('A Wizard of Earthsea')).toBe('A Wizard of Earthsea');
  });

  it('escapes the LIKE metacharacters', () => {
    expect(escapeLikePattern('50%')).toBe('50\\%');
    expect(escapeLikePattern('100_')).toBe('100\\_');
    expect(escapeLikePattern('back\\slash')).toBe('back\\\\slash');
  });

  it('escapes every metacharacter in a mixed query', () => {
    expect(escapeLikePattern('50%_off\\sale')).toBe('50\\%\\_off\\\\sale');
  });
});