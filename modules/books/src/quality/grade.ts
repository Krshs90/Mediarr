import { allBookQualities, type BookFileQuality, type BookQuality } from '@mediarr/shared';

/**
 * Grading rules against an author's quality profile (issue #45) — pure
 * decision logic, no I/O. Mirrors the music module's rules (#41, itself
 * the movies #37 and TV #110 rules); the modules are self-contained
 * workspaces, so the logic is duplicated deliberately. A profile's
 * `qualities` is an allow-list whose array order is the preference order,
 * best first (#109 contract); the catalog rank below is the source of
 * truth for "better", so a hand-crafted list in the wrong order still
 * grades correctly.
 *
 * Books grade on FORMAT only — no resolution concept and no bitrate
 * counterpart: the catalog rank is the format's position in
 * BOOK_QUALITY_FORMATS, the user-approved portability-first ranking
 * EPUB > PDF > AZW3 > MOBI.
 */

// Catalog position of each format, best first (smaller rank = better).
const QUALITY_RANK = new Map<string, number>(
  allBookQualities().map((quality, index) => [quality.format, index]),
);

/** Catalog rank of a quality (smaller is better); null for unknown formats. */
export function qualityRank(quality: BookFileQuality): number | null {
  return QUALITY_RANK.get(quality.format) ?? null;
}

/** True when the graded quality is on the profile's allow-list. */
export function meetsProfile(
  quality: BookFileQuality | null,
  profileQualities: BookQuality[],
): boolean {
  if (quality === null) {
    return false;
  }
  return profileQualities.some((allowed) => allowed.format === quality.format);
}

/**
 * True when a re-download could improve the edition: upgrades are allowed
 * and a better allowed format exists — i.e. the current format ranks
 * strictly worse than the profile's best allowed format (its cutoff).
 * Membership in the allow-list is NOT required: a file below the cutoff
 * is upgradeable even when its exact format is disallowed (Readarr/Radarr
 * semantics). Ungraded (null) qualities never upgrade — nothing is known
 * to improve on, and guesses are never made (#45).
 */
export function isUpgrade(
  quality: BookFileQuality | null,
  profileQualities: BookQuality[],
  upgradeAllowed: boolean,
): boolean {
  if (!upgradeAllowed || quality === null || profileQualities.length === 0) {
    return false;
  }
  const current = qualityRank(quality);
  let cutoff: number | null = null;
  for (const allowed of profileQualities) {
    const rank = QUALITY_RANK.get(allowed.format);
    if (rank !== undefined && (cutoff === null || rank < cutoff)) {
      cutoff = rank;
    }
  }
  return current !== null && cutoff !== null && current > cutoff;
}
