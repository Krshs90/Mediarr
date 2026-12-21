/**
 * Built-in definition registry tests (M17 slice D, #244; slice F, #246).
 * Definitions are code-owned and code-reviewed; these tests are the
 * machine-enforced half of that review — the SSRF posture every
 * defaultBaseUrl passes through, the template/field invariants the
 * provider relies on, and id resolution.
 */
import { describe, expect, it } from 'vitest';
import { normalizeIndexerUrl } from '../service.js';
import {
  definitionNeedsSolver,
  listScraperDefinitions,
  resolveScraperDefinition,
  SCRAPER_DEFINITIONS,
} from './registry.js';

describe('scraper definition registry (#244, #246)', () => {
  it('resolves built-ins by id and refuses unknown ids', () => {
    expect(resolveScraperDefinition('proof-table')?.id).toBe('proof-table');
    expect(resolveScraperDefinition('tpb')?.id).toBe('tpb');
    expect(resolveScraperDefinition('nyaa')?.id).toBe('nyaa');
    expect(resolveScraperDefinition('1337x')?.id).toBe('1337x');
    expect(resolveScraperDefinition('no-such-site')).toBeUndefined();
    expect(resolveScraperDefinition(undefined)).toBeUndefined();
  });

  it('reports which built-ins declare the solver (#245)', () => {
    // 1337x is Cloudflare-challenged (verified 2026-12-20); the API- and
    // HTML-reachable sites declare no solver.
    expect(definitionNeedsSolver('proof-table')).toBe(false);
    expect(definitionNeedsSolver('tpb')).toBe(false);
    expect(definitionNeedsSolver('nyaa')).toBe(false);
    expect(definitionNeedsSolver('1337x')).toBe(true);
    expect(definitionNeedsSolver('no-such-site')).toBe(false);
    expect(definitionNeedsSolver(undefined)).toBe(false);
  });

  it('keeps definition ids unique', () => {
    expect(SCRAPER_DEFINITIONS.size).toBe(listScraperDefinitions().length);
  });

  it('passes every defaultBaseUrl through the normalizeIndexerUrl posture', () => {
    for (const definition of SCRAPER_DEFINITIONS.values()) {
      // The normalizer throws IndexerError(400) on non-http schemes,
      // userinfo, fragments — the #244 SSRF posture for definition URLs.
      expect(normalizeIndexerUrl(definition.defaultBaseUrl, 'scraper')).toBe(
        definition.defaultBaseUrl,
      );
    }
  });

  it('keeps every definition well-formed', () => {
    for (const definition of SCRAPER_DEFINITIONS.values()) {
      // The query is the one user-controlled interpolation (#244).
      expect(definition.searchPath).toContain('{query}');
      expect(definition.fields.title.selector).not.toBe('');
      expect(definition.fields.downloadUrl.selector).not.toBe('');
      if (definition.format === 'html') {
        expect(definition.rowsSelector).toBeTruthy();
      }
      if (definition.pagination !== undefined) {
        expect(definition.pagination.maxRequests).toBeGreaterThanOrEqual(1);
        // A pagination declaration only means something with {page}.
        expect(definition.searchPath).toContain('{page}');
      }
      if (definition.searchPath.includes('{category}')) {
        // A category placeholder requires an explicit mapping — auto
        // detection is out of scope (#244).
        expect(Object.keys(definition.categories ?? {}).length).toBeGreaterThan(0);
      }
    }
  });

  it('lists the built-ins as settings-UI summaries', () => {
    expect(listScraperDefinitions()).toEqual([
      {
        id: 'proof-table',
        displayName: 'Proof Table (framework fixture)',
        format: 'html',
        defaultBaseUrl: 'https://proof.example.org',
      },
      {
        id: 'tpb',
        displayName: 'The Pirate Bay (apibay API)',
        format: 'json',
        defaultBaseUrl: 'https://apibay.org',
      },
      {
        id: 'nyaa',
        displayName: 'Nyaa',
        format: 'html',
        defaultBaseUrl: 'https://nyaa.si',
      },
      {
        id: '1337x',
        displayName: '1337x',
        format: 'html',
        defaultBaseUrl: 'https://www.1337x.to',
        needsSolver: true,
        categories: { tv: 'TV', movies: 'Movies', music: 'Music' },
      },
    ]);
  });
});