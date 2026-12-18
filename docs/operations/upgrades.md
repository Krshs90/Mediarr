# Upgrades & rollbacks

The full release standard — semver semantics, the stability contract, image
signing — lives in [RELEASE.md](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md)
in the repository. This page is the operator's procedure.

## Before you upgrade

**Take a backup.** Migrations are forward-only, so your backup *is* your
rollback — see [backups & restore](/operations/backups).

```bash
docker compose exec -T postgres pg_dump -U mediarr mediarr > "mediarr-backup-$(date +%Y%m%d).sql"
```

## Upgrading

```bash
docker compose pull
docker compose up -d
```

On boot the server applies pending Drizzle migrations **before it serves
traffic**. That startup migration is the only supported upgrade mechanism —
there is no separate `migrate` step to run.

The upgrade path is tested, not assumed: CI's `upgrade-path` job builds the
latest release tag's schema with that tag's own migrator on every pull
request, upgrades it with the current code, boots the server against the
result, and verifies the health endpoint, an admin login round-trip, and the
migration journal.

## Pinning versions

`MEDIARR_VERSION` in `.env` pins the image tag the stack runs (default:
`latest`). Image tags carry no `v` prefix — release `v0.7.0` is image tag
`0.7.0`. Pinning lets you stage an upgrade across hosts instead of moving
everything at once:

```bash
# .env
MEDIARR_VERSION=0.7.0
```

## Rolling back

Migrations never run backwards. Rolling back an upgrade is a **restore, not
a migration**:

1. Stop the stack: `docker compose down`
2. Restore the Postgres backup you took *before* upgrading (`psql` / `pg_restore` — see [backups & restore](/operations/backups#restore)).
3. Start the previous image again — set `MEDIARR_VERSION` in `.env` to the previous release and `docker compose up -d`.

::: warning
Running an older build against an already-migrated database is **unsupported**:
the schema can contain tables and columns the older code has never seen.
Always restore the pre-upgrade dump together with the older image.
:::

## What upgrades promise (from 1.0)

- MINOR upgrades never drop or rename existing user data — added tables and
  columns are routine; drops and renames require a MAJOR release and an
  entry in the release notes.
- The configuration surface (variable names, meanings, defaults), the
  `/api/v1` wire shapes, the session cookie contract, and the compose
  deployment contract are inventoried in the
  [stability contract](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md#stability-contract).
- Until 1.0, every release can change anything — read the release notes.

## Verifying what you pulled

Release images are multi-arch manifest lists signed keylessly with cosign,
with an SPDX SBOM attached to each GitHub Release. The exact third-party
`cosign verify` commands are in
[RELEASE.md → Verifying a release](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md#verifying-a-release).