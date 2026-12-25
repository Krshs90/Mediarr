/**
 * Real-filesystem coverage for the save-time root-folder check (issue
 * #337): the errno → static-code mapping only proves itself against an
 * actual directory, file and permission state, so these run against real
 * temp directories (same pattern as download-import/fsops.test.ts).
 */
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { probeRootFolderPath } from './path-probe.js';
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

  it.skipIf(runningAsRoot)(
    'rejects a directory the server cannot write to with path_not_writable',
    async () => {
      const dir = await tempDir();
      await chmod(dir, 0o555); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      try {
        await expectProbeError(dir, 'path_not_writable');
      } finally {
        // The cleanup rm needs write access inside the directory.
        await chmod(dir, 0o700); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      }
    },
  );
});