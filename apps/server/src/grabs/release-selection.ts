import type { IndexerRelease } from '@mediarr/shared';
import { EXPIRY_REASONS } from '../download-import/failures.js';
import type { GrabVerdict } from './store.js';

/**
 * The wanted sweeps' shared release logic — extracted from the
 * wanted-episode sweep (#29) so the wanted-movie sweep (#145) uses the
 * same rules; #161 (music) and #176 (books) reuse them too. The sweeps'
 * matching differs only in the matchers they feed these: title
 * comparison, best-release selection, and the static codes the sweeps
 * log. Music's two-entity releases (#161) match with
 * releaseCarriesNames instead of exact title comparison.
 */

/** Everything a title may use as an apostrophe, once NFKD has folded it. */
const APOSTROPHES = /['’‘`ʼ]/g;

/**
 * Marks to drop: accents on Latin, Greek and Cyrillic letters, which
 * releases often leave out, and marks on no letter at all (the emoji
 * selector in "I ❤️ …"). Elsewhere a mark makes a different letter — パ is
 * not ハ, दि is not द — so those stay.
 */
const OPTIONAL_MARKS =
  /(^|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]|[^\p{L}\p{M}])\p{M}+/gu;

/**
 * Title comparison for release matching: accent-, case-, and
 * punctuation-insensitive while preserving Unicode letters/digits so
 * non-Latin titles never collapse to empty strings. Releases disagree on
 * what an apostrophe and an "&" become, so the caller picks; titleForms
 * lists the combinations.
 */
export function normalizeTitle(value: string, apostrophe = '', ampersand = ' and '): string {
  return value
    .replace(/[™℠®©]/g, ' ') // NFKD would spell ™ out as "tm"
    .replace(/´/g, "'") // NFKD would split it into a space and an accent
    .normalize('NFKD')
    .replace(OPTIONAL_MARKS, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(APOSTROPHES, apostrophe)
    .replace(/&/g, ampersand)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The ways a title may be written in a release name: an apostrophe dropped
 * or turned into a separator ("Greys", "Grey.s"), an "&" spelled out or
 * dropped ("Law.and.Order", "Law.Order"). Forms that reduce to nothing are
 * left out, so they never match.
 */
function titleForms(value: string): Set<string> {
  const forms = new Set<string>();
  for (const apostrophe of ['', ' ']) {
    for (const ampersand of [' and ', ' ']) {
      forms.add(normalizeTitle(value, apostrophe, ampersand));
    }
  }
  forms.delete('');
  return forms;
}

/**
 * A release's forms, plus each one's Latin part when it names the title in
 * two scripts ("鬼灭之刃.Demon.Slayer"). The part needs a Latin letter: a
 * number left over from a non-Latin title ("鬼滅の刃 24") names nothing.
 */
function releaseForms(value: string): Set<string> {
  const forms = titleForms(value);
  for (const form of [...forms]) {
    const latin = form.replace(/[^\p{Script=Latin}\p{N}]+/gu, ' ').trim();
    if (/\p{Script=Latin}/u.test(latin)) {
      forms.add(latin);
    }
  }
  return forms;
}

/**
 * A parsed release title matches the tracked entity's title when one of
 * its forms equals one of the title's; a release the parser couldn't
 * title (or one that reduces to empty) never matches.
 */
export function titlesMatch(candidate: string | null, trackedTitle: string): boolean {
  if (candidate === null) return false;
  const tracked = titleForms(trackedTitle);
  return [...releaseForms(candidate)].some((form) => tracked.has(form));
}

/**
 * Entity-name check for release matching (#161): the normalized release
 * title must carry every given name as a whole-token sequence. Music
 * releases name two entities in one title ("Artist - Album (Year)
 * [Format]"), and scene separators make artist/album boundary parsing a
 * guessing game — so the music sweep checks that a release names BOTH
 * its artist and its album instead of parsing boundaries out of it. The
 * padded-token comparison keeps "ok computer" from matching
 * "ok computerize"; the never-guess posture holds: a release naming only
 * one entity (or neither) never matches.
 */
export function releaseCarriesNames(releaseTitle: string, names: string[]): boolean {
  const haystacks = [...releaseForms(releaseTitle)].map((form) => ` ${form} `);
  return names.every((name) =>
    [...titleForms(name)].some((needle) =>
      haystacks.some((haystack) => haystack.includes(` ${needle} `)),
    ),
  );
}

/**
 * Guid dedupe (#29): a sent or imported grab is never re-grabbed. A failed
 * one blocks its guid inside the cooldown — transient failures deserve a
 * retry — unless it expired (#281): that release is out for auto-search,
 * and only a manual grab brings it back.
 */
export function isGuidBlocked(
  verdict: GrabVerdict | undefined,
  now: Date,
  failedCooldownMs: number,
): boolean {
  if (verdict === undefined) {
    return false;
  }
  return (
    verdict.status !== 'failed' ||
    (verdict.reason !== null && EXPIRY_REASONS.includes(verdict.reason)) ||
    now.getTime() - verdict.createdAt.getTime() < failedCooldownMs
  );
}

/**
 * Best-release selection (#29): most seeders wins, ties go to the larger
 * file, then a deterministic title order. Sonarr's selection is richer
 * (preferred words, custom formats); this is the v1 rule — deterministic
 * for tests and never arbitrary.
 */
export function pickBetterRelease(
  current: IndexerRelease | null,
  candidate: IndexerRelease,
): IndexerRelease {
  if (current === null) {
    return candidate;
  }
  const candidateSeeds = candidate.seeders ?? -1;
  const currentSeeds = current.seeders ?? -1;
  if (candidateSeeds !== currentSeeds) {
    return candidateSeeds > currentSeeds ? candidate : current;
  }
  const candidateSize = candidate.size ?? -1;
  const currentSize = current.size ?? -1;
  if (candidateSize !== currentSize) {
    return candidateSize > currentSize ? candidate : current;
  }
  return candidate.title < current.title ? candidate : current;
}

/**
 * Static reason code for a per-entity sweep failure: the search and grab
 * services carry static codes; anything else is an internal fault.
 */
export function searchErrorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : 'internal_error';
}