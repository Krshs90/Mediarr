# Architecture overview

Mediarr is one modular application: a single Express API server, a single
React SPA, one Postgres, and one Redis — with each media type implemented as
a **module** that plugs into the same contract. This page explains how the
pieces fit together; the [operations pages](/operations/deployment) cover
running it in production.

## At a glance

- **One app instead of five.** TV, movies, music, and books are modules
  (`modules/*`) implementing a shared module API — not separate services.
  New media types (games, audiobooks, podcasts, subtitles) arrive the same
  way.
- **Postgres is the source of truth.** Users, libraries, metadata, settings,
  and encrypted media-server credentials live there; the schema is
  migration-versioned and migrations run on server startup.
- **Redis holds runtime state.** Login sessions, BullMQ job queues, and
  caches — everything rebuildable, nothing durable.
- **The web container is the only public entry point.** nginx serves the SPA
  and proxies `/api` to the server; the server, Postgres, and Redis stay on
  the internal Docker network.

## Monorepo map

| Workspace | Role |
|---|---|
| `apps/server` | Express 5 API: auth, sessions, media servers, libraries, indexers, module registry, queue worker, startup migrations |
| `apps/web` | React + Vite + Tailwind SPA (Seerr-style dark shell), built to static files and served by nginx |
| `packages/shared` | Zod schemas + DTOs shared by server and web — the wire contract |
| `packages/db` | Drizzle ORM schema, client, and migrations |
| `packages/module-api` | The `MediarrModule` contract every media module implements |
| `packages/queue` | BullMQ queue/worker wrappers + Redis URL parsing |
| `modules/tv` … `modules/books` | The four media modules: TV, movies, music, books |
| `docs` | This documentation site (VitePress) |

The root `npm run build` encodes the dependency order: shared → db →
module-api → queue → modules → server → web.

## The module system

Every media type implements `MediarrModule` from `@mediarr/module-api`:

- a **descriptor** — a stable machine `id` (`tv`, `movies`, `music`,
  `books`), a display `name`, and a `description`;
- `createRouter(ctx)` — returns the module's Express router;
- an optional `onStartup(ctx)` hook, awaited at boot.

The server mounts each module router at **`/api/v1/modules/:id`** behind
authentication, and `GET /api/v1/modules` lists the registered modules
(descriptors + mount paths). Module data is user-scoped content: nothing
under `/modules` is public.

The `ctx` a module receives carries the Drizzle `db`, a minimal `logger`, an
`enqueueJob` function for queue work, and — when indexers are configured —
`indexerSearch` for release search. A new media type is a new workspace
implementing this contract; the server discovers and mounts it at startup.

## API namespaces

