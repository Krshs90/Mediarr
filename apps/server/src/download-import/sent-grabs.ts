import type { TorrentDto } from '@mediarr/shared';
import { STALE_GRAB_MS, type SentGrab } from './failures.js';

/** The part of a torrent that identifies it to a grab. */
export type IdentifiableTorrent = Pick<TorrentDto, 'id' | 'name' | 'infoHashV1'>;

/**
 * Case- and punctuation-insensitive names: indexers write "Show S01E02"
 * where the torrent is "Show.S01E02". Letters of every script count, so
 * two non-Latin titles never collapse to the same string.
 */
function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * The client's id for a `sent` grab's torrent; null while it is unknown.
 *
 * A grab with an id keeps it, unless the client files that torrent under
 * another one: a hybrid torrent's magnet carries the v1 hash, while
 * qBittorrent lists it by the truncated v2 hash.
 *
 * A grab without an id is matched by name — exactly first, then
 * normalized, where only an unambiguous match counts. Torrents in
 * `settledIds` already have a final verdict, so a fresh grab is not
 * matched to one: its own torrent may not be listed yet. Once the grab
 * is past the stale window, nothing newer is coming.
 *
 * `torrents` lists completed ones first; the first exact match wins.
 */
export function resolveTorrentId(
  grab: SentGrab,
  torrents: readonly IdentifiableTorrent[],
  settledIds: ReadonlySet<string>,
  now: Date,
): string | null {
  const { torrentId } = grab;
  if (torrentId !== null) {
    if (torrents.some((torrent) => torrent.id === torrentId)) {
      return torrentId;
    }
    return torrents.find((torrent) => torrent.infoHashV1 === torrentId)?.id ?? torrentId;
  }
  const isStale = now.getTime() - grab.createdAt.getTime() >= STALE_GRAB_MS;
  const candidates = isStale ? torrents : torrents.filter((torrent) => !settledIds.has(torrent.id));
  const exact = candidates.find((torrent) => torrent.name === grab.title);
  if (exact !== undefined) {
    return exact.id;
  }
  const title = normalizeName(grab.title);
  const similar =
    title === '' ? [] : candidates.filter((torrent) => normalizeName(torrent.name) === title);
  return similar.length === 1 ? (similar[0]?.id ?? null) : null;
}
