/**
 * The curated TPB definition (M17 slice F, #246): The Pirate Bay through
 * its public JSON API (apibay-style). Verified reachable server-side
 * without Cloudflare on 2026-12-20 — the API endpoint answers plain JSON
 * to non-browser clients, so the definition needs no solver.
 *
 * The API exposes a bare info hash per item, not a link: the
 * downloadUrlTemplate seam (#246) expands it into the magnet the grab
 * layer accepts (M10), and the same hash is the release guid — the
 * cross-indexer dedupe identity the search fan-out merges on (#78), so
 * TPB rows dedupe against nyaa and any info-hash-carrying API indexer.
 * apibay carries no category parameter Mediarr could map honestly (its
 * category vocabulary is not Mediarr's to guess), so TPB searches every
 * category; the endpoint caps a response at 100 items, so no pagination.
 *
 * The no-results sentinel (verified 2026-12-20: a single item named
 * "No results returned" carrying an all-zero info hash) must not become
 * a magnet — the downloadUrl capture's lookahead refuses the zero hash
 * and any other non-40-hex value fails the anchored pattern, so the row
 * drops and a search for nothing returns nothing (never-guess, #77).
 */
import type { ScraperDefinition } from './types.js';

export const tpbDefinition: ScraperDefinition = {
  id: 'tpb',
  displayName: 'The Pirate Bay (apibay API)',
  defaultBaseUrl: 'https://apibay.org',
  searchPath: '/q.php?q={query}',
  format: 'json',
  // The response body IS the items array — itemsPath stays omitted (#244).
  fields: {
    title: { selector: 'name' },
    // The 40-hex capture doubles as the sentinel guard (#246): an
    // all-zero or malformed hash fails the anchored pattern and the row
    // drops — no junk magnet from the no-results sentinel.
    downloadUrl: { selector: 'info_hash', capture: '^(?!0{40}$)([0-9a-fA-F]{40})$' },
    size: { selector: 'size' },
    seeders: { selector: 'seeders' },
    leechers: { selector: 'leechers' },
    // The info hash, not the site-internal row id: dedupe must work
    // across indexers carrying the same torrent (#78, #246).
    guid: { selector: 'info_hash' },
  },
  downloadUrlTemplate: 'magnet:?xt=urn:btih:{value}',
};