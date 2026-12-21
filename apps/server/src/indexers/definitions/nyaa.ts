/**
 * The curated Nyaa definition (M17 slice F, #246). Nyaa's public RSS feed
 * is reachable server-side but carries no enclosure or magnet link per
 * item — the feed's <link> is the site's own download URL, which the rss
 * provider's grabbable-link chain (#243) never resolves — so per #246's
 * verify-first fallback Nyaa ships as a scraper definition instead. The
 * search page itself is reachable without Cloudflare (verified
 * 2026-12-20) and every result row carries a magnet anchor.
 *
 * The row magnet's info hash is extracted as the guid — the cross-indexer
 * dedupe identity (#78), format-compatible with tpb and the API
 * indexers. The row column layout is position-based (the count cells
 * carry no classes) and pinned by the recorded fixture — uniform across
 * every recorded row. Nyaa's category taxonomy is anime-centric (its
 * c=N_M feeds) and does not map onto Mediarr's media types, so the
 * search covers every category.
 */
import type { ScraperDefinition } from './types.js';

export const nyaaDefinition: ScraperDefinition = {
  id: 'nyaa',
  displayName: 'Nyaa',
  defaultBaseUrl: 'https://nyaa.si',
  searchPath: '/?f=0&c=0_0&q={query}',
  format: 'html',
  rowsSelector: 'table.torrent-list tbody tr',
  fields: {
    title: { selector: 'a[href^="/view/"]' },
    // The row magnet carries the trackers; the row's .torrent link would
    // work too, but a magnet is the richer grab target (M10).
    downloadUrl: { selector: 'a[href^="magnet:"]', attr: 'href' },
    // Column positions within the row: [icon, name (colspan 2), link,
    // size, date, seeders, leechers, downloads] — uniform across every
    // recorded row (#246 fixture).
    size: { selector: 'td:nth-child(4)' },
    seeders: { selector: 'td:nth-child(6)' },
    leechers: { selector: 'td:nth-child(7)' },
    // The bare info hash inside the row magnet — the dedupe identity
    // (#78); the 40-hex capture keeps a non-hash href from mapping.
    guid: { selector: 'a[href^="magnet:"]', attr: 'href', capture: 'urn:btih:([0-9a-fA-F]{40})' },
  },
};