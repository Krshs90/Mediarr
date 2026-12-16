import { isUpgrade } from './grade.js';
import {
  parseBookFileQualityOrNull,
  type BookEditionCandidateRow,
  type BookQualityProfileRow,
} from '../library/store.js';

/**
 * Wanted-list upgrade-candidate selection (issue #45) — pure decision
 * logic, no I/O. An edition is a candidate when its graded file quality
 * ranks below the cutoff of its author's EFFECTIVE profile (assigned
 * profile, else the seeded default) and upgrades are allowed. The
 * comparison runs against the stored filename grade — a cutoff check, not
 * a re-verified file — and ungraded editions are never candidates:
 * nothing is guessed.
 */
export function selectBookUpgradeCandidates(
  editions: BookEditionCandidateRow[],
  profiles: BookQualityProfileRow[],
): BookEditionCandidateRow[] {
  const byId = new Map<string, BookQualityProfileRow>();
  let fallback: BookQualityProfileRow | null = null;
  for (const profile of profiles) {
    byId.set(profile.id, profile);
    if (profile.isDefault) {
      fallback = profile;
    }
  }

  return editions.filter((edition) => {
    // Assigned profile, else the seeded default. A dangling assignment
    // (manual DB edits only — the FK normally nulls it on delete) falls
    // back to the default too, mirroring the profile-deletion semantics.
    const assigned =
      edition.authorQualityProfileId === null
        ? undefined
        : byId.get(edition.authorQualityProfileId);
    const profile = assigned ?? fallback;
    if (profile === undefined || profile === null) {
      // No usable profile at all: no cutoff to compare against.
      return false;
    }
    return isUpgrade(
      parseBookFileQualityOrNull(edition.quality),
      profile.qualities,
      profile.upgradeAllowed,
    );
  });
}
