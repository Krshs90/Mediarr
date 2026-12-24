/**
 * One import attempt at a time (#281). The sweep and the manual retry run
 * in the same process and place files through the same per-target partial
 * name, so two overlapping attempts could publish a half-written copy.
 * Global rather than per torrent: different torrents can share a target.
 */
export interface ImportLock {
  /** The release function, or null while another attempt is running. */
  tryAcquire(): (() => void) | null;
}

export function createImportLock(): ImportLock {
  let holder: symbol | null = null;
  return {
    tryAcquire() {
      if (holder !== null) {
        return null;
      }
      const token = Symbol('import');
      holder = token;
      return () => {
        // A second release must not free a later holder's lock.
        if (holder === token) {
          holder = null;
        }
      };
    },
  };
}
