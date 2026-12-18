# Getting started

Mediarr manages your TV, movie, music, and book library — metadata, quality
profiles, missing-item tracking — alongside the media servers (Plex or
Jellyfin) that actually serve playback. This page gets a fresh instance
running; the [module guides](/modules/tv) cover what each media type does
once it is up.

## Requirements

- A Linux host (bare metal, VM, or NAS) on **amd64 or arm64** — release
  images are multi-arch manifest lists.
- **Docker Engine** with the Compose plugin.
- Strong passwords for the admin account and Postgres.

Node.js ≥ 24 is only needed to run from source (see
[Development](#development) below).

## 1. Get the compose file

```bash
git clone https://github.com/brandenk514/Mediarr.git
cd Mediarr
```

Only `compose.yml` and `.env.example` are needed at runtime — copying those
two files into an empty directory works just as well as a clone.

## 2. Create your `.env`

```bash
cp .env.example .env
```

Fill in every value the compose file requires:

| Variable | What to put |
|---|---|
| `POSTGRES_PASSWORD` | Any strong password for the `mediarr` Postgres user. |
| `ADMIN_PASSWORD` | The first admin's password (minimum 8 characters). |
| `CREDENTIAL_KEY` | Generate with `openssl rand -hex 32` — 64 hex characters. Encrypts stored media-server credentials. |
| `TMDB_API_KEY` | Optional but recommended: enables TV and movie metadata lookups. A v3 API key or a v4 read token both work. |
| `MEDIARR_PORT` | Optional; defaults to `8080`. |

The full variable reference — including the login-throttling and logging
knobs — lives on the [configuration](/configuration) page.

::: warning
`CREDENTIAL_KEY` is the only key that protects your stored media-server
credentials. Lose it and those credentials must be re-entered; back it up
with your [.env backup](/operations/backups#what-lives-where).
:::

## 3. Start the stack

```bash
docker compose pull
docker compose up -d
```

The server applies database migrations automatically on first boot and
creates the admin account from `ADMIN_USERNAME` / `ADMIN_PASSWORD` when no
users exist yet.

## 4. Sign in

Open **`http://localhost:8080`** (or your `MEDIARR_PORT`) and sign in with
`ADMIN_USERNAME` / `ADMIN_PASSWORD`.

The admin account is created on **first boot only**. If you ever need to
recover access, the users table in Postgres is the source of truth — see
[backups & restore](/operations/backups).

## 5. First steps

1. **Connect your media server.** Mediarr integrates with Plex and Jellyfin:
   register the server so its libraries sync into Mediarr, which is what the
   media-type modules import from. See the
   [architecture overview](/architecture#media-server-integration) for how
   the pieces fit.
2. **Add metadata.** With `TMDB_API_KEY` set, TV and movie metadata lookups
   work; without it those routes answer `provider_not_configured`.
3. **Put it behind TLS.** Mediarr is *not* designed to be exposed directly
   to the internet — run it behind a reverse proxy on a trusted network.
   See [deployment](/operations/deployment).
4. **Take a backup.** Before anything else, back up Postgres and your
   `.env`: [backups & restore](/operations/backups).

## Pinning a version

Release images are tagged **without** the `v` prefix (`0.7.0`, not `v0.7.0`).
By default `compose.yml` runs `latest`; to pin a specific release, set it in
`.env`:

```bash
MEDIARR_VERSION=0.7.0
```

Upgrading and rolling back are covered on the
[upgrades & rollbacks](/operations/upgrades) page.

## Development

To run from source instead of the published images:

```bash
npm ci
bash scripts/install-hooks.sh        # one-time: pre-push runs all CI gates
docker compose up -d postgres redis  # just the data stores
ADMIN_USERNAME=admin ADMIN_PASSWORD=dev-password-only npm run dev:server
npm run dev:web                      # http://localhost:5173, proxies /api to :3001
```

`npm run preflight` runs every gate locally in one pass (lint → build →
typecheck → test → production-dependency audit). Contribution workflow lives
in [CONTRIBUTING.md](https://github.com/brandenk514/Mediarr/blob/main/CONTRIBUTING.md).

## Where to go next

- [Configuration reference](/configuration) — every variable, its default, and what it does.
- [Module guides](/modules/tv) — TV, movies, music, and books in detail.
- [Operations](/operations/deployment) — deployment hardening, backups, upgrades.
- [Security policy](https://github.com/brandenk514/Mediarr/blob/main/SECURITY.md) — private vulnerability reporting.