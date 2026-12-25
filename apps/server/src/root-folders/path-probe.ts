import { constants, type Stats } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { errnoCode } from '../download-import/fsops.js';
import { RootFolderError } from './service.js';

/**
 * Save-time filesystem check for a root-folder path (issue #337). Since the
 * M10 import pipelines place files into root folders, a typo'd or unmounted
 * path must fail when the folder is saved, not when an import trips over it
 * weeks later. Rejection codes are static:
 *
 * - `path_not_found` — nothing usable at the path (missing entry, a regular
 *   file in the way, or a symlink loop).
 * - `not_a_directory` — an entry exists there but is not a directory.
 * - `path_not_writable` — the server cannot create files inside it.
 *
 * Unexpected errno values propagate so the route answers 500 instead of
 * hiding a real fault behind a friendly code.
 */
export async function probeRootFolderPath(path: string): Promise<void> {
  const stats = await statRootFolder(path);
  if (!stats.isDirectory()) {
    throw new RootFolderError(400, 'not_a_directory');
  }
  try {
    await access(path, constants.W_OK); // eslint-disable-line security/detect-non-literal-fs-filename -- the normalized root-folder path is user configuration; validating it is the point (issue #337)
  } catch {
    throw new RootFolderError(400, 'path_not_writable');
  }
}

/** stat() that follows symlinks — a symlinked media mount is a valid root folder. */
async function statRootFolder(path: string): Promise<Stats> {
  try {
    return await stat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- the normalized root-folder path is user configuration; validating it is the point (issue #337)
  } catch (error) {
    const errno = errnoCode(error);
    if (errno === 'EACCES' || errno === 'EPERM') {
      throw new RootFolderError(400, 'path_not_writable');
    }
    if (errno === 'ENOENT' || errno === 'ENOTDIR' || errno === 'ELOOP') {
      throw new RootFolderError(400, 'path_not_found');
    }
    throw error;
  }
}