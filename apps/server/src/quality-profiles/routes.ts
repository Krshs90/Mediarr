import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { ERROR_RESPONSE } from '@mediarr/shared';
import type { QualityProfileEntityIdKey, QualityProfileModuleDefinition } from './modules.js';
import { QualityProfileError, type QualityProfileService } from './service.js';

/**
 * Quality-profile management API (issue #205; per-module origins #109, #37,
 * #41, #45). Mounted behind requireAuth + requireAdmin at
 * /api/v1/<module>/quality-profiles, like the rest of media management
 * configuration. Name conflicts answer 409 with a static code; the request
 * body shape is validated against the module's criteria schema before the
 * service sees it.
 */
export interface QualityProfileRouteDeps<Q, K extends QualityProfileEntityIdKey> {
  service: QualityProfileService<Q, K>;
  definition: QualityProfileModuleDefinition<Q, K>;
}

/**
 * The profile-management request body — the shared shape the four
 * per-module request schemas (#109/#37/#41/#45) all had, built here from
 * the module's criteria schema so the validation stays per-module. The
 * return type is inferred so the criteria's output type flows through to
 * the parsed request.
 */
function profileRequestSchema<Q>(
  definition: QualityProfileModuleDefinition<Q>,
) {
  return z.object({
    name: z.string().trim().min(1).max(100),
    /** Non-empty allow-list; duplicates per the module's key are rejected. */
    qualities: z.array(definition.qualitySchema).min(1),
    upgradeAllowed: z.boolean(),
  });
}

/** Entity→profile assignment bodies; null resets the entity to the default. */
const ENTITY_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});

/** Ids are uuids throughout — profile ids on the management routes, entity
 * ids on the assignment route. Validating before the service keeps a
 * malformed param from reaching Postgres as an invalid-uuid query error
 * (issue #291) — the same guard the movie collection toggle (#36) and
 * tv-series routes (#123) pin, unified across every module's assignment
 * route (#205). */
const UUID_ID_SCHEMA = z.string().uuid();

export function qualityProfileRoutes<Q, K extends QualityProfileEntityIdKey>(
  deps: QualityProfileRouteDeps<Q, K>,
): Router {
  const router = Router();
  const profileRequest = profileRequestSchema(deps.definition);

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await deps.service.list());
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = profileRequest.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      res.status(201).json(await deps.service.create(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      if (!UUID_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      const parsed = profileRequest.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      res.json(await deps.service.update(req.params.id, parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      if (!UUID_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      await deps.service.remove(req.params.id);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

/**
 * Entity→profile assignment (issue #205). Lives under the module prefix
 * alongside the other module configuration routes; a null profileId resets
 * the entity to its seeded default profile. The route path and the param
 * (echoed in the response under the same key) come from the module
 * definition — TV nests under /series (#109), the others off the entity id
 * directly (#37/#41/#45).
 */
export function entityProfileRoutes<Q, K extends QualityProfileEntityIdKey>(
  deps: QualityProfileRouteDeps<Q, K>,
): Router {
  const router = Router();

  router.put(deps.definition.assignmentRoutePath, async (req, res, next) => {
    try {
      const rawEntityId = req.params[deps.definition.entityIdKey];
      // The typeof check narrows express 5's param values (string |
      // string[] | undefined) to the string the uuid guard validates.
      if (typeof rawEntityId !== 'string' || !UUID_ID_SCHEMA.safeParse(rawEntityId).success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      const entityId = rawEntityId;
      const parsed = ENTITY_PROFILE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      res.json(
        await deps.service.assignEntityProfile(entityId, parsed.data.profileId),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof QualityProfileError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}