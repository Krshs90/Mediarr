/**
 * The built-in scraper definition registry (M17 slice D, #244).
 * Code-owned and curated: the framework's proof definition plus the
 * curated real sites (slice F, #246). A definition id is what an
 * indexer row's `definition` column stores; an id that no longer resolves
 * (a corrupted row, or a definition dropped by an upgrade) is a static
 * failure code, never a guess.
 */
import type { IndexerDefinitionDto } from '@mediarr/shared';
import { definition1337x } from './1337x.js';
import { nyaaDefinition } from './nyaa.js';
import { proofTableDefinition } from './proof-table.js';
import { tpbDefinition } from './tpb.js';
import type { ScraperDefinition } from './types.js';

const definitions: readonly ScraperDefinition[] = [
  proofTableDefinition,
  tpbDefinition,
  nyaaDefinition,
  definition1337x,
];

/** The built-in definitions by id — the scraper provider's default map. */
export const SCRAPER_DEFINITIONS: ReadonlyMap<string, ScraperDefinition> = new Map(
  definitions.map((definition) => [definition.id, definition]),
);

/** Resolves a built-in definition by id; undefined = no such definition. */
export function resolveScraperDefinition(
  id: string | undefined,
): ScraperDefinition | undefined {
  return id === undefined ? undefined : SCRAPER_DEFINITIONS.get(id);
}

/**
 * Whether the built-in definition declares its site Cloudflare-challenged
 * (M17 slice E, #245). Only scraper definitions carry the flag; an unknown
 * id needs no solver — the row's own failure codes say why it failed.
 */
export function definitionNeedsSolver(id: string | undefined): boolean {
  return resolveScraperDefinition(id)?.needsSolver === true;
}

/** Every built-in definition as a settings-UI summary (#244). */
export function listScraperDefinitions(): IndexerDefinitionDto[] {
  return definitions.map(
    ({ id, displayName, format, defaultBaseUrl, needsSolver, categories }) => ({
      id,
      displayName,
      format,
      defaultBaseUrl,
      // Omitted unless declared — the solver flag and the category
      // mapping stay optional in the DTO (#245, #246).
      ...(needsSolver === true ? { needsSolver: true } : {}),
      ...(categories !== undefined ? { categories } : {}),
    }),
  );
}