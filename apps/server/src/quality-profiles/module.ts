import type { Router } from 'express';
import type { MediarrDb } from '@mediarr/db';
import type { QualityProfileEntityIdKey, QualityProfileModuleDefinition } from './modules.js';
import { entityProfileRoutes, qualityProfileRoutes } from './routes.js';
import { createQualityProfileService, type QualityProfileService } from './service.js';
import { createQualityProfileStore, type QualityProfileStore } from './store.js';

export interface QualityProfileModuleDeps {
  db: MediarrDb;
  /**
   * Best-effort re-grade trigger for the module's library sweep — the same
   * job the module's manual regrade route enqueues (fixed dedupe id).
   */
  triggerRegrade?: () => Promise<unknown>;
}

export interface QualityProfileModule<Q, K extends QualityProfileEntityIdKey> {
  store: QualityProfileStore;
  service: QualityProfileService<Q, K>;
  /** GET/POST/PUT/DELETE — mounted at /api/v1/<module>/quality-profiles. */
  managementRoutes: Router;
  /** PUT the per-item assignment — mounted at /api/v1/<module>. */
  assignmentRoutes: Router;
}

/**
 * The one shared quality-profile factory (issue #205): store, service and
 * both route mounts parameterized by a module definition, replacing the
 * four parallel *-quality-profiles directories (#109/#37/#41/#45).
 */
export function createQualityProfileModule<Q, K extends QualityProfileEntityIdKey>(
  definition: QualityProfileModuleDefinition<Q, K>,
  deps: QualityProfileModuleDeps,
): QualityProfileModule<Q, K> {
  const store = createQualityProfileStore(deps.db, definition.moduleId);
  const service = createQualityProfileService({
    store,
    definition,
    triggerRegrade: deps.triggerRegrade,
  });
  return {
    store,
    service,
    managementRoutes: qualityProfileRoutes({ service, definition }),
    assignmentRoutes: entityProfileRoutes({ service, definition }),
  };
}