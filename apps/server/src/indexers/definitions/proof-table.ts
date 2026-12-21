/**
 * The proof definition (M17 slice D, #244): a generic table-based site
 * shape — the shape most scraped torrent sites carry — exercising the
 * framework end-to-end in the fixture tests. The real sites land in
 * slice F (#246); this definition is their template and the fixture
 * suites' regression net.
 */
import type { ScraperDefinition } from './types.js';

export const proofTableDefinition: ScraperDefinition = {
  id: 'proof-table',
  displayName: 'Proof Table (framework fixture)',
  defaultBaseUrl: 'https://proof.example.org',
  searchPath: '/search/{query}/all/',
  format: 'html',
  rowsSelector: 'table tr.result-row',
  fields: {
    title: { selector: '.cell-title a' },
    downloadUrl: { selector: '.cell-title a', attr: 'href' },
    size: { selector: '.cell-size' },
    seeders: { selector: '.cell-seed' },
    leechers: { selector: '.cell-leech' },
    guid: { selector: '.cell-id', attr: 'data-id' },
  },
};