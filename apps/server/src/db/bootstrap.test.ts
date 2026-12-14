import { describe, expect, it, vi } from 'vitest';
import { allQualities } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import {
  bootstrapDefaultMovieQualityProfile,
  bootstrapDefaultQualityProfile,
  DEFAULT_QUALITY_PROFILE_NAME,
} from './bootstrap.js';
import type { QualityProfileRow, QualityProfileStore } from '../quality-profiles/store.js';
import type {
  MovieQualityProfileRow,
  MovieQualityProfileStore,
} from '../movie-quality-profiles/store.js';

type SeedStore = Pick<QualityProfileStore, 'getDefault' | 'getByName' | 'insert'>;
type MovieSeedStore = Pick<MovieQualityProfileStore, 'getDefault' | 'getByName' | 'insert'>;

function createFakeStore(options: {
  defaultRow?: QualityProfileRow | null;
  namedRow?: QualityProfileRow | null;
} = {}): SeedStore & { inserted: Parameters<SeedStore['insert']>[0][] } {
  const inserted: Parameters<SeedStore['insert']>[0][] = [];
  return {
    inserted,
    async getDefault() {
      return options.defaultRow ?? null;
    },
    async getByName() {
      return options.namedRow ?? null;
    },
    async insert(row) {
      inserted.push(row);
      return {
        id: 'qp-1',
        name: row.name,
        isDefault: row.isDefault ?? false,
        qualities: row.qualities,
        upgradeAllowed: row.upgradeAllowed,
        createdAt: new Date('2026-12-11T00:00:00Z'),
      };
    },
  };
}

function stubLogger() {
  return { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
}

describe('bootstrapDefaultQualityProfile', () => {
  it('seeds the default "Any" profile with the full catalog', async () => {
    const store = createFakeStore();
    const logger = stubLogger();
    await bootstrapDefaultQualityProfile(store, logger);

    expect(store.inserted).toHaveLength(1);
    expect(store.inserted[0]).toEqual({
      name: DEFAULT_QUALITY_PROFILE_NAME,
      qualities: allQualities(),
      upgradeAllowed: true,
      isDefault: true,
    });
  });

  it('skips silently when a default profile already exists', async () => {
    const store = createFakeStore({
      defaultRow: {
        id: 'qp-1',
        name: 'Any',
        isDefault: true,
        qualities: [],
        upgradeAllowed: true,
        createdAt: new Date(),
      },
    });
    const logger = stubLogger();
    await bootstrapDefaultQualityProfile(store, logger);

    expect(store.inserted).toHaveLength(0);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('skips with a warning when "Any" is taken by a non-default profile', async () => {
    const store = createFakeStore({
      namedRow: {
        id: 'qp-2',
        name: DEFAULT_QUALITY_PROFILE_NAME,
        isDefault: false,
        qualities: [],
        upgradeAllowed: true,
        createdAt: new Date(),
      },
    });
    const logger = stubLogger();
    await bootstrapDefaultQualityProfile(store, logger);

    expect(store.inserted).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});

describe('bootstrapDefaultMovieQualityProfile (issue #37)', () => {
  function createMovieFakeStore(options: {
    defaultRow?: MovieQualityProfileRow | null;
    namedRow?: MovieQualityProfileRow | null;
  } = {}): MovieSeedStore & { inserted: Parameters<MovieSeedStore['insert']>[0][] } {
    const inserted: Parameters<MovieSeedStore['insert']>[0][] = [];
    return {
      inserted,
      async getDefault() {
        return options.defaultRow ?? null;
      },
      async getByName() {
        return options.namedRow ?? null;
      },
      async insert(row) {
        inserted.push(row);
        return {
          id: 'mqp-1',
          name: row.name,
          isDefault: row.isDefault ?? false,
          qualities: row.qualities,
          upgradeAllowed: row.upgradeAllowed,
          createdAt: new Date('2026-12-13T00:00:00Z'),
        };
      },
    };
  }

  it('seeds the default "Any" profile with the full catalog', async () => {
    const store = createMovieFakeStore();
    const logger = stubLogger();
    await bootstrapDefaultMovieQualityProfile(store, logger);

    expect(store.inserted).toHaveLength(1);
    expect(store.inserted[0]).toEqual({
      name: DEFAULT_QUALITY_PROFILE_NAME,
      qualities: allQualities(),
      upgradeAllowed: true,
      isDefault: true,
    });
  });

  it('skips silently when a default profile already exists', async () => {
    const store = createMovieFakeStore({
      defaultRow: {
        id: 'mqp-1',
        name: 'Any',
        isDefault: true,
        qualities: [],
        upgradeAllowed: true,
        createdAt: new Date(),
      },
    });
    const logger = stubLogger();
    await bootstrapDefaultMovieQualityProfile(store, logger);

    expect(store.inserted).toHaveLength(0);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('skips with a warning when "Any" is taken by a non-default profile', async () => {
    const store = createMovieFakeStore({
      namedRow: {
        id: 'mqp-2',
        name: DEFAULT_QUALITY_PROFILE_NAME,
        isDefault: false,
        qualities: [],
        upgradeAllowed: true,
        createdAt: new Date(),
      },
    });
    const logger = stubLogger();
    await bootstrapDefaultMovieQualityProfile(store, logger);

    expect(store.inserted).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});