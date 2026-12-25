import { constants, type Stats } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { errnoCode } from '../download-import/fsops.js';
import { RootFolderError, type RootFolderProbe } from './service.js';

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
    // Creating an entry in a directory takes search (x) as well as write.
    await access(path, constants.W_OK | constants.X_OK); // eslint-disable-line security/detect-non-literal-fs-filename -- the normalized root-folder path is user configuration; validating it is the point (issue #337)
  } catch {
    throw new RootFolderError(400, 'path_not_writable');
  }
}

/** Long enough for a sleeping disk to spin up, well inside nginx's 60 s. */
const PROBE_TIMEOUT_MS = 15_000;
/** Stuck checks tolerated at once; libuv has four filesystem threads by default. */
const MAX_STUCK_PROBES = 2;

/**
 * Bounds a probe in time and in threads. A filesystem call on a dead network
 * mount cannot be cancelled and holds a libuv thread until the mount answers,
 * so the caller gets `path_unresponsive` after the timeout, a retry joins the
 * check already running for that path, and new paths are refused while
 * MAX_STUCK_PROBES checks are stuck — repeated saves must not starve the rest
 * of the server of threads.
 */
export function createBoundedProbe(
  probe: RootFolderProbe,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): RootFolderProbe {
  const running = new Map<string, Promise<void>>();
  const stuck = new Set<string>();

  function start(path: string): Promise<void> {
    const check = probe(path).finally(() => {
      running.delete(path);
      stuck.delete(path);
    });
    running.set(path, check);
    return check;
  }

  return async (path) => {
    let check = running.get(path);
    if (check === undefined) {
      if (stuck.size >= MAX_STUCK_PROBES) {
        throw new RootFolderError(503, 'path_unresponsive');
      }
      check = start(path);
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        stuck.add(path);
        reject(new RootFolderError(503, 'path_unresponsive'));
      }, timeoutMs);
    });
    try {
      await Promise.race([check, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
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