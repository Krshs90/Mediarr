# Mediarr

A self-hosted media management suite for **TV, movies, music, books, and games** — one modular app instead of five, backed by Postgres and Redis, with a UI in the spirit of [Seerr](https://github.com/seerr-team/seerr).

> **This project is AI-assisted.** Code, tests, and docs are produced with AI tooling under human review. Every change passes the same automated gates (lint, types, tests, security audit) regardless of who wrote it.

## Status

Early alpha. The platform foundation, media-server integration, indexers, download clients with automatic search and import, and the TV, Movies, Music, and Books modules are in place. The games, audiobooks, podcasts, and subtitles modules are still to come. See [Releases](https://github.com/brandenk514/Mediarr/releases) for the current version; Docker images are published to [GHCR](https://github.com/brandenk514/Mediarr/pkgs). Milestones are tracked on [GitHub](https://github.com/brandenk514/Mediarr/milestones):

| Milestone | Scope | Parity goal | Status |
|---|---|---|---|
| M1 | Platform foundation: monorepo, CI gates, Docker, auth, module system | — | complete (v0.1.0) |
| M2 | Plex & Jellyfin integration | — | complete (v0.1.0) |
| M3 | TV module | [Sonarr](https://github.com/Sonarr/Sonarr) | complete (v0.2.0) |
| M4 | Indexer management: Torznab/Newznab sources and search | [Prowlarr](https://github.com/Prowlarr/Prowlarr) | complete (v0.3.0) |
| M5 | Movies module | [Radarr](https://github.com/Radarr/Radarr) | complete (v0.4.0) |
| M6 | Music module | [Lidarr](https://github.com/Lidarr/Lidarr) | complete (v0.5.0) |
| M7 | Books module | [Readarr](https://github.com/Readarr/Readarr) | complete (v0.7.0) |
| M8 | Games module research: ROM-library scope and metadata/art source decisions | [RomM](https://github.com/rommapp/romm) | complete (research → M15) |
| M9 | Docs, security & release | — | complete (v0.8.0) |
| M10 | Download clients (Transmission, qBittorrent) and library import | — | complete (v0.8.0) |
| M11 | Audiobooks module | [Audiobookshelf](https://github.com/advplyr/audiobookshelf) | planned |
| M12 | Podcasts module | [Audiobookshelf](https://github.com/advplyr/audiobookshelf) | planned |
| M13 | Subtitles module | [Bazarr](https://github.com/morpheus65535/bazarr) | planned |
| M14 | Post-release follow-ups | — | complete (v0.8.1) |
| M15 | Games module build: ROM library, directory scan + match | [RomM](https://github.com/rommapp/romm) | planned |
| M16 | Agent access: API tokens and an MCP server | — | in progress |
| M17 | Built-in public indexers, no Jackett or Prowlarr needed | — | complete (v0.9.0) |
| M18 | Library statistics dashboard | — | in progress |
| M19 | System & infrastructure statistics | — | planned |
| M20 | Discover module: browse and request new titles | [Seerr](https://github.com/seerr-team/seerr) | planned |

Between milestones, the v0.9.x point releases collect bug fixes, accessibility and mobile work, and code cleanup. Each has its own milestone on GitHub.

## Stack

- **Backend:** TypeScript, Node.js, Express 5 — `apps/server`
- **Frontend:** React + Vite + Tailwind — `apps/web`
- **Database:** PostgreSQL via Drizzle ORM — `packages/db`
- **Queue/cache:** Redis via BullMQ — `packages/queue`
- **Modules:** TV, Movies, Music, and Books implement [`@mediarr/module-api`](packages/module-api) — `modules/*`

## Quick start (Docker)

**Mediarr is not designed to be exposed directly to the internet.** Put it behind a reverse proxy with TLS (and a VPN if you can) — see [Security](#security) below.

```bash
cp .env.example .env
# Fill in every blank value in .env:
#   POSTGRES_PASSWORD, ADMIN_PASSWORD  — pick strong passwords
#   CREDENTIAL_KEY                     — generate with: openssl rand -hex 32
docker compose pull
docker compose up -d
```

Open http://localhost:8080 (or your `MEDIARR_PORT`) and sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

To run a build from source instead of the published images, use `docker compose up -d --build`. To pin a specific release, set `MEDIARR_VERSION` in `.env` (e.g. `0.7.0`).

Upgrading to a new release applies database migrations automatically on boot; rolling back means restoring your pre-upgrade backup — see [RELEASE.md](RELEASE.md) for the full upgrade/rollback expectations.

## Development

Requirements: Node.js ≥ 24, Docker (for Postgres/Redis).

```bash
npm ci
bash scripts/install-hooks.sh        # one-time: pre-push runs all CI gates

# Start just the data stores
docker compose up -d postgres redis

# Run the API and web app
ADMIN_USERNAME=admin ADMIN_PASSWORD=dev-password-only npm run dev:server
npm run dev:web                       # http://localhost:5173, proxies /api to :3001
```

Every gate, locally, in one pass:

```bash
npm run preflight   # lint → build → typecheck → test → prod-dependency audit
```

## Configuration

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `NODE_ENV` | no | `development` | `production` enables secure cookies |
| `PORT` | no | `3001` | API listen port |
| `DATABASE_URL` | yes (compose sets it) | `postgres://mediarr:mediarr@localhost:5432/mediarr` | Postgres connection |
| `REDIS_URL` | yes (compose sets it) | `redis://localhost:6379` | Redis connection |
| `LOG_LEVEL` | no | `info` | pino log level |
| `TRUST_PROXY_HOPS` | no | `1` | Number of reverse proxies in front of the server, counting the bundled nginx; set `2` behind your own TLS proxy. Must match the real number: see [Reverse proxy and TLS](docs/operations/deployment.md#reverse-proxy-and-tls) |
| `LOGIN_RATE_LIMIT_MAX` | no | `10` | Max login attempts per IP *and* per username |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | no | `900` | Rate-limit window length |
| `LOGIN_LOCKOUT_BASE_SECONDS` | no | `60` | Initial username lockout once the limit is exceeded |
| `LOGIN_LOCKOUT_MAX_SECONDS` | no | `3600` | Cap for the escalating lockout (doubles per extra attempt) |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | first boot | — | Creates the initial admin when no users exist |
| `CREDENTIAL_KEY` | yes (compose) | — | 64-hex-char (32-byte) key encrypting stored media-server credentials |
| `TMDB_API_KEY` | no | — | TMDB API key (v3 key or v4 read token) for TV and movie metadata lookups; metadata routes stay disabled without it |

From `1.0.0` the variables above are a stability promise — names, meanings,
and defaults stop changing within a major version. See the
[stability contract](RELEASE.md#stability-contract).

## Documentation

Full documentation lives at **[brandenk514.github.io/Mediarr](https://brandenk514.github.io/Mediarr/)** — architecture, configuration reference, per-module guides, backups, and upgrades. CI rebuilds and republishes the site on every release; the README stays the front door.

## Security

Found a vulnerability? **Do not open a public issue.** See [SECURITY.md](SECURITY.md) for private reporting.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Work happens on branches + PRs; `main` is gated by CI.

## License

[GPL-3.0-only](LICENSE)