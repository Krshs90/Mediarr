/**
 * The built-in scraper definition registry (M17 slice D, #244).
 * Code-owned and curated — slice F (#246) adds the real sites as new
 * definition files plus one entry here. A definition id is what an
 * indexer row's `definition` column stores; an id that no longer resolves
 * (a corrupted row, or a definition dropped by an upgrade) is a static
 * failure code, never a guess.
 */
import type { IndexerDefinitionDto } from '@mediarr/shared';
import { proofTableDefinition } from './proof-table.js';
import type { ScraperDefinition } from './types.js';

const definitions: readonly ScraperDefinition[] = [proofTableDefinition];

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
  return definitions.map(({ id, displayName, format, defaultBaseUrl, needsSolver }) => ({
    id,
    displayName,
    format,
    defaultBaseUrl,
    // Omitted unless declared — needsSolver stays optional in the DTO (#245).
    ...(needsSolver === true ? { needsSolver: true } : {}),
  }));
}