# Configuration reference

Mediarr is configured entirely through environment variables. There are two
layers:

1. **Application variables** — read and validated by the server at startup
   (`apps/server/src/config.ts`, zod schema). An invalid value fails the
   boot immediately with a deliberately static error message: validation
   errors derived from env values can carry secrets (connection strings,
   credentials) into logs, so the message never echoes them.
2. **Compose-level variables** — consumed by `compose.yml` itself to build
   the application's environment and pick image versions. These never reach
   the server process directly.

The source of truth for layer 1 is `apps/server/src/config.ts`; this page
mirrors it for humans.

## Application variables

### Server

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `NODE_ENV` | no | `development` | `production` enables secure cookies. |
| `PORT` | no | `3001` | API listen port. The compose stack does not publish it — nginx in the web container proxies `/api` to it. |
| `LOG_LEVEL` | no | `info` | pino level: `fatal`, `error`, `warn`, `info`, `debug`, `trace`. Request logs redact the `cookie` and `authorization` headers, so session tokens never reach your log aggregator. |

### Reverse proxies

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `TRUST_PROXY_HOPS` | no | `1` | Number of reverse proxies in front of the server, counting the bundled nginx (minimum 1). Login throttling uses it to find each client's IP. |

Set it to the real number of proxies: `1` for the compose stack alone, `2`
with your own TLS proxy in front.

- **Too low:** everyone appears to come from your proxy's address, so ten
  failed logins by anyone block logins for all users until the window ends.
- **Too high:** clients can forge their IP through `X-Forwarded-For` and dodge
  the per-IP login limit. The same applies to anyone who can reach
  `MEDIARR_PORT` directly instead of going through your proxy.

### Database and cache

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | `postgres://mediarr:mediarr@localhost:5432/mediarr` | Postgres connection string. Compose builds it from `POSTGRES_PASSWORD`. |
| `REDIS_URL` | yes | `redis://localhost:6379` | Redis connection string — sessions, job queues, and caches. Compose points it at the Redis service. |

### Login throttling

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `LOGIN_RATE_LIMIT_MAX` | no | `10` | Max login attempts per IP **and** per username within the window. |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | no | `900` | Rate-limit window length (minimum 10). |
| `LOGIN_LOCKOUT_BASE_SECONDS` | no | `60` | Initial username lockout once the limit is exceeded. |
| `LOGIN_LOCKOUT_MAX_SECONDS` | no | `3600` | Cap for the escalating lockout — it doubles with each extra attempt. |

### Admin bootstrap and credentials

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `ADMIN_USERNAME` | first boot | `admin` (compose default) | Creates the initial admin when no users exist. 3–64 characters. |
| `ADMIN_PASSWORD` | first boot | — | The initial admin's password. 8–1024 characters; compose refuses to start without it. |
| `CREDENTIAL_KEY` | for media servers | — | 64-hex-char (32-byte) key — generate with `openssl rand -hex 32`. AES-256-GCM encryption of stored media-server credentials. Compose refuses to start without it. |
| `TMDB_API_KEY` | no | — | TMDB API key (v3 key or v4 read token) for TV and movie metadata lookups. An empty value counts as unset. Without it, the metadata routes answer `provider_not_configured`. |

## Compose-level variables

These live in `.env` next to `compose.yml` and are consumed by Docker
Compose, not by the server process.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `POSTGRES_PASSWORD` | yes | — | Password for the `mediarr` Postgres user. Compose fails fast when it is unset. |
| `MEDIARR_PORT` | no | `8080` | Host port publishing the web UI (nginx serving the SPA and proxying `/api`). |
| `MEDIARR_VERSION` | no | `latest` | The GHCR image tag to run. Release image tags carry **no `v` prefix** (`0.7.0`, not `v0.7.0`). Release images bake in the version they were built from, and `GET /api/v1/health` reports it. |
| `MEDIARR_DATA_DIR` | for download → import | — | Shared host directory for downloads + media. Set it and uncomment the optional `volumes` block in `compose.yml` to mount it at `/data` in the server container; mount the same directory into your download client at the same path so hardlink import works. Must be writable by the container's `node` user (UID 1000). See the [deployment guide](/operations/deployment). |

## Validation behavior

- Every application variable is validated once, at startup — a bad value is
  a fast, loud boot failure rather than a runtime surprise.
- `CREDENTIAL_KEY` must match `^[0-9a-fA-F]{64}$`; anything else is
  rejected with a message that includes the fix (`openssl rand -hex 32`).
- Changing `CREDENTIAL_KEY` after credentials are stored makes the old
  ciphertext undecryptable — rotate it only together with re-entering
  credentials.

## Stability promise

From `1.0.0`, every variable documented here keeps its **name, meaning, and
default** within a major version; new variables are always optional and
arrive in MINOR releases. Renaming or removing an existing variable is a
MAJOR change. Until 1.0 the pre-release policy applies — see the
[stability contract](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md#stability-contract)
in `RELEASE.md`.