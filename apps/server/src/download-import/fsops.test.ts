import { mkdtemp, readFile, rm, stat as fsStat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createFsOps, errnoCode } from './fsops.js';

describe('errnoCode', () => {
  it('reads the code off node errors and returns null otherwise', () => {
    expect(errnoCode(Object.assign(new Error('x'), { code: 'EXDEV' }))).toBe('EXDEV');
    expect(errnoCode(new Error('x'))).toBeNull();
    expect(errnoCode(null)).toBeNull();
    expect(errnoCode('string')).toBeNull();
    expect(errnoCode(Object.assign(new Error('x'), { code: 42 }))).toBeNull();
  });
});

describe('createFsOps against a real temp directory', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'mediarr-fsops-'));
    dirs.push(dir);
    return dir;
  }

  it('stat returns null for missing paths and stats real ones', async () => {
    const fsOps = createFsOps();
    const dir = await tempDir();
    expect(await fsOps.stat(join(dir, 'missing'))).toBeNull();
    await writeFile(join(dir, 'file.txt'), 'hello'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    expect(await fsOps.stat(join(dir, 'file.txt'))).toEqual({ size: 5, isDirectory: false });
    const dirStat = await fsOps.stat(dir);
    expect(dirStat?.isDirectory).toBe(true);
  });

  it('mkdir creates missing parents', async () => {
    const fsOps = createFsOps();
    const dir = await tempDir();
    await fsOps.mkdir(join(dir, 'a/b/c'));
    expect((await fsOps.stat(join(dir, 'a/b/c')))?.isDirectory).toBe(true);
  });

  it('link keeps both names; rename moves the entry', async () => {
    const fsOps = createFsOps();
    const dir = await tempDir();
    await writeFile(join(dir, 'src.txt'), 'content'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await fsOps.link(join(dir, 'src.txt'), join(dir, 'hard.txt'));
    expect(await readFile(join(dir, 'hard.txt'), 'utf8')).toBe('content'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    // A hardlink keeps the source in place — that's what seeding needs.
    expect(await fsOps.stat(join(dir, 'src.txt'))).not.toBeNull();
    await fsOps.rename(join(dir, 'hard.txt'), join(dir, 'moved.txt'));
    expect(await fsOps.stat(join(dir, 'hard.txt'))).toBeNull();
    expect(await readFile(join(dir, 'moved.txt'), 'utf8')).toBe('content'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  });

  it('copy replaces the target and keeps the source; remove tolerates a missing path', async () => {
    const fsOps = createFsOps();
    const dir = await tempDir();
    await writeFile(join(dir, 'src.txt'), 'content'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await writeFile(join(dir, 'copy.txt'), 'a longer stale partial'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await fsOps.copy(join(dir, 'src.txt'), join(dir, 'copy.txt'));
    expect(await readFile(join(dir, 'copy.txt'), 'utf8')).toBe('content'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await fsOps.remove(join(dir, 'copy.txt'));
    await fsOps.remove(join(dir, 'copy.txt'));
    expect(await fsOps.stat(join(dir, 'copy.txt'))).toBeNull();
    expect(await fsOps.stat(join(dir, 'src.txt'))).not.toBeNull();
  });

  it('chmod applies the mode', async () => {
    const fsOps = createFsOps();
    const dir = await tempDir();
    const path = join(dir, 'mode.txt');
    await writeFile(path, 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await fsOps.chmod(path, 0o600);
    const stats = await fsStat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    expect(stats.mode & 0o777).toBe(0o600);
  });
});