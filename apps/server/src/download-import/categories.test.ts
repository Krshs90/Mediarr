import { describe, expect, it } from 'vitest';
import { classifyCategory } from './categories.js';

describe('classifyCategory (#32)', () => {
  it('maps module ids and the app-name aliases', () => {
    expect(classifyCategory('tv')).toEqual({ kind: 'module', moduleId: 'tv' });
    expect(classifyCategory('movies')).toEqual({ kind: 'module', moduleId: 'movies' });
    expect(classifyCategory('music')).toEqual({ kind: 'module', moduleId: 'music' });
    expect(classifyCategory('books')).toEqual({ kind: 'module', moduleId: 'books' });
    expect(classifyCategory('sonarr')).toEqual({ kind: 'module', moduleId: 'tv' });
    expect(classifyCategory('radarr')).toEqual({ kind: 'module', moduleId: 'movies' });
    expect(classifyCategory('lidarr')).toEqual({ kind: 'module', moduleId: 'music' });
    expect(classifyCategory('readarr')).toEqual({ kind: 'module', moduleId: 'books' });
    expect(classifyCategory('movie')).toEqual({ kind: 'module', moduleId: 'movies' });
    expect(classifyCategory('book')).toEqual({ kind: 'module', moduleId: 'books' });
  });

  it('trims and case-folds before the lookup', () => {
    expect(classifyCategory('  TV  ')).toEqual({ kind: 'module', moduleId: 'tv' });
    expect(classifyCategory('Sonarr')).toEqual({ kind: 'module', moduleId: 'tv' });
    expect(classifyCategory('Radarr')).toEqual({ kind: 'module', moduleId: 'movies' });
  });

  it('reports no_category for null or empty categories', () => {
    expect(classifyCategory(null)).toEqual({ kind: 'unclassified', reason: 'no_category' });
    expect(classifyCategory('')).toEqual({ kind: 'unclassified', reason: 'no_category' });
    expect(classifyCategory('   ')).toEqual({ kind: 'unclassified', reason: 'no_category' });
  });

  it('reports unknown_category for anything the map does not know — never guessed', () => {
    expect(classifyCategory('random-label')).toEqual({
      kind: 'unclassified',
      reason: 'unknown_category',
    });
    expect(classifyCategory('TV Shows')).toEqual({
      kind: 'unclassified',
      reason: 'unknown_category',
    });
  });
});