import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const PACKAGE_VERSION = JSON.parse(
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads this package's own manifest to derive the expected fallback
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const ORIGINAL_ENV = process.env.MEDIARR_VERSION;

// SERVER_VERSION resolves once at module load, so each case re-imports the
// module with the environment it needs and restores the original after.
async function loadServerVersion(envValue: string | undefined) {
  vi.resetModules();
  if (envValue === undefined) {
    delete process.env.MEDIARR_VERSION;
  } else {
    process.env.MEDIARR_VERSION = envValue;
  }
  try {
    const { SERVER_VERSION } = await import('./version.js');
    return SERVER_VERSION;
  } finally {
    vi.resetModules();
    if (ORIGINAL_ENV === undefined) {
      delete process.env.MEDIARR_VERSION;
    } else {
      process.env.MEDIARR_VERSION = ORIGINAL_ENV;
    }
  }
}

describe('SERVER_VERSION', () => {
  it('reports the version baked into the image at release build time', async () => {
    expect(await loadServerVersion('1.2.3')).toBe('1.2.3');
  });

  it('ignores stray whitespace around the baked version', async () => {
    expect(await loadServerVersion('  1.2.3  ')).toBe('1.2.3');
  });

  it('falls back to the package version when no build version is set', async () => {
    expect(await loadServerVersion(undefined)).toBe(PACKAGE_VERSION.version);
  });

  it('treats a blank build version as unset', async () => {
    expect(await loadServerVersion('   ')).toBe(PACKAGE_VERSION.version);
  });

  it("never crashes when the manifest can't be read", async () => {
    vi.resetModules();
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs')>();
      return {
        ...actual,
        readFileSync: () => {
          throw new Error('manifest unreadable');
        },
      };
    });
    delete process.env.MEDIARR_VERSION;
    try {
      const { SERVER_VERSION } = await import('./version.js');
      expect(SERVER_VERSION).toBe('dev');
    } finally {
      vi.doUnmock('node:fs');
      vi.resetModules();
      if (ORIGINAL_ENV === undefined) {
        delete process.env.MEDIARR_VERSION;
      } else {
        process.env.MEDIARR_VERSION = ORIGINAL_ENV;
      }
    }
  });
});