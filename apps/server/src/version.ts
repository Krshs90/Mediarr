import { readFileSync } from 'node:fs';

function packageVersion(): string | undefined {
  try {
    const pkg = JSON.parse(
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads this package's own manifest for the version fallback
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    return pkg.version;
  } catch {
    return undefined;
  }
}

// Release images bake the pushed tag in at build time (the MEDIARR_VERSION
// build arg, see Dockerfile.server); local and dev runs fall back to the
// package version, and 'dev' is the last resort — so the health endpoint
// and startup log report the release the code was built from instead of a
// hardcoded constant that goes stale at every release (issue #83).
export const SERVER_VERSION =
  process.env.MEDIARR_VERSION?.trim() || packageVersion() || 'dev';