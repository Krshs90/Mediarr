import { allMusicQualities, type MusicFileQuality, type MusicQuality } from '@mediarr/shared';

/**
 * Grading rules against an artist's quality profile (issue #41) — pure
 * decision logic, no I/O. Mirrors the movies module's rules (#37, itself
 * the TV #110 rules); the modules are self-contained workspaces, so the
 * logic is duplicated deliberately. A profile's `qualities` is an
 * allow-list whose array order is the preference order, best first (#109
 * contract); the catalog rank below is the source of truth for "better",
 * so a hand-crafted list in the wrong order still grades correctly.
 *
 * Music grades on FORMAT only (no resolution concept): the catalog rank
 * is the format's position in MUSIC_QUALITY_FORMATS. bitrateKbps is
 * recorded by the grader but is not a ranking input — filenames rarely
 * carry it, and comparing bitrates across formats would be a guess.
 */

// Catalog position of each format, best first (smaller rank = better).
const QUALITY_RANK = new Map<string, number>(
  allMusicQualities().map((quality, index) => [quality.format, index]),
);

/** Catalog rank of a quality (smaller is better); null for unknown formats. */
export function qualityRank(quality: MusicFileQuality): number | null {
  return QUALITY_RANK.get(quality.format) ?? null;
}

/** True when the graded quality is on the profile's allow-list. */
export function meetsProfile(
  quality: MusicFileQuality | null,
  profileQualities: MusicQuality[],
): boolean {
  if (quality === null) {
    return false;
  }
  return profileQualities.some((allowed) => allowed.format === quality.format);
}

/**
 * True when a re-download could improve the track: upgrades are allowed
 * and a better allowed format exists — i.e. the current format ranks
 * strictly worse than the profile's best allowed format (its cutoff).
 * Membership in the allow-list is NOT required: a file below the cutoff
 * is upgradeable even when its exact format is disallowed (Lidarr/Radarr
 * semantics). Ungraded (null) qualities never upgrade — nothing is known
 * to improve on, and guesses are never made (#41).
 */
export function isUpgrade(
  quality: MusicFileQuality | null,
  profileQualities: MusicQuality[],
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