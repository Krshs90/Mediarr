import { z } from 'zod';
import type {
  MovieQualityProfileDto,
  QualityProfileRequest,
  TvQuality,
} from '@mediarr/shared';
import { QUALITY } from '@mediarr/shared';
import type { MovieQualityProfileRow, MovieQualityProfileStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class MovieQualityProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'MovieQualityProfileError';
  }
}

export interface MovieQualityProfileServiceDeps {
  store: MovieQualityProfileStore;
  /**
   * Best-effort re-grade trigger (issue #37), fired after mutations that
   * change which qualities apply to the library: profile edits, profile
   * removals and movie reassignments. Optional — profile management works
   * without it, and the manual trigger (POST /api/v1/movies/regrade)
   * re-runs the sweep any time.
   */
  triggerRegrade?: () => Promise<unknown>;
}

export interface MovieQualityProfileService {
  list(): Promise<MovieQualityProfileDto[]>;
  create(request: QualityProfileRequest): Promise<MovieQualityProfileDto>;
  update(id: string, request: QualityProfileRequest): Promise<MovieQualityProfileDto>;
  remove(id: string): Promise<void>;
  /** Assigns (or with null, resets to the default) a movie's quality profile. */
  assignMovieProfile(movieId: string, profileId: string | null): Promise<{
    movieId: string;
    profileId: string | null;
  }>;
}

/**
 * @mediarr/db stores `qualities` as raw jsonb (no dependency on shared), so
 * the shape is re-validated here on read. Stored rows are always written by
 * this service, so a failure here means data corruption, not user error
 * (same stance as the TV profile service, #109).
 */
function toDto(row: MovieQualityProfileRow): MovieQualityProfileDto {
  const parsed = z.array(QUALITY).safeParse(row.qualities);
  if (!parsed.success) {
    throw new Error(`Movie quality profile ${row.id} has invalid stored qualities`);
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

function assertNoDuplicateQualities(qualities: TvQuality[]): void {
  const seen = new Set<string>();
  for (const quality of qualities) {
    const key = `${quality.resolution}/${quality.source}`;
    if (seen.has(key)) {
      throw new MovieQualityProfileError(400, 'duplicate_quality');
    }
    seen.add(key);
  }
}

export function createMovieQualityProfileService(
  deps: MovieQualityProfileServiceDeps,
): MovieQualityProfileService {
  async function assertNameFree(name: string, exceptId: string | null): Promise<void> {
    const existing = await deps.store.getByName(name);
    if (existing && existing.id !== exceptId) {
      throw new MovieQualityProfileError(409, 'name_conflict');
    }
  }

  // Best-effort by design: the mutation that triggers the sweep is already
  // committed, and a failed enqueue must not fail the request — the manual
  // trigger (POST /api/v1/movies/regrade) is the recovery path.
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
        throw new MovieQualityProfileError(400, 'empty_qualities');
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
        throw new MovieQualityProfileError(404, 'not_found');
      }
      if (request.qualities.length === 0) {
        throw new MovieQualityProfileError(400, 'empty_qualities');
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
        throw new MovieQualityProfileError(404, 'not_found');
      }
      queueRegrade();
      return toDto(row);
    },

    async remove(id) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new MovieQualityProfileError(404, 'not_found');
      }
      // The seeded default is the fallback for every movie whose assignment
      // is null or deleted; removing it would orphan the fallback.
      if (existing.isDefault) {
        throw new MovieQualityProfileError(409, 'default_protected');
      }
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new MovieQualityProfileError(404, 'not_found');
      }
      // Movies that used this profile fall back to the default; their
      // effective profile changed, so sweep.
      queueRegrade();
    },

    async assignMovieProfile(movieId, profileId) {
      if (!(await deps.store.movieExists(movieId))) {
        throw new MovieQualityProfileError(404, 'movie_not_found');
      }
      if (profileId !== null) {
        const profile = await deps.store.getById(profileId);
        if (!profile) {
          throw new MovieQualityProfileError(400, 'unknown_profile');
        }
      }
      const updated = await deps.store.setMovieQualityProfileId(movieId, profileId);
      if (!updated) {
        throw new MovieQualityProfileError(404, 'movie_not_found');
      }
      // The movie's effective profile changed; sweep the library.
      queueRegrade();
      return { movieId, profileId };
    },
  };
}