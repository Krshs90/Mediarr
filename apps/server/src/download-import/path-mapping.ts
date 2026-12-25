import type { RemotePathMapping } from '@mediarr/shared';

/**
 * Remote path mapping resolution (#336): a download client reports torrent
 * paths as ITS container sees them; when the server mounts the same files
 * elsewhere, every path must be translated before any filesystem operation.
 * The longest configured client-path prefix that matches at a path-segment
 * boundary wins, so one client can map a broad directory and narrower
 * overrides inside it. Paths that match no mapping pass through unchanged
 * — a client without mappings imports exactly as it did before mappings
 * existed.
 *
 * Matching is exact and case-sensitive: the server and its download
 * clients run on Linux path semantics. Stored mappings are normalized on
 * write (absolute, no trailing separators — the service enforces it); the
 * stripping here is a defense against hand-edited rows.
 */
export function resolveClientPath(
  clientPath: string,
  mappings: readonly RemotePathMapping[],
): string {
  let best: { prefix: string; serverPath: string } | null = null;
  for (const mapping of mappings) {
    const prefix = stripTrailingSlashes(mapping.clientPath);
    if (prefix === '') {
      // '/' or empty: matches nothing — a root-only entry is not a mapping.
      continue;
    }
    const matches = clientPath === prefix || clientPath.startsWith(`${prefix}/`);
    if (!matches) {
      continue;
    }
    if (best === null || prefix.length > best.prefix.length) {
      best = { prefix, serverPath: stripTrailingSlashes(mapping.serverPath) };
    }
  }
  if (best === null) {
    return clientPath;
  }
  const resolved = best.serverPath + clientPath.slice(best.prefix.length);
  // A server path of '/' strips to nothing: the prefix itself is the root.
  return resolved === '' ? '/' : resolved;
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}