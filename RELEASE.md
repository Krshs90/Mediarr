# Releases: what "stable" actually promises

Mediarr is pre-1.0: until a 1.0 ships, every release can change anything. This
document is the standard the project is moving to, so that "stable" means
something before anyone depends on it.

Semantic versioning (semver) is `MAJOR.MINOR.PATCH`:

- **PATCH** (`1.0.0` → `1.0.1`): bug fixes only. Always safe to take.
- **MINOR** (`1.0.1` → `1.1.0`): new features, nothing existing breaks.
- **MAJOR** (`1.1.0` → `2.0.0`): something breaks, and you need to read the
  notes before upgrading.

## Stability contract

The semver rules above only mean something if "breaks" is defined. This is
that definition — the compatibility promise Mediarr makes **from `1.0.0`
onward**. Until then the pre-1.0 policy applies: every release can change
anything.

From 1.0, the surfaces below do not break within a major version. Breaking
one requires a MAJOR release, and the release notes must say what changed
and how to migrate. Additive changes — new endpoints, new optional
variables, new DTO fields, new error codes — are MINOR and need no special
treatment.

### Public API

- The `/api/v1` prefix is stable. Existing route paths keep answering at
  the same URL; new routes may be added under any existing prefix.
- Wire shapes are the zod DTOs exported from `@mediarr/shared`
  (`packages/shared/src/api.ts`). Existing fields keep their name, type,
  and meaning across MINOR releases; new fields may be added. Renaming,
  removing, or reinterpreting a field is a MAJOR change.
- Errors answer `{ "error": "<reason_code>" }` with a static reason code.
  The envelope is stable; reason codes are only added, never repurposed.
- The session contract is stable: the `mediarr_session` cookie (httpOnly,
  7-day TTL) and the `admin`/`user` role model. So is the response shape
  of `GET /api/v1/health`.
- New media types arrive as modules mounted at `/api/v1/modules/:id`
  implementing `@mediarr/module-api`; module ids and the descriptor shape
  are part of the contract.

### Configuration and environment

- Every environment variable documented in the README configuration table
  keeps its name, meaning, and default: `NODE_ENV`, `PORT`, `DATABASE_URL`,
  `REDIS_URL`, `LOG_LEVEL`, `TRUST_PROXY_HOPS`, the four `LOGIN_*`
  throttling variables, `ADMIN_USERNAME`/`ADMIN_PASSWORD`, `CREDENTIAL_KEY`
  (64-hex-char), and `TMDB_API_KEY`. Renaming, removing, or changing the
  default of an existing variable is a MAJOR change; new variables are always optional
  and arrive in MINOR releases.
- `MEDIARR_VERSION` pins the image tag in `.env` (default `latest`);
  release images bake in the tag they were built from, and the health
  endpoint reports it.
- The compose deployment contract is part of the promise: the required and
  optional `.env` variables, the GHCR image names
  (`ghcr.io/brandenk514/mediarr-server` and `ghcr.io/brandenk514/mediarr-web`),
  and the Postgres 18 / Redis 8 minimums.

### Database upgrades

- The startup migration described in the next section is the only supported
  upgrade mechanism, and CI's `upgrade-path` job exercises it on every pull
  request — the promise is built on tested reality, not hope.
- MINOR upgrades never drop or rename existing user data. Added tables and
  columns are routine; drops and renames require a MAJOR release and an
  entry in the release notes.
- Migrations stay forward-only; rolling back is a restore, not a migration.

### What is not promised

- Internals: the non-DTO exports of `packages/*`, queue job names, Postgres
  table and column names, and the Redis key layout are implementation
  details and can change in any release.
- The web UI's markup, routes, and behavior. The UI ships with the server
  at the same version; it is not an API.

## Upgrades & rollbacks

**Upgrading** means pulling a newer release image (`docker compose pull &&
docker compose up -d`). On boot the server applies pending Drizzle migrations
before it serves traffic — that startup migration is the only supported
upgrade mechanism.

**Migrations are forward-only.** Drizzle Kit does not generate down
migrations, so there is no automatic way back. Rolling back an upgrade is a
restore, not a migration:

1. Stop the stack (`docker compose down`).
2. Restore the Postgres backup you took *before* upgrading (`pg_dump` /
   `pg_restore`).
3. Start the previous image again — set `MEDIARR_VERSION` in `.env` to the
   previous release and `docker compose up -d`.

Running an older build against a migrated database is unsupported: the schema
can contain tables and columns the older code has never seen. Take the
backup first — it is the rollback.

**The upgrade path is tested, not assumed.** On every pull request, CI's
`upgrade-path` job builds the latest release tag's schema with that tag's own
migrator, upgrades it with the current code, and boots the server against the
result: the health endpoint, an admin login round-trip through the migrated
schema, and the migration journal are all checked (issue #55).

## Verifying a release

Release images are multi-arch manifest lists (`linux/amd64` + `linux/arm64`)
built by CI from the exact tagged commit — whose check runs must all be green
before anything is published — and signed keylessly with
[cosign](https://github.com/sigstore/cosign): the signing certificate binds
this repository, the release workflow, and the tag, and the signature is
recorded in the [Rekor transparency log](https://rekor.sigstore.dev). Each
image also carries an SBOM attestation (SPDX-JSON, generated from the image
with [syft](https://github.com/anchore/syft)); the SBOMs are attached to the
GitHub Release as readable files.

Install cosign (`brew install cosign`, or see the
[sigstore installation docs](https://docs.sigstore.dev/cosign/installation/)),
then verify a release — swapping the version and image for the one you
pulled:

```bash
VERSION=0.8.0
IMAGE=ghcr.io/brandenk514/mediarr-server

# The signature: built by THIS repo's release workflow, from THIS tag,
# logged in Rekor.
cosign verify "$IMAGE:$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/brandenk514/Mediarr/.github/workflows/release.yml@refs/tags/v0.8.0$'

# The SBOM attestation (same identity checks; the payload decodes to the
# SPDX document).
cosign verify-attestation --type spdxjson "$IMAGE:$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/brandenk514/Mediarr/.github/workflows/release.yml@refs/tags/v0.8.0$'
```

The same commands apply to `mediarr-web`. `docker buildx imagetools inspect
<image>` shows the per-platform manifests behind the list.
