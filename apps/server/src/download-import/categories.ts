import type { RootFolderModule } from '@mediarr/shared';

/**
 * Download-client category → content module (#32). Categories are
 * user-defined labels in the torrent client; the map covers the module
 * ids themselves plus the app-name aliases the Sonarr/Radarr/Lidarr/
 * Readarr setups set by convention. Everything else is reported as
 * unknown_category — never guessed.
 */
const CATEGORY_TO_MODULE: Readonly<Record<string, RootFolderModule>> = {
  tv: 'tv',
  sonarr: 'tv',
  movies: 'movies',
  movie: 'movies',
  radarr: 'movies',
  music: 'music',
  lidarr: 'music',
  books: 'books',
  book: 'books',
  readarr: 'books',
};

export type CategoryClassification =
  | { kind: 'module'; moduleId: RootFolderModule }
  | { kind: 'unclassified'; reason: 'no_category' | 'unknown_category' };

/**
 * Classifies a torrent's category. Trim + case-fold before the lookup —
 * users label categories inconsistently ("TV", "tv" and "Sonarr" all mean
 * the same thing). Null or empty is no_category; anything the map doesn't
 * know is unknown_category. Both are recorded failure reasons, so an
 * unclassifiable torrent is reported, never dropped.
 */
export function classifyCategory(category: string | null): CategoryClassification {
  if (category === null || category.trim() === '') {
    return { kind: 'unclassified', reason: 'no_category' };
  }
  const key = category.trim().toLowerCase();
  // eslint-disable-next-line security/detect-object-injection -- CATEGORY_TO_MODULE is a static code-managed map; an unknown key yields undefined and is rejected
  const moduleId = CATEGORY_TO_MODULE[key];
  return moduleId === undefined
    ? { kind: 'unclassified', reason: 'unknown_category' }
    : { kind: 'module', moduleId };
}