# Deployment

How the compose stack fits together, how to put it behind TLS, and what to
lock down. For day-two operations see
[backups & restore](/operations/backups) and
[upgrades & rollbacks](/operations/upgrades).

## Topology

```text
your users / devices
   │
   ▼  HTTPS
your reverse proxy (TLS termination)
   │
   ▼  http://host:MEDIARR_PORT
web container — nginx :80          ← the ONLY published port
   ├─ serves the React SPA (static Vite build, history fallback)
   └─ proxies /api/* → server:3001  (internal Docker network)
                         │
        ┌────────────────┴────────────────┐
        ▼                                 ▼
  postgres :5432                    redis :6379
  (volume: pgdata)                  (sessions, queues, caches)
```

| Component | Published to the host? | Notes |
|---|---|---|
| web (nginx) | yes — `${MEDIARR_PORT:-8080}:80` | Serves the SPA, proxies `/api`, adds `nosniff` / `X-Frame-Options: DENY` / `no-referrer` headers |
| server (API) | no | Internal `:3001` only; runs as a non-root `node` user |
| postgres | no | Postgres 18; the `pgdata` volume mounts `/var/lib/postgresql` so future major upgrades can use `pg_upgrade --link` |
| redis | no | Redis 8 |

The compose file mounts no media or download paths by default — if you use
download → import, wire a shared mount into the server container first
(next section), or map the client's paths in its settings (remote path
mappings, below).

## Media & download paths

Since download & import landed (M10), the server reads finished downloads
and writes library files into your root folders — so the server container
has to see both trees. The stock `compose.yml` mounts neither. Wire one up
before adding a download client, or imports fail late and far from the
cause (`io_error` at import time).

**One shared directory, the same path in every container.** Mount a single
host directory into the server *and* your download client container:

```yaml
# compose.yml — server service
    volumes:
      - ${MEDIARR_DATA_DIR:?set MEDIARR_DATA_DIR in .env}:/data
```

Keep downloads and root folders inside it — e.g. a host directory
`/srv/mediarr-data` holding `downloads/` and `media/`, mounted as `/data`
in both containers. Root folders in Mediarr are then saved as the
server-side paths the UI shows (`/data/media/tv`, …).

**Root folders are verified when you save them.** Mediarr checks that the
path exists and is writable from the server container, and rejects the save
otherwise (`path_not_found`, `not_a_directory`, `path_not_writable`, or
`path_unresponsive` when a disk or network share does not answer) — a
typo'd or unmounted path fails at save time instead of surfacing as a
failed import later. It never auto-creates a missing folder: inside a
container an auto-created directory would land in the writable layer and
vanish on the next rebuild, so wire the mount first, then save the root
folder.

**Your media server needs the media directory too.** Mediarr learns about
imported files by syncing your Plex or Jellyfin library, so that library
has to include the folder Mediarr imports into. Either add the shared
`media/` directory to a Plex/Jellyfin library, or set `MEDIARR_DATA_DIR` to
a parent directory that already contains your existing library. The media
server may see it at a different path; it only has to be the same files.
If it cannot see them, imports succeed but the items stay missing, and
auto-search can download them again.

**Why one shared mount:** the default import mode *hardlinks* each finished
download into its root folder — instant, no extra disk use, and seeding
continues from the original file. Hardlinks only work within a single
filesystem: when the server sees the download and the root folder on
different filesystems or through separate mounts, the import falls back to
copying (a cross-device `EXDEV` error), which is slow and briefly doubles
the download's disk use. Sharing one directory avoids the fallback.

**Why the same path:** Mediarr looks for a finished download at exactly the
path the client reports. If the client saves to `/downloads/…` and the
server has those files under `/data/downloads/…`, the import does not fall
back to copying — it fails with `io_error`.

