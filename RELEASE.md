# Releases: what "stable" actually promises

Mediarr is pre-1.0: until a 1.0 ships, every release can change anything. This
document is the standard the project is moving to, so that "stable" means
something before anyone depends on it.

Semantic versioning (semver) is `MAJOR.MINOR.PATCH`:

- **PATCH** (`1.0.0` → `1.0.1`): bug fixes only. Always safe to take.
- **MINOR** (`1.0.1` → `1.1.0`): new features, nothing existing breaks.
- **MAJOR** (`1.1.0` → `2.0.0`): something breaks, and you need to read the
  notes before upgrading.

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
