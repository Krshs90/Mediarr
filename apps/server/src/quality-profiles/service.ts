import { z } from 'zod';
import type { QualityProfileModuleDefinition, QualityProfileEntityIdKey } from './modules.js';
import type { QualityProfileRow, QualityProfileStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class QualityProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'QualityProfileError';
  }
}

export interface QualityProfileRequest<Q> {
  name: string;
  /** Non-empty allow-list; duplicates per the module's key are rejected. */
  qualities: Q[];
  upgradeAllowed: boolean;
}

/** Wire shape shared by all four modules' DTOs (#109/#37/#41/#45). */
export interface QualityProfileDto<Q> {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: Q[];
  upgradeAllowed: boolean;
  createdAt: string;
}

export interface QualityProfileServiceDeps<Q, K extends QualityProfileEntityIdKey> {
  store: QualityProfileStore;
  definition: QualityProfileModuleDefinition<Q, K>;
  /**
   * Best-effort re-grade trigger, fired after mutations that change which
   * qualities apply to the library: profile edits, profile removals and
   * entity reassignments. Optional — profile management works without it,
   * and the module's manual regrade trigger re-runs the sweep any time.
   */
  triggerRegrade?: () => Promise<unknown>;
}

export interface QualityProfileService<Q, K extends QualityProfileEntityIdKey> {
  list(): Promise<QualityProfileDto<Q>[]>;
  create(request: QualityProfileRequest<Q>): Promise<QualityProfileDto<Q>>;
  update(id: string, request: QualityProfileRequest<Q>): Promise<QualityProfileDto<Q>>;
  remove(id: string): Promise<void>;
  /** Assigns (or with null, resets to the default) an entity's quality profile. */
  assignEntityProfile(entityId: string, profileId: string | null): Promise<
    Record<K, string> & { profileId: string | null }
  >;
}

/**
 * @mediarr/db stores `qualities` as raw jsonb (no dependency on shared), so
 * the shape is re-validated here on read against the module's criteria
 * schema. Stored rows are always written by this service, so a failure here
 * means data corruption, not user error.
 */
function toDto<Q>(row: QualityProfileRow, definition: QualityProfileModuleDefinition<Q>): QualityProfileDto<Q> {
  const parsed = z.array(definition.qualitySchema).safeParse(row.qualities);
  if (!parsed.success) {
    throw new Error(`Quality profile ${row.id} has invalid stored qualities`);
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

function assertNoDuplicateQualities<Q>(
  qualities: Q[],
  definition: QualityProfileModuleDefinition<Q>,
): void {
  const seen = new Set<string>();
  for (const quality of qualities) {
    const key = definition.qualityKey(quality);
    if (seen.has(key)) {
      throw new QualityProfileError(400, 'duplicate_quality');
    }
    seen.add(key);
  }
}

export function createQualityProfileService<Q, K extends QualityProfileEntityIdKey>(
  deps: QualityProfileServiceDeps<Q, K>,
): QualityProfileService<Q, K> {
  const { store, definition } = deps;

  async function assertNameFree(name: string, exceptId: string | null): Promise<void> {
    const existing = await store.getByName(name);
    if (existing && existing.id !== exceptId) {
      throw new QualityProfileError(409, 'name_conflict');
    }
  }

  // Best-effort by design: the mutation that triggers the sweep is already
  // committed, and a failed enqueue must not fail the request — the module's
  // manual regrade trigger is the recovery path.
  function queueRegrade(): void {
    void deps.triggerRegrade?.().catch(() => undefined);
  }

  return {
    async list() {
      const rows = await store.list();
      return rows.map((row) => toDto(row, definition));
    },

    async create(request) {
      if (request.qualities.length === 0) {
        throw new QualityProfileError(400, 'empty_qualities');
      }
      assertNoDuplicateQualities(request.qualities, definition);
      await assertNameFree(request.name, null);
      const row = await store.insert({
        name: request.name,
        qualities: request.qualities,
        upgradeAllowed: request.upgradeAllowed,
      });
      return toDto(row, definition);
    },

    async update(id, request) {
      const existing = await store.getById(id);
      if (!existing) {
        throw new QualityProfileError(404, 'not_found');
      }
      if (request.qualities.length === 0) {
        throw new QualityProfileError(400, 'empty_qualities');
      }
      assertNoDuplicateQualities(request.qualities, definition);
      // Keeping this profile's own name is not a conflict with itself.
      await assertNameFree(request.name, id);
      const row = await store.update(id, {
        name: request.name,
        qualities: request.qualities,
        upgradeAllowed: request.upgradeAllowed,
      });
      if (!row) {
        throw new QualityProfileError(404, 'not_found');
      }
      queueRegrade();
      return toDto(row, definition);
    },

    async remove(id) {
      const existing = await store.getById(id);
      if (!existing) {
        throw new QualityProfileError(404, 'not_found');
      }
      // The seeded default is the fallback for every entity whose
      // assignment is null or deleted; removing it would orphan the
      // fallback.
      if (existing.isDefault) {
        throw new QualityProfileError(409, 'default_protected');
      }
      const removed = await store.remove(id);
      if (!removed) {
        throw new QualityProfileError(404, 'not_found');
      }
      // Entities that used this profile fall back to the default; their
      // effective profile changed, so sweep.
      queueRegrade();
    },

    async assignEntityProfile(entityId, profileId) {
      if (!(await store.entityExists(entityId))) {
        throw new QualityProfileError(404, definition.entityNotFoundCode);
      }
      if (profileId !== null) {
        const profile = await store.getById(profileId);
        if (!profile) {
          throw new QualityProfileError(400, 'unknown_profile');
        }
      }
      const updated = await store.setEntityQualityProfileId(entityId, profileId);
      if (!updated) {
        throw new QualityProfileError(404, definition.entityNotFoundCode);
      }
      // The entity's effective profile changed; sweep the library.
      queueRegrade();
      return {
        [definition.entityIdKey]: entityId,
        profileId,
      } as Record<K, string> & { profileId: string | null };
    },
  };
}