**Cannot use the same path? Remote path mappings.** Every download client
carries *remote path mappings* in its settings (**Settings → Infrastructure
→ Download clients → the client's form**): ordered *client path → server
path* prefix pairs that Mediarr applies when it resolves a torrent's save
path, before touching the filesystem. The longest matching client path
wins, so a broad directory can be mapped and narrower overrides kept inside
it. Example: the client container reports
`/downloads/complete/Movie.Name.1080p` while the server sees those files
under `/data/torrents/complete/Movie.Name.1080p` — one `/downloads` →
`/data/torrents` mapping makes the import work. A client with no mappings
is assumed to share paths 1:1 with the server, exactly as before.

**Ownership:** the server runs as the unprivileged `node` user (UID 1000).
Create the host directory yourself and make it writable by that UID
(`mkdir -p /srv/mediarr-data && chown -R 1000:1000 /srv/mediarr-data`) —
Docker auto-creates a missing bind-mount source as a root-owned directory,
which the server cannot write into.

Run your download client with the same UID (1000). If it needs a different
one, run it with GID 1000 and a umask of `002`, and make `downloads/`
group-writable (`chmod g+w`), so that both can write there and the files the
client creates are group-writable too. The directory alone is not enough:
most Linux hosts (`fs.protected_hardlinks=1`) refuse to hardlink a file the
server neither owns nor can both read and write, and the import then
silently copies instead.

**To enable:** set `MEDIARR_DATA_DIR` in `.env`, then uncomment the
`volumes` block marked *optional* in the `server` service of `compose.yml`.
The container path (`/data` above) is a convention, not a requirement —
whatever you choose must be identical in the server and the download
client.

## Reverse proxy and TLS

Terminating TLS at your own proxy is the supported pattern. A minimal nginx
example:

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name mediarr.example.com;
    # ssl_certificate / ssl_certificate_key: your choice (e.g. certbot)

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

::: warning The Host header must survive every proxy hop.
The server enforces an Origin/Host CSRF guard: a request whose `Origin` does
not exactly equal its `Host` is rejected with `cross_origin_rejected`
(403). Proxies that rewrite `Host` — or a public URL that differs from what
the server sees — break every non-GET request. The bundled nginx config
already preserves `$http_host`; keep that behavior in front of it.
:::

Two more details worth knowing:

- **Set `TRUST_PROXY_HOPS=2` in `.env` when you add your own proxy.** The
  login rate limiter works per client IP, and the default of `1` counts only
  the bundled nginx, so every user would share your proxy's address and one
  person's failed logins could block everyone. Add one for each further proxy,
  but never go above the real number, or clients can forge their IP. Keep
  `MEDIARR_PORT` reachable only through your proxy for the same reason. See
  the [configuration reference](/configuration#reverse-proxies).
- No WebSocket configuration is needed — the UI talks plain REST.

## Hardening checklist

- [ ] **Never expose Mediarr directly to the internet.** This is a design
      assumption, not a suggestion: run it on a trusted network behind a VPN,
      or behind a reverse proxy with TLS and access control. See
      [SECURITY.md](https://github.com/brandenk514/Mediarr/blob/main/SECURITY.md).
- [ ] Strong `POSTGRES_PASSWORD` and `ADMIN_PASSWORD`; change the admin
      password after first boot (changing it invalidates that user's other
      sessions).
- [ ] Treat `CREDENTIAL_KEY` as a secret: 64 hex characters from
      `openssl rand -hex 32`, out of version control, backed up separately —
      losing it means re-entering every media-server credential.
- [ ] Schedule and periodically test backups:
      [backups & restore](/operations/backups).
- [ ] Decide deliberately whether to track `latest` or pin
      `MEDIARR_VERSION`; upgrades are covered in
      [upgrades & rollbacks](/operations/upgrades).
- [ ] Monitor with the public health endpoint: `GET /api/v1/health` answers
      `{ status, version, uptimeSeconds, checks: { database, redis } }` and
      returns 503 when degraded. It is unauthenticated by design and
      excluded from access logs — but it does expose your version and
      uptime, so gate it at the proxy if that matters to you.

## Resource notes

The stack is small — two application containers plus Postgres and Redis, no
GPU, no transcoding (playback is your media servers' job; Mediarr is the
management plane). A modest VPS or NAS handles it comfortably; the resource
heaviness belongs to Plex/Jellyfin, not here.

To build from source instead of pulling published images:
`docker compose up -d --build`.

## Which version am I running?

`GET /api/v1/health` (the `version` field) and Settings → General → About
report it.
Release images bake in the release they were built from; source/local builds
report `dev` unless `MEDIARR_VERSION` is set.