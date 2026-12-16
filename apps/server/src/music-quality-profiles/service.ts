import { z } from 'zod';
import type {
  MusicQualityProfileDto,
  MusicQuality,
  MusicQualityProfileRequest,
} from '@mediarr/shared';
import { MUSIC_QUALITY } from '@mediarr/shared';
import type { MusicQualityProfileRow, MusicQualityProfileStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class MusicQualityProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'MusicQualityProfileError';
  }
}

export interface MusicQualityProfileServiceDeps {
  store: MusicQualityProfileStore;
  /**
   * Best-effort re-grade trigger (issue #41), fired after mutations that
   * change which qualities apply to the library: profile edits, profile
   * removals and artist reassignments. Optional — profile management works
   * without it, and the manual trigger (POST /api/v1/music/regrade)
   * re-runs the sweep any time.
   */
  triggerRegrade?: () => Promise<unknown>;
}

export interface MusicQualityProfileService {
  list(): Promise<MusicQualityProfileDto[]>;
  create(request: MusicQualityProfileRequest): Promise<MusicQualityProfileDto>;
  update(id: string, request: MusicQualityProfileRequest): Promise<MusicQualityProfileDto>;
  remove(id: string): Promise<void>;
  /** Assigns (or with null, resets to the default) an artist's quality profile. */
  assignArtistProfile(artistId: string, profileId: string | null): Promise<{
    artistId: string;
    profileId: string | null;
  }>;
}

/**
 * @mediarr/db stores `qualities` as raw jsonb (no dependency on shared), so
 * the shape is re-validated here on read. Stored rows are always written by
 * this service, so a failure here means data corruption, not user error
 * (same stance as the movie profile service, #37).
 */
function toDto(row: MusicQualityProfileRow): MusicQualityProfileDto {
  const parsed = z.array(MUSIC_QUALITY).safeParse(row.qualities);
  if (!parsed.success) {
    throw new Error(`Music quality profile ${row.id} has invalid stored qualities`);
  }
  return {
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
    qualities: parsed.data,
    upgradeAllowed: row.upgradeAllowed,
    createdAt: row.createdAt.toISOString(),
  };
}

function assertNoDuplicateQualities(qualities: MusicQuality[]): void {
  const seen = new Set<string>();
  for (const quality of qualities) {
    if (seen.has(quality.format)) {
      throw new MusicQualityProfileError(400, 'duplicate_quality');
    }
    seen.add(quality.format);
  }
}

export function createMusicQualityProfileService(
  deps: MusicQualityProfileServiceDeps,
): MusicQualityProfileService {
  async function assertNameFree(name: string, exceptId: string | null): Promise<void> {
    const existing = await deps.store.getByName(name);
    if (existing && existing.id !== exceptId) {
      throw new MusicQualityProfileError(409, 'name_conflict');
    }
  }

  // Best-effort by design: the mutation that triggers the sweep is already
  // committed, and a failed enqueue must not fail the request — the manual
  // trigger (POST /api/v1/music/regrade) is the recovery path.
  function queueRegrade(): void {
    void deps.triggerRegrade?.().catch(() => undefined);
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      if (request.qualities.length === 0) {
        throw new MusicQualityProfileError(400, 'empty_qualities');
      }
      assertNoDuplicateQualities(request.qualities);
      await assertNameFree(request.name, null);
      const row = await deps.store.insert({
        name: request.name,
        qualities: request.qualities,
        upgradeAllowed: request.upgradeAllowed,
      });
      return toDto(row);
    },

    async update(id, request) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new MusicQualityProfileError(404, 'not_found');
      }
      if (request.qualities.length === 0) {
        throw new MusicQualityProfileError(400, 'empty_qualities');
      }
      assertNoDuplicateQualities(request.qualities);
      // Keeping this profile's own name is not a conflict with itself.
      await assertNameFree(request.name, id);
      const row = await deps.store.update(id, {
        name: request.name,
        qualities: request.qualities,
        upgradeAllowed: request.upgradeAllowed,
      });
      if (!row) {
        throw new MusicQualityProfileError(404, 'not_found');
      }
      queueRegrade();
      return toDto(row);
    },

    async remove(id) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new MusicQualityProfileError(404, 'not_found');
      }
      // The seeded default is the fallback for every artist whose
      // assignment is null or deleted; removing it would orphan the
      // fallback.
      if (existing.isDefault) {
        throw new MusicQualityProfileError(409, 'default_protected');
      }
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new MusicQualityProfileError(404, 'not_found');
      }
      // Artists that used this profile fall back to the default; their
      // effective profile changed, so sweep.
      queueRegrade();
    },

    async assignArtistProfile(artistId, profileId) {
      if (!(await deps.store.artistExists(artistId))) {
        throw new MusicQualityProfileError(404, 'artist_not_found');
      }
      if (profileId !== null) {
        const profile = await deps.store.getById(profileId);
        if (!profile) {
          throw new MusicQualityProfileError(400, 'unknown_profile');
        }
      }
      const updated = await deps.store.setArtistQualityProfileId(artistId, profileId);
      if (!updated) {
        throw new MusicQualityProfileError(404, 'artist_not_found');
      }
      // The artist's effective profile changed; sweep the library.
      queueRegrade();
      return { artistId, profileId };
    },
  };
}