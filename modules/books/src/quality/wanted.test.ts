import { describe, expect, it } from 'vitest';
import type { BookFileQuality } from '@mediarr/shared';
import type {
  BookEditionCandidateRow,
  BookQualityProfileRow,
} from '../library/store.js';
import { selectBookUpgradeCandidates } from './wanted.js';

function edition(overrides: Partial<BookEditionCandidateRow> = {}): BookEditionCandidateRow {
  return {
    id: 'edition-1',
    bookId: 'book-1',
    editionKey: null,
    isbn10: null,
    isbn13: null,
    format: 'mobi',
    mediaItemId: 'mi-1',
    filePath: '/data/media/books/Andy Weir/Andy Weir - The Martian.mobi',
    quality: { format: 'mobi', gradedFrom: 'filename' },
    authorQualityProfileId: null,
    authorName: 'Andy Weir',
    bookTitle: 'The Martian',
    ...overrides,
  };
}

function profile(overrides: Partial<BookQualityProfileRow> = {}): BookQualityProfileRow {
  return {
    id: 'qp-1',
    name: 'Any',
    isDefault: true,
    qualities: [{ format: 'epub' }],
    upgradeAllowed: true,
    createdAt: new Date('2026-12-15T00:00:00Z'),
    ...overrides,
  };
}

function quality(format: BookFileQuality['format']): BookFileQuality {
  return { format, gradedFrom: 'filename' };
}

describe('selectBookUpgradeCandidates', () => {
  it('selects editions below their author\'s effective profile cutoff', () => {
    const selected = selectBookUpgradeCandidates([edition()], [profile()]);
    expect(selected.map((row) => row.id)).toEqual(['edition-1']);
  });

  it('excludes editions at or above the cutoff', () => {
    const atCutoff = edition({ quality: quality('epub') });
    const aboveCutoff = edition({ id: 'edition-2', quality: quality('epub') });
    expect(selectBookUpgradeCandidates([atCutoff, aboveCutoff], [profile()])).toEqual([]);
  });

  it('excludes ungraded and corruptly graded editions — never guessed', () => {
    const ungraded = edition({ quality: null });
    const corrupt = edition({ id: 'edition-2', quality: { bogus: true } });
    expect(selectBookUpgradeCandidates([ungraded, corrupt], [profile()])).toEqual([]);
  });

  it('excludes editions when upgrades are disallowed', () => {
    const locked = profile({ upgradeAllowed: false });
    expect(selectBookUpgradeCandidates([edition()], [locked])).toEqual([]);
  });

  it('uses the assigned author profile over the default', () => {
    const assigned = profile({
      id: 'qp-2',
      name: 'Kindle',
      isDefault: false,
      qualities: [{ format: 'azw3' }],
    });
    // azw3 sits AT the assigned cutoff but BELOW the default's epub-only
    // one: the assignment wins, so it is not a candidate.
    const atAssignedCutoff = edition({
      authorQualityProfileId: 'qp-2',
      quality: quality('azw3'),
    });
    const belowDefaultCutoff = edition({ id: 'edition-2', quality: quality('azw3') });
    expect(
      selectBookUpgradeCandidates([atAssignedCutoff, belowDefaultCutoff], [profile(), assigned]),
    ).toEqual([belowDefaultCutoff]);
  });

  it('falls back to the default for null and dangling assignments', () => {
    const onlyNonDefault = profile({ id: 'qp-2', name: 'Reflowable', isDefault: false });
    const nullAssignment = edition();
    const dangling = edition({ id: 'edition-2', authorQualityProfileId: 'qp-deleted' });
    // No default profile exists: neither edition has a usable profile.
    expect(selectBookUpgradeCandidates([nullAssignment, dangling], [onlyNonDefault])).toEqual([]);

    // With the seeded default present, both fall back to it and grade
    // against its cutoff.
    const fallbackRows = selectBookUpgradeCandidates([nullAssignment, dangling], [profile()]);
    expect(fallbackRows.map((row) => row.id)).toEqual(['edition-1', 'edition-2']);
  });

  it('selects nothing when there are no editions or no profiles', () => {
    expect(selectBookUpgradeCandidates([], [profile()])).toEqual([]);
    expect(selectBookUpgradeCandidates([edition()], [])).toEqual([]);
  });

  it('is order-independent in the profile list (cutoff comes from ranks)', () => {
    // epub is the best allowed quality even listed last: the mobi edition
    // is still below the cutoff and still selected.
    const worstFirst = profile({
      qualities: [{ format: 'mobi' }, { format: 'epub' }],
    });
    const selected = selectBookUpgradeCandidates(
      [edition({ quality: quality('mobi') })],
      [worstFirst],
    );
    expect(selected.map((row) => row.id)).toEqual(['edition-1']);
  });
});
