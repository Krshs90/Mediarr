import { parseMovieQuality, parseMovieYear } from './filename.js';
import type { MovieImportItemRow, MovieImportStore, MovieRow } from './store.js';

/**
 * Movie library import engine (issue #144): turns synced media-server
 * movie items (walker details, issue #86) into movies rows. Movies are
 * flat, so the TV engine's season/episode attribution collapses to movie
 * identity plus file state.
 *
 * Attribution order per item:
 *   1. provider id — Jellyfin ProviderIds.Tmdb first;
 *   2. exact title — all matches returned; when several movies share a
 *      title (remakes) the year breaks the tie, and a tie that survives
 *      is reported `ambiguous_title`, never guessed;
 *   3. create — as a last resort, with the server year or the filename
 *      year (backfilled, counted separately).
 *
 * The year is never identity: the server-reported title is the match key
 * (media_items.title is always populated), and the filename only supplies
 * a missing year plus the graded quality. Items that can't be attributed
 * are reported with a static reason code, never silently dropped.
 */

export type MovieUnparsedReason = 'no_file' | 'ambiguous_title';

export interface MovieImportSummary {
  itemsScanned: number;
  moviesCreated: number;
  moviesMatched: number;
  /** Rows whose filename yielded a parseable quality (#144 matrix). */
  moviesGraded: number;
  /** Created rows whose year came from the filename (server had none). */
  moviesYearFromFilename: number;
  /** Matched rows that gained a TMDB id the library lacked at import (#357). */
  moviesTmdbBackfilled: number;
  /** Static reason codes only — item ids, never paths or filenames. */
  unparsed: Array<{ itemId: string; reason: MovieUnparsedReason }>;
  /** Fraction of scanned items successfully attributed; null when nothing scanned. */
  parseSuccessRate: number | null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Provider ids arrive as JSON numbers or numeric strings depending on server. */
function asIdNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === 'string' && value !== '') {
    const parsed = Number(value);
    if (Number.isInteger(parsed)) {
      return parsed;
    }
  }
  return null;
}

function providerTmdbId(details: Record<string, unknown>): number | null {
  const providerIds = details.providerIds;
  if (typeof providerIds !== 'object' || providerIds === null) {
    return null;
  }
  return asIdNumber((providerIds as Record<string, unknown>).Tmdb);
}

/** What an item says about which movie it is. */
interface MovieIdentity {
  title: string;
  tmdbId: number | null;
  /**
   * The server year, else the filename's — unless that number is part of the
   * title: "Blade Runner 2049.mkv" says nothing about the release year.
   */
  year: number | null;
}

function movieIdentity(item: MovieImportItemRow): MovieIdentity {
  const details = item.details ?? {};
  const filePath = asString(details.filePath);
  const filenameYear = filePath === null ? null : parseMovieYear(filePath);
  const titleHasYear = filenameYear !== null && item.title.includes(String(filenameYear));
  return {
    title: item.title,
    tmdbId: providerTmdbId(details),
    year: item.year ?? (titleHasYear ? null : filenameYear),
  };
}

/** Whether both sides carry the value and disagree; a missing one proves nothing. */
function conflicts(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && a !== b;
}

/**
 * Whether a row that contradicts an item is still that item's movie: the row
 * is already linked to the item (or to another file of the same movie), so
 * the user re-identified the row or corrected the server's metadata since.
 * A link proves nothing when a different item is the row's real movie — #276
 * left rows linked to the wrong remake, and those must separate again.
 */
function isLinkedMovie(
  row: MovieRow,
  identity: MovieIdentity,
  identities: ReadonlyMap<string, MovieIdentity>,
): boolean {
  const linked = row.mediaItemId === null ? undefined : identities.get(row.mediaItemId);
  if (
    linked === undefined ||
    linked.title !== identity.title ||
    linked.tmdbId !== identity.tmdbId ||
    linked.year !== identity.year
  ) {
    return false;
  }
  for (const other of identities.values()) {
    const sameId = other.tmdbId !== null && other.tmdbId === row.tmdbId;
    const sameTitleAndYear =
      other.title === identity.title &&
      other.year !== null &&
      other.year === row.year &&
      !conflicts(other.tmdbId, row.tmdbId);
    if (sameId || sameTitleAndYear) {
      return false;
    }
  }
  return true;
}

