import { describe, expect, it } from 'vitest';
import { resolveClientPath } from './path-mapping.js';

describe('resolveClientPath (#336)', () => {
  it('passes paths through unchanged when no mapping matches', () => {
    expect(resolveClientPath('/downloads/complete/Show', [])).toBe('/downloads/complete/Show');
    expect(
      resolveClientPath('/downloads/complete/Show', [
        { clientPath: '/media', serverPath: '/data' },
      ]),
    ).toBe('/downloads/complete/Show');
  });

  it('rewrites the mapped prefix and keeps the remainder', () => {
    expect(
      resolveClientPath('/downloads/complete/Show', [
        { clientPath: '/downloads', serverPath: '/data/torrents' },
      ]),
    ).toBe('/data/torrents/complete/Show');
  });

  it('maps a path that IS the prefix', () => {
    expect(
      resolveClientPath('/downloads', [
        { clientPath: '/downloads', serverPath: '/data/torrents' },
      ]),
    ).toBe('/data/torrents');
  });

  it('matches at segment boundaries only', () => {
    // '/downloads2' shares the leading characters but is a different directory.
    expect(
      resolveClientPath('/downloads2/Show', [
        { clientPath: '/downloads', serverPath: '/data/torrents' },
      ]),
    ).toBe('/downloads2/Show');
  });

  it('prefers the longest matching prefix regardless of entry order', () => {
    const mappings = [
      { clientPath: '/downloads', serverPath: '/data/torrents' },
      { clientPath: '/downloads/complete', serverPath: '/srv/library' },
    ];
    expect(resolveClientPath('/downloads/complete/Show', mappings)).toBe('/srv/library/Show');
    expect(resolveClientPath('/downloads/incomplete/Show', mappings)).toBe(
      '/data/torrents/incomplete/Show',
    );
    // Order must not matter: the deeper prefix wins even listed last.
    expect(resolveClientPath('/downloads/complete/Show', [...mappings].reverse())).toBe(
      '/srv/library/Show',
    );
  });

  it('maps onto the server root', () => {
    const mappings = [{ clientPath: '/mnt/user', serverPath: '/' }];
    expect(resolveClientPath('/mnt/user/downloads/Show', mappings)).toBe('/downloads/Show');
    expect(resolveClientPath('/mnt/user', mappings)).toBe('/');
  });

  it('never matches a root-only entry', () => {
    expect(
      resolveClientPath('/downloads/Show', [{ clientPath: '/', serverPath: '/data' }]),
    ).toBe('/downloads/Show');
  });

  it('tolerates trailing separators on hand-edited entries', () => {
    expect(
      resolveClientPath('/downloads/Show', [
        { clientPath: '/downloads/', serverPath: '/data/torrents//' },
      ]),
    ).toBe('/data/torrents/Show');
  });

  it('matches case-sensitively — Linux path semantics', () => {
    expect(
      resolveClientPath('/Downloads/Show', [
        { clientPath: '/downloads', serverPath: '/data/torrents' },
      ]),
    ).toBe('/Downloads/Show');
  });
});