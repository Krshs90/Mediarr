import { constants } from 'node:fs';
import { chmod, copyFile, link, mkdir, rename, rm, stat } from 'node:fs/promises';

/**
 * The filesystem boundary of the download import pipeline (#32). Tests run
 * the whole pipeline against an in-memory fake; production wraps
 * node:fs/promises. stat returns null for a missing path (ENOENT) — every
 * other error propagates and the pipeline records it as io_error.
 */
export interface FsStat {
  size: number;
  isDirectory: boolean;
}

export interface FsOps {
  /** Creates the directory and any missing parents. */
  mkdir(path: string): Promise<void>;
  stat(path: string): Promise<FsStat | null>;
  link(from: string, to: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Copies one file, overwriting `to`; works across filesystems. */
  copy(from: string, to: string): Promise<void>;
  /** Deletes one file; a missing path is not an error. */
  remove(path: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
}

/** The errno code of a node error, for EXDEV-style branching; null when absent. */
export function errnoCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

export function createFsOps(): FsOps {
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true }); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
    async stat(path) {
      try {
        const stats = await stat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
        return { size: stats.size, isDirectory: stats.isDirectory() };
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    async link(from, to) {
      await link(from, to); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
    async rename(from, to) {
      await rename(from, to); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
    async copy(from, to) {
      // FICLONE: a copy-on-write clone where the filesystem offers one, a
      // plain copy everywhere else.
      await copyFile(from, to, constants.COPYFILE_FICLONE);
    },
    async remove(path) {
      await rm(path, { force: true });
    },
    async chmod(path, mode) {
      await chmod(path, mode); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
  };
}