Every route under `/api/v1` sits in one of three tiers (normalized pre-1.0
in issue #205, from the settings/API structure decision in #117):

| Tier | Path | What lives there | Access |
|---|---|---|---|
| Global infrastructure | `/api/v1/<resource>` | `health` (public), `auth`, `users`, `media-servers`, `libraries`, `indexers`, `root-folders` | mixed — health is public; the rest are admin-only |
| Module configuration | `/api/v1/<module>/…` | naming, quality-profile management and assignment, monitored toggles, import / refresh / regrade triggers — e.g. `/api/v1/tv/naming`, `/api/v1/movies/quality-profiles` | admin-only |
| Module content | `/api/v1/modules/<id>/…` | user-facing reads: libraries, metadata lookups, release search | any signed-in user |

The tier split follows a **"two-or-more modules" rule**: a resource or
setting needed by two or more modules — or by none — is **global**
infrastructure at the top level; something belonging to exactly one module
lives under that module's prefix. Quality profiles follow the same split:
profile *management* is module-scoped CRUD
(`/api/v1/<module>/quality-profiles`), while per-item *assignment* stays on
the module prefix next to the entity it assigns to — a profile to a series,
movie, artist, or author.

The old flat paths from before the normalization (`/api/v1/quality-profiles`,
`/api/v1/movie-quality-profiles`, …) now 404 — Mediarr is pre-1.0, which is
what makes the breaking URL change acceptable.

## Settings architecture

Admin configuration lives in one **tabbed settings area** at `/settings`
(Sonarr/Radarr-like; decision #117, UI split #206) instead of scattered
across module pages:

| Tab | Contents |
|---|---|
| **General** | account (change password), module visibility (#166) and About (version, API prefix) |
| **Infrastructure** | media servers, libraries, root folders, indexers, download clients, download import |
| **Users** | user management |
| **One tab per module** | quality profiles and naming format — plus a series-attribution opt-in on the TV tab |

Tabs are deep-linkable (`/settings/tv` and friends). The module tabs derive
from the server module registry intersected with the web's
`SETTINGS_MODULE_IDS` list, so a registered module without web settings gets
no tab. Non-admins see every tab; each admin-only section shows its
"Only admins can…" message inside.

Module visibility (#166) is a **global setting**: the hidden-module list
lives under the `modules.hidden` settings key and is served by
`/api/v1/modules/visibility` — readable by any signed-in user (the web
renders its navigation, dashboard cards and module tabs from it),
admin-only to write. Hiding is presentational: direct URLs, module APIs and
background jobs keep working for hidden modules, and the registry listing
stays unfiltered so an admin can always un-hide.

The global-vs-module split mirrors the API rule: settings used by
two-or-more modules are **global** (Infrastructure tab, top-level routes);
settings belonging to one module live on that module's tab and under
`/api/v1/<module>/`.

Two storage patterns back all of it:

- **One generic `settings` table** (key + jsonb value) with **dot-namespaced
  keys** — `<module>.<setting>`, e.g. `tv.episode-naming-format`,
  `movies.naming-format`, `tv.filename-series-attribution`, `modules.hidden`.
  A new module setting adds a key, never a new table.
- **One shared `quality_profiles` table** with a `module` discriminator and
  `unique(module, name)` — the four modules share the profile *shape*, not
  four tables. Each module's seeded default ("Any") is deletion-protected
  and is the fallback whenever an assignment is missing.

Both are built as **one implementation parameterized per module**, never
per-module copies: on the server, a shared store/service/route factory
(`apps/server/src/quality-profiles`) driven by per-module definitions
(`modules.ts`); on the web, one generic profile manager and naming manager
driven by `apps/web/src/pages/settings/module-config.ts`. A new media type
(M11 audiobooks, M12 podcasts, M13 subtitles) adds a definition to each
side — not another copy of the code.

## Request path

```text
browser
  → your reverse proxy (TLS termination — see deployment)
  → web container: nginx :80  (published as MEDIARR_PORT, default 8080)
      ├─ static SPA (Vite build, history fallback)
      └─ /api/*  →  server:3001   (Host preserved — the CSRF guard needs it)
  → server: Express 5
      ├─ helmet security headers
      ├─ Origin/Host CSRF guard (all non-GET methods)
      ├─ request logging with cookie/authorization redaction
      ├─ zod-validated JSON bodies (1 MB cap)
      └─ /api/v1 routes: health (public), global infrastructure
         (auth, users, media-servers, libraries, indexers, root-folders),
         /<module>/ config surfaces, modules/:id module content
  → Postgres (Drizzle ORM)  +  Redis (sessions, BullMQ)
```

Everything lives under `/api/v1`; health is the only public endpoint — the
rest require a session, and most require admin. New routes follow the
[API namespace](#api-namespaces) tiers. Errors answer a
stable envelope — `{ "error": "<reason_code>" }` with a static reason code;
upstream bodies, URLs, and values never leak into responses. The full
contract is inventoried in the
[stability contract](https://github.com/brandenk514/Mediarr/blob/main/RELEASE.md#stability-contract).

## Auth and sessions

- Signing in sets the `mediarr_session` cookie: httpOnly, `sameSite=lax`,
  secure in production, 7-day TTL. The token is 32 random bytes; sessions
  live in Redis.
- Two roles: `admin` and `user`. Every signed-in user gets module reads
  (libraries, metadata lookups, release search); everything that changes
  configuration — imports, media servers, indexers, quality profiles,
  naming, users — is admin-only.
- Changing a password, changing a role, or deleting a user bumps an auth
  epoch that invalidates all of that user's *other* sessions at once.
- The only rate-limited surface is login: per-IP **and** per-username
  counters with an escalating lockout (`LOGIN_*` configuration knobs).
  There is no global API rate limiter — the deployment assumption is a
  trusted network behind a proxy.

## Background work

One BullMQ queue (`mediarr`) with a single worker (concurrency 2) handles
fourteen job types: platform jobs (`module.sync`, `library.scan`,
`media-server.health`, `indexer.health`) and per-module jobs (`*.import`, `*.metadata-refresh`,
`*.regrade`).

Scheduled work (idempotent schedulers, re-armed on every boot):

| Job | Cadence |
|---|---|
| `media-server.health` | every 5 minutes |
| `indexer.health` | every 5 minutes |
| `module.sync` | every 24 hours (full sweep of every registered server) |
| `tv.metadata-refresh` | every 24 hours — only when a TMDB key is configured |

Everything else is on demand: admin triggers enqueue import/refresh/regrade
jobs behind fixed dedupe ids (repeat clicks collapse into the running job;
for imports, which every `module.sync` also chains, a request that arrives
mid-run queues one follow-up run instead),
and editing, deleting, or reassigning a quality profile automatically
enqueues the affected module's regrade job.

## Data model (short version)

- **Platform:** `users`, `media_servers` (credentials encrypted AES-256-GCM
  with `CREDENTIAL_KEY`), `media_libraries`, `media_items` (generic items
  synced from media servers), `indexers`, `root_folders` (configured in
  Settings today; assigning them as library homes arrives with later
  milestones), and a generic `settings` table (key + jsonb value; keys are
  dot-namespaced per module).
- **Per module:** series/seasons/episodes (TV), movies, artists/albums/
  tracks (music), authors/books/editions (books) — plus shared
  `quality_profiles` rows: one table with a `module` discriminator, not
  four per-module tables (#205).
- Schema changes ship as Drizzle migrations applied on startup. CI's
  `upgrade-path` job exercises the real upgrade from the latest release tag
  on every pull request.

## Media-server integration

Plex and Jellyfin are where the media files live; Mediarr syncs their
libraries and builds its tracking data on top. Nothing ever reads your media
files directly — attribution works from provider ids, paths, and filenames.

1. **Register a server** (admin): name, type, URL, and credentials — a Plex
   token, or a Jellyfin API token / username+password exchanged for a token
   at save time (only the token is ever stored). Credentials are encrypted
   at rest and never appear in API responses.
2. **Test and monitor:** connectivity is verified on save, and a health
   sweep runs every 5 minutes with results persisted per server.
3. **Sync:** library sections are discovered and reconciled; items land in
   `media_items`. Sync uses incremental change detection — the server's
   modification time when present, otherwise a listing fingerprint (Jellyfin
   12.x omits modification dates). A daily sweep covers everything; single
   libraries or whole servers can also be synced manually. After a download
   import places files, a `library.scan` job asks the media servers to scan
   the affected libraries — retrying while one is down — and a sync follows.
4. **Map content types to modules:** Jellyfin `movies`, `tvshows`,
   `music*`, and `books` libraries and Plex `movie`, `show`, and `artist`
   libraries map to the movies, TV, and music modules; everything else
   (photos, home videos, boxsets, playlists…) is ignored. Note: **Plex has
   no books mapping** — books libraries sync through Jellyfin only.
5. **Artwork** streams through the server
   (`/api/v1/media-servers/items/:id/artwork`) so media-server credentials
   never reach the browser.

Modules import from these synced items — see each
[module guide](/modules/tv) for how attribution works.

## Indexers and release search

Indexers — admin-configured Torznab/Newznab/RSS/scraper sources — power
each module's release search. A query fans out per media type through
each category-aware indexer's category mapping (RSS feed and scraper
indexers are not category-filtered — a feed's configured URL and a
scraper definition's per-media-type mapping decide what they search);
results merge and dedupe, and a failing indexer degrades the response (its
error is reported alongside) instead of failing the search. Search returns
release metadata and download links; grabbing a result hands it to a
[download client](#downloads).

The scraper protocol's definitions are curated and code-reviewed: 1337x
(routed through the solver), The Pirate Bay's public JSON API and Nyaa
ship built-in; new sites are future definition files, never user-authored
selectors.

Cloudflare-protected sites can route through an optional self-hosted
[FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) solver:
configure its URL under Settings → Infrastructure and searches and health
checks retry challenged requests through the solver, reported with distinct
`solver_unreachable`/`solver_error` codes. Without a solver configured,
every request stays direct — the integration is strictly additive.

## Downloads

Transmission and qBittorrent are supported as download clients. A download
passes through three steps:

1. **Grab.** An admin picks a release from a module's release search, or
   auto-search picks one. Mediarr sends it to a download client, tagged with
   the module's category, and records it in the item's grab history.
2. **Download.** The client does the work. Every five minutes Mediarr checks
   its clients for finished torrents.
3. **Import.** Mediarr hardlinks the media files into the module's root
   folder (or moves them, if you choose that mode), named with the module's
   naming format. It then asks for a library sync, so the item gets its file.

**Auto-search** runs every 15 minutes for each module. It searches up to 10
missing, monitored items per run and waits at least six hours before it
searches for the same item again. It only takes releases that match the item
and its quality profile. It never replaces a file you already have.

**Torrents you add yourself** are imported too, if their category in the
client names a module: `tv`, `movies`, `music` or `books`, or the matching
`sonarr`, `radarr`, `lidarr` or `readarr`.

The server has to be able to read the client's download folder: see
[Media & download paths](/operations/deployment#media-download-paths).

## Web UI

The SPA (React + TanStack Query) provides per-module library pages (grid +
detail), the TV calendar and missing lists, wanted lists, release-search
panels, and the admin [settings area](#settings-architecture) — a tabbed
shell (General, Infrastructure, Users, one tab per module) with deep-linkable
sections. The UI ships with the server at the same version; it is not a
separate API.

## What is not here yet

The roadmap (see the milestone table in the README) puts these further out:

- **Renaming existing files** — naming formats apply to files that download
  import places; files already in the library keep their names.
- **Automatic upgrades** — auto-search looks for missing items only.
- **Games module** — M8 was the research spike; the build is M15 (the nav
  shows a placeholder).
- **Audiobooks, podcasts, subtitles** — M11–M13.
- **TVDB metadata** — TMDB only for now, behind a provider interface that
  can add TVDB later.