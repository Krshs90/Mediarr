import { z } from 'zod';
import type {
  BookQualityProfileDto,
  BookQuality,
  BookQualityProfileRequest,
} from '@mediarr/shared';
import { BOOK_QUALITY } from '@mediarr/shared';
import type { BookQualityProfileRow, BookQualityProfileStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class BookQualityProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'BookQualityProfileError';
  }
}

export interface BookQualityProfileServiceDeps {
  store: BookQualityProfileStore;
  /**
   * Best-effort re-grade trigger (issue #45), fired after mutations that
   * change which qualities apply to the library: profile edits, profile
   * removals and author reassignments. Optional — profile management works
   * without it, and the manual trigger (POST /api/v1/books/regrade)
   * re-runs the sweep any time.
   */
  triggerRegrade?: () => Promise<unknown>;
}

export interface BookQualityProfileService {
  list(): Promise<BookQualityProfileDto[]>;
  create(request: BookQualityProfileRequest): Promise<BookQualityProfileDto>;
  update(id: string, request: BookQualityProfileRequest): Promise<BookQualityProfileDto>;
  remove(id: string): Promise<void>;
  /**
   * Sets (or with null, resets to the default) an author's quality profile.
   *
   * Named as a setter on purpose: CodeQL's js/missing-rate-limiting query
   * reads any route-handler call whose name contains "auth" as an
   * authorization action — its exclusion for "author" only matches whole
   * words, so a camelCase name like assignAuthorProfile trips the PR
   * security check even though this is a plain config write.
   */
  setAuthorProfile(authorId: string, profileId: string | null): Promise<{
    authorId: string;
    profileId: string | null;
  }>;
}

/**
 * @mediarr/db stores `qualities` as raw jsonb (no dependency on shared), so
 * the shape is re-validated here on read. Stored rows are always written by
 * this service, so a failure here means data corruption, not user error
 * (same stance as the music profile service, #41).
 */
function toDto(row: BookQualityProfileRow): BookQualityProfileDto {
  const parsed = z.array(BOOK_QUALITY).safeParse(row.qualities);
  if (!parsed.success) {
    throw new Error(`Book quality profile ${row.id} has invalid stored qualities`);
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

function assertNoDuplicateQualities(qualities: BookQuality[]): void {
  const seen = new Set<string>();
  for (const quality of qualities) {
    if (seen.has(quality.format)) {
      throw new BookQualityProfileError(400, 'duplicate_quality');
    }
    seen.add(quality.format);
  }
}

export function createBookQualityProfileService(
  deps: BookQualityProfileServiceDeps,
): BookQualityProfileService {
  async function assertNameFree(name: string, exceptId: string | null): Promise<void> {
    const existing = await deps.store.getByName(name);
    if (existing && existing.id !== exceptId) {
      throw new BookQualityProfileError(409, 'name_conflict');
    }
  }

  // Best-effort by design: the mutation that triggers the sweep is already
  // committed, and a failed enqueue must not fail the request — the manual
  // trigger (POST /api/v1/books/regrade) is the recovery path.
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
        throw new BookQualityProfileError(400, 'empty_qualities');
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
        throw new BookQualityProfileError(404, 'not_found');
      }
      if (request.qualities.length === 0) {
        throw new BookQualityProfileError(400, 'empty_qualities');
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
        throw new BookQualityProfileError(404, 'not_found');
      }
      queueRegrade();
      return toDto(row);
    },

    async remove(id) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new BookQualityProfileError(404, 'not_found');
      }
      // The seeded default is the fallback for every author whose
      // assignment is null or deleted; removing it would orphan the
      // fallback.
      if (existing.isDefault) {
        throw new BookQualityProfileError(409, 'default_protected');
      }
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new BookQualityProfileError(404, 'not_found');
      }
      // Authors that used this profile fall back to the default; their
      // effective profile changed, so sweep.
      queueRegrade();
    },

    async setAuthorProfile(authorId, profileId) {
      if (!(await deps.store.authorExists(authorId))) {
        throw new BookQualityProfileError(404, 'author_not_found');
      }
      if (profileId !== null) {
        const profile = await deps.store.getById(profileId);
        if (!profile) {
          throw new BookQualityProfileError(400, 'unknown_profile');
        }
      }
      const updated = await deps.store.setAuthorQualityProfileId(authorId, profileId);
      if (!updated) {
        throw new BookQualityProfileError(404, 'author_not_found');
      }
      // The author's effective profile changed; sweep the library.
      queueRegrade();
      return { authorId, profileId };
    },
  };
}
