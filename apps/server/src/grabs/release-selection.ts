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

/**
 * Title comparison for release matching: accent-, case-, and
 * punctuation-insensitive while preserving Unicode letters/digits so
 * non-Latin titles never collapse to empty strings.
 */
export function normalizeTitle(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * A parsed release title matches the tracked entity's title when both
 * normalize to the same non-empty string; a release the parser couldn't
 * title (or one that reduces to empty) never matches.
 */
export function titlesMatch(candidate: string | null, trackedTitle: string): boolean {
  if (candidate === null) return false;
  const left = normalizeTitle(candidate);
  const right = normalizeTitle(trackedTitle);
  return left !== '' && left === right;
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
  const haystack = ` ${normalizeTitle(releaseTitle)} `;
  return names.every((name) => {
    const needle = normalizeTitle(name);
    return needle !== '' && haystack.includes(` ${needle} `);
  });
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