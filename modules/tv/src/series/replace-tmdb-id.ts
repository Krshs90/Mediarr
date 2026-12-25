import { and, eq, inArray, ne } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Outcome of a guarded TMDB-id replacement (#131): `replaced` carries the
 * purge counts, `conflict` means another series holds the new id, `stale`
 * means the series' match changed between the read and the transaction.
 */
export type TvTmdbReplaceOutcome =
  | { status: 'replaced'; purged: number; retained: number }
  | { status: 'conflict' }
  | { status: 'stale' };

/**
 * TMDB-id replacement (#131) in one transaction: the guarded swap, the
 * purge of file-less provider-created episodes, and the reset of
 * provider-managed series columns for re-backfill. Shared by the manual
 * identify flow and the import's wrong-id repair (#278), so both leave
 * nothing of the previous match behind.
 */
export async function replaceSeriesTmdbId(
  db: MediarrDb,
  id: string,
  oldTmdbId: number,
  newTmdbId: number,
): Promise<TvTmdbReplaceOutcome> {
  return db.transaction(async (tx) => {
    // Conflict pre-check: the unique index on tmdb_id is the hard
    // guarantee; this select turns the common case into a clean result
    // instead of a constraint violation.
    const [conflict] = await tx
      .select({ id: schema.tvSeries.id })
      .from(schema.tvSeries)
      .where(and(eq(schema.tvSeries.tmdbId, newTmdbId), ne(schema.tvSeries.id, id)))
      .limit(1);
    if (conflict !== undefined) {
      return { status: 'conflict' };
    }

    // Guarded swap and metadata reset in one statement: the
    // tmdb_id = oldTmdbId guard makes a concurrent re-match decline the
    // write, and the nulled columns are the reset-then-re-backfill half
    // of #131 — the next metadata refresh repopulates them from the new
    // match. Import-owned (title, sort_title) and user-tracked
    // (monitored, quality_profile_id, path) columns stay untouched.
    const [updated] = await tx
      .update(schema.tvSeries)
      .set({
        tmdbId: newTmdbId,
        posterUrl: null,
        overview: null,
        status: null,
        network: null,
        firstAiredAt: null,
      })
      .where(and(eq(schema.tvSeries.id, id), eq(schema.tvSeries.tmdbId, oldTmdbId)))
      .returning({ id: schema.tvSeries.id });
    if (updated === undefined) {
      return { status: 'stale' };
    }

    // One pass over the series' provider-created episodes: rows that
    // gained a file survive (deleting them would orphan the file
    // association), the file-less ones are purged.
    const providerRows = await tx
      .select({
        id: schema.tvEpisodes.id,
        mediaItemId: schema.tvEpisodes.mediaItemId,
        filePath: schema.tvEpisodes.filePath,
      })
      .from(schema.tvEpisodes)
      .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
      .where(
        and(
          eq(schema.tvSeasons.seriesId, id),
          eq(schema.tvEpisodes.providerCreated, true),
        ),
      );
    const fileless = providerRows.filter(
      (row) => row.mediaItemId === null && row.filePath === null,
    );
    if (fileless.length > 0) {
      await tx
        .delete(schema.tvEpisodes)
        .where(inArray(schema.tvEpisodes.id, fileless.map((row) => row.id)));
    }
    return {
      status: 'replaced',
      purged: fileless.length,
      retained: providerRows.length - fileless.length,
    };
  });
}