export async function runMovieImport(store: MovieImportStore): Promise<MovieImportSummary> {
  const items = await store.listMovieItems();
  const identities = new Map(items.map((item) => [item.id, movieIdentity(item)]));

  let moviesCreated = 0;
  let moviesMatched = 0;
  let moviesGraded = 0;
  let moviesYearFromFilename = 0;
  let moviesTmdbBackfilled = 0;
  let attributed = 0;
  const unparsed: MovieImportSummary['unparsed'] = [];

  // Lookahead caches keep re-imports of the same movie to one query; they
  // are updated after a create so a second item with the same identity in
  // one run matches instead of duplicating.
  const movieByTmdb = new Map<number, MovieRow | null>();
  const moviesByTitle = new Map<string, MovieRow[]>();

  for (const item of items) {
    const details = item.details ?? {};

    const filePath = asString(details.filePath);
    if (filePath === null) {
      unparsed.push({ itemId: item.id, reason: 'no_file' });
      continue;
    }

    const identity = identities.get(item.id) ?? movieIdentity(item);
    const { tmdbId } = identity;
    const filenameYear = parseMovieYear(filePath);
    // Server year wins; the filename only backfills what the server lacks.
    const year = item.year ?? filenameYear;

    // Match: provider id first, exact title second, create as last resort.
    let movie: MovieRow | null = null;
    let titleCandidates: MovieRow[] = [];
    if (tmdbId !== null) {
      if (!movieByTmdb.has(tmdbId)) {
        movieByTmdb.set(tmdbId, await store.findMovieByTmdbId(tmdbId));
      }
      movie = movieByTmdb.get(tmdbId) ?? null;
    }
    if (movie === null) {
      if (!moviesByTitle.has(item.title)) {
        moviesByTitle.set(item.title, await store.findMoviesByTitle(item.title));
      }
      titleCandidates = moviesByTitle.get(item.title) ?? [];
      if (titleCandidates.length === 1) {
        const candidate = titleCandidates[0] ?? null;
        // A lone title match is not proof of identity when both sides carry
        // a year or TMDB id and they disagree (remakes, #276) — unless the
        // row is already linked to this movie.
        if (
          candidate !== null &&
          ((!conflicts(identity.year, candidate.year) && !conflicts(tmdbId, candidate.tmdbId)) ||
            isLinkedMovie(candidate, identity, identities))
        ) {
          movie = candidate;
        }
      } else if (titleCandidates.length > 1) {
        // Remakes share a title; a KNOWN year breaks the tie or the item
        // is reported — matching is never a coin flip between copies, and
        // an unknown year resolves nothing.
        const withYear =
          year === null
            ? []
            : titleCandidates.filter((candidate) => candidate.year === year);
        if (withYear.length === 1) {
          movie = withYear[0] ?? null;
        } else {
          unparsed.push({ itemId: item.id, reason: 'ambiguous_title' });
          continue;
        }
      }
    }
    if (movie === null) {
      const created = await store.createMovie({ title: item.title, tmdbId, year });
      movie = created;
      moviesCreated += 1;
      if (item.year === null && filenameYear !== null) {
        moviesYearFromFilename += 1;
      }
      // Keep the caches fresh for later items in the same run.
      moviesByTitle.set(item.title, [...titleCandidates, created]);
      if (tmdbId !== null) {
        movieByTmdb.set(tmdbId, created);
      }
    } else {
      moviesMatched += 1;
    }

    // A library row that predates its provider id: this item carries a TMDB
    // id the row lacks (#357). The store backfills set-when-null with a
    // conflict skip, so a late id never overwrites an assignment and never
    // collides with a row that already holds it. A lone title match is not
    // proof of identity: when both years are known and disagree (a remake),
    // the id is not adopted, because nothing would ever correct it.
    if (tmdbId !== null && movie.tmdbId === null && !conflicts(identity.year, movie.year)) {
      if (await store.backfillMovieTmdbId(movie.id, tmdbId)) {
        moviesTmdbBackfilled += 1;
        // Keep both caches fresh: a second item carrying the same id matches
        // this row, and a same-titled one with another id sees the conflict.
        const backfilled: MovieRow = { ...movie, tmdbId };
        movieByTmdb.set(tmdbId, backfilled);
        moviesByTitle.set(
          item.title,
          (moviesByTitle.get(item.title) ?? []).map((row) =>
            row.id === backfilled.id ? backfilled : row,
          ),
        );
      }
    }

    // Quality is file-level: graded from filename tokens, null when
    // nothing parses — never guessed.
    const quality = parseMovieQuality(filePath);
    await store.updateMovieFile({
      movieId: movie.id,
      mediaItemId: item.id,
      filePath,
      quality,
    });
    if (quality !== null) {
      moviesGraded += 1;
    }
    attributed += 1;
  }

  return {
    itemsScanned: items.length,
    moviesCreated,
    moviesMatched,
    moviesGraded,
    moviesYearFromFilename,
    moviesTmdbBackfilled,
    unparsed,
    parseSuccessRate:
      items.length === 0 ? null : Math.round((attributed / items.length) * 1000) / 1000,
  };
}