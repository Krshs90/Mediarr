import { isUpgrade } from './grade.js';
import {
  parseMusicFileQualityOrNull,
  type MusicQualityProfileRow,
  type MusicTrackCandidateRow,
} from '../library/store.js';

/**
 * Wanted-list upgrade-candidate selection (issue #41) — pure decision
 * logic, no I/O. A track is a candidate when its graded file quality
 * ranks below the cutoff of its artist's EFFECTIVE profile (assigned
 * profile, else the seeded default) and upgrades are allowed. The
 * comparison runs against the stored filename grade — a cutoff check, not
 * a re-verified file — and ungraded tracks are never candidates: nothing
 * is guessed.
 */
export function selectMusicUpgradeCandidates(
  tracks: MusicTrackCandidateRow[],
  profiles: MusicQualityProfileRow[],
): MusicTrackCandidateRow[] {
  const byId = new Map<string, MusicQualityProfileRow>();
  let fallback: MusicQualityProfileRow | null = null;
  for (const profile of profiles) {
    byId.set(profile.id, profile);
    if (profile.isDefault) {
      fallback = profile;
    }
  }

  return tracks.filter((track) => {
    // Assigned profile, else the seeded default. A dangling assignment
    // (manual DB edits only — the FK normally nulls it on delete) falls
    // back to the default too, mirroring the profile-deletion semantics.
    const assigned =
      track.artistQualityProfileId === null
        ? undefined
        : byId.get(track.artistQualityProfileId);
    const profile = assigned ?? fallback;
    if (profile === undefined || profile === null) {
      // No usable profile at all: no cutoff to compare against.
      return false;
    }
    return isUpgrade(
      parseMusicFileQualityOrNull(track.quality),
      profile.qualities,
      profile.upgradeAllowed,
    );
  });
}