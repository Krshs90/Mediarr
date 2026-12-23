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

The compose file never mounts your media library — the media files stay
with Plex/Jellyfin, exactly where they are today.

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