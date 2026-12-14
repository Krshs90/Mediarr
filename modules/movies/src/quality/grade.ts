import { allQualities, type MovieFileQuality, type TvQuality } from '@mediarr/shared';

/**
 * Grading rules against a movie's quality profile (issue #37) — pure
 * decision logic, no I/O. Mirrors the TV module's rules (#110); the
 * modules are self-contained workspaces, so the logic is duplicated
 * deliberately. A profile's `qualities` is an allow-list whose array
 * order is the preference order, best first (#109 contract — the catalog
 * type is named TvQuality in shared, but it's the module-neutral quality
 * vocabulary); the catalog rank below is the source of truth for
 * "better", so a hand-crafted list in the wrong order still grades
 * correctly.
 */

function qualityKey(quality: Pick<TvQuality, 'resolution' | 'source'>): string {
  return `${quality.resolution}/${quality.source}`;
}

// Catalog position of each quality, best first (#109: array order is the
// preference order). Smaller rank = better quality.
const QUALITY_RANK = new Map<string, number>(
  allQualities().map((quality, index) => [qualityKey(quality), index]),
);

/** Catalog rank of a quality (smaller is better); null for unknown pairs. */
export function qualityRank(quality: TvQuality): number | null {
  return QUALITY_RANK.get(qualityKey(quality)) ?? null;
}

/** True when the graded quality is on the profile's allow-list. */
export function meetsProfile(
  quality: MovieFileQuality | null,
  profileQualities: TvQuality[],
): boolean {
  if (quality === null) {
    return false;
  }
  const key = qualityKey(quality);
  return profileQualities.some((allowed) => qualityKey(allowed) === key);
}

/**
 * True when a re-download could improve the movie: upgrades are allowed
 * and a better allowed quality exists — i.e. the current quality ranks
 * strictly worse than the profile's best allowed quality (its cutoff).
 * Membership in the allow-list is NOT required: a file below the cutoff
 * is upgradeable even when its exact quality is disallowed (Radarr/Sonarr
 * semantics). Ungraded (null) qualities never upgrade — nothing is known
 * to improve on, and guesses are never made (#37).
 */
export function isUpgrade(
  quality: MovieFileQuality | null,
  profileQualities: TvQuality[],
  upgradeAllowed: boolean,
): boolean {
  if (!upgradeAllowed || quality === null || profileQualities.length === 0) {
    return false;
  }
  const current = qualityRank(quality);
  let cutoff: number | null = null;
  for (const allowed of profileQualities) {
    const rank = qualityRank(allowed);
    if (rank !== null && (cutoff === null || rank < cutoff)) {
      cutoff = rank;
    }
  }
  return current !== null && cutoff !== null && current > cutoff;
}