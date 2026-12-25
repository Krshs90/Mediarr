/**
 * Real-filesystem coverage for the save-time root-folder check (issue
 * #337): the errno → static-code mapping only proves itself against an
 * actual directory, file and permission state, so these run against real
 * temp directories (same pattern as download-import/fsops.test.ts).
 */
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBoundedProbe, probeRootFolderPath } from './path-probe.js';
import { RootFolderError } from './service.js';

/** Root bypasses permission bits, so the unwritable case would prove nothing. */
const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;

describe('probeRootFolderPath against a real temp directory', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'mediarr-rootfolder-'));
    dirs.push(dir);
    return dir;
  }

  async function expectProbeError(path: string, code: string): Promise<void> {
    let caught: unknown;
    await probeRootFolderPath(path).then(
      () => {
        caught = null;
      },
      (error: unknown) => {
        caught = error;
      },
    );
    expect(caught).toBeInstanceOf(RootFolderError);
    const folderError = caught as RootFolderError;
    expect(folderError.status).toBe(400);
    expect(folderError.code).toBe(code);
  }

  it('accepts an existing writable directory, including through a symlink', async () => {
    const dir = await tempDir();
    await expect(probeRootFolderPath(dir)).resolves.toBeUndefined();
    await symlink(dir, join(dir, 'link')); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await expect(probeRootFolderPath(join(dir, 'link'))).resolves.toBeUndefined();
  });

  it('rejects a missing path — or one a regular file blocks — with path_not_found', async () => {
    const dir = await tempDir();
    await expectProbeError(join(dir, 'missing'), 'path_not_found');
    const file = join(dir, 'file.txt');
    await writeFile(file, 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    // Below a regular file, stat answers ENOTDIR — still "no folder here".
    await expectProbeError(join(file, 'sub'), 'path_not_found');
  });

  it('rejects an entry that exists but is not a directory with not_a_directory', async () => {
    const dir = await tempDir();
    const file = join(dir, 'file.txt');
    await writeFile(file, 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await expectProbeError(file, 'not_a_directory');
  });

  // 0o600 has the write bit but no search bit, so nothing can be created inside.
  it.skipIf(runningAsRoot).each([0o555, 0o600])(
    'rejects a directory the server cannot create files in with path_not_writable (mode %i)',
    async (mode) => {
      const dir = await tempDir();
      await chmod(dir, mode); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      try {
        await expectProbeError(dir, 'path_not_writable');
      } finally {
        // The cleanup rm needs write access inside the directory.
        await chmod(dir, 0o700); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      }
    },
  );
});

describe('createBoundedProbe', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const unresponsive = { status: 503, code: 'path_unresponsive' };

  /** A probe whose checks stay pending until the test settles them. */
  function hangingProbe() {
    const finish = new Map<string, () => void>();
    const probe = vi.fn(
      (path: string) =>
        new Promise<void>((resolve) => {
          finish.set(path, resolve);
        }),
    );
    return { probe, finish };
  }

  it('passes the result of a check that answers in time through', async () => {
    await expect(createBoundedProbe(async () => {}, 1000)('/a')).resolves.toBeUndefined();
    const failing = createBoundedProbe(async () => {
      throw new RootFolderError(400, 'path_not_found');
    }, 1000);
    await expect(failing('/a')).rejects.toMatchObject({ status: 400, code: 'path_not_found' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up with path_unresponsive, and a retry joins the stuck check', async () => {
    const { probe, finish } = hangingProbe();
    const bounded = createBoundedProbe(probe, 1000);

    const first = expect(bounded('/a')).rejects.toMatchObject(unresponsive);
    await vi.advanceTimersByTimeAsync(1000);
    await first;

    const retry = bounded('/a');
    expect(probe).toHaveBeenCalledTimes(1);
    finish.get('/a')?.();
    await expect(retry).resolves.toBeUndefined();

    // Once the stuck check has settled, the next save starts a fresh one.
    const next = bounded('/a');
    expect(probe).toHaveBeenCalledTimes(2);
    finish.get('/a')?.();
    await next;
  });

  it('refuses new paths while two checks are stuck, and recovers afterwards', async () => {
    const { probe, finish } = hangingProbe();
    const bounded = createBoundedProbe(probe, 1000);

    const stuck = Promise.all(
      ['/a', '/b'].map((path) => expect(bounded(path)).rejects.toMatchObject(unresponsive)),
    );
    await vi.advanceTimersByTimeAsync(1000);
    await stuck;

    await expect(bounded('/c')).rejects.toMatchObject(unresponsive);
    expect(probe).toHaveBeenCalledTimes(2);

    finish.get('/a')?.();
    await vi.advanceTimersByTimeAsync(0);
    const next = bounded('/c');
    expect(probe).toHaveBeenCalledTimes(3);
    finish.get('/c')?.();
    await expect(next).resolves.toBeUndefined();
  });
});
