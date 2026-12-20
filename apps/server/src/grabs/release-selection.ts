import type { IndexerRelease } from '@mediarr/shared';

/**
 * The wanted sweeps' shared release logic — extracted from the
 * wanted-episode sweep (#29) so the wanted-movie sweep (#145) uses the
 * same rules; #161/#176 reuse them when their slices ship. The sweeps'
 * matching differs only in the parsers they feed these: title comparison,
 * best-release selection, and the static codes the sweeps log.
 */

/** Title comparison for release matching: case- and punctuation-insensitive. */
export function normalizeTitle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * A parsed release title matches the tracked entity's title when both
 * normalize to the same string; a release the parser couldn't title never
 * matches (the never-guess posture).
 */
export function titlesMatch(candidate: string | null, trackedTitle: string): boolean {
  return candidate !== null && normalizeTitle(candidate) === normalizeTitle(trackedTitle);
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