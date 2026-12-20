# QWEN.md — Mediarr architecture & conventions

Context for AI sessions working in this repository. Read this before making
changes; it maps the pieces so you don't reinvent what exists.

## What this is

Mediarr: a self-hosted, modular media management suite (TV, Movies, Music,
Books, Games) targeting Sonarr/Radarr/Lidarr/Readarr parity, with a Seerr-style
UI. Postgres + Redis backed. TypeScript monorepo (npm workspaces). GPL-3.0.

## Repository map

```
apps/server        Express 5 API (auth, health, module registry, queue worker)
apps/web           React + Vite + Tailwind SPA (Seerr-style dark shell)
packages/shared    Zod schemas + DTOs shared by server and web (@mediarr/shared)
packages/db        Drizzle ORM schema, client, migrations (@mediarr/db)
packages/queue     BullMQ queue/worker wrappers + Redis URL parsing (@mediarr/queue)
packages/module-api  The MediarrModule contract every media module implements
modules/tv         TV module (Sonarr parity; complete in M3)
modules/movies     Movies module (Radarr parity; M5 in flight)
modules/music      Music module (Lidarr parity; M6 in flight)
modules/books      Books module (Readarr parity; M7 in flight)
```

Build order matters: `shared` → `db` → `module-api` → `queue` → `module-tv` →
`module-movies` → `module-music` → `module-books` → `server` → `web` (root
`npm run build` encodes this).

## Key design decisions

- **Sessions**: opaque 32-byte random tokens stored in Redis
  (`session:<token>` → JSON, 7-day TTL), sent as the `mediarr_session`
  httpOnly cookie. `apps/server/src/auth/sessions.ts` defines a `SessionStore`
  interface so session logic is testable without Redis.
- **API tokens (M16, #215)**: agents and programmatic clients authenticate
  with `Authorization: Bearer` tokens from the `api_tokens` table (SHA-256
  hashed at rest — high-entropy machine secrets, not bcrypt; plaintext shown
  once at creation). Bearer is accepted on every authenticated REST route and
  the MCP endpoint (`/api/v1/mcp`, slices #216+); tokens survive
  password/role changes and auth-epoch bumps — only explicit revocation or
  user deletion ends them. `apps/server/src/api-tokens/`.
- **Admin bootstrap**: first boot creates an admin from `ADMIN_USERNAME` /
  `ADMIN_PASSWORD` env when the users table is empty
  (`apps/server/src/db/bootstrap.ts`).
- **Credential encryption**: AES-256-GCM, key from `CREDENTIAL_KEY` (32-byte
  hex). `apps/server/src/lib/crypto.ts` — used for media-server credentials
  (M2+). Format: `base64(iv).base64(tag).base64(ciphertext)`.
- **Modules**: implement `MediarrModule` from `@mediarr/module-api`
  (descriptor + `createRouter(ctx)` + optional `onStartup`). Registered in
  `apps/server/src/modules/registry.ts`, mounted at
  `/api/v1/modules/:id`. New media types = new `modules/<name>` workspace.
- **Background jobs**: BullMQ on Redis via `@mediarr/queue`. Job names live in
  `JOB_NAMES`. Workers are created in `apps/server/src/index.ts`.
- **API**: everything under `/api/v1`. DTOs and request schemas live in
  `packages/shared` — change them there, both sides follow.
- **Migrations**: Drizzle Kit generates SQL into `packages/db/drizzle/`
  (`npm run db:generate`); the server applies pending migrations at startup;
  CI verifies them against a clean Postgres.

## Non-negotiable conventions

- ESM + TypeScript strict. Relative imports use `.js` extensions
  (NodeNext resolution). `import type` where types are erased.
- Unused vars are lint **errors**. Warnings must be resolved or explicitly
  suppressed with a `-- reason` comment.
- Tests: security-sensitive and decision logic first (crypto, auth, config,
  queue parsing). Every bug fix gets a reproducing test.
- Database changes: edit `packages/db/src/schema.ts`, regenerate migrations,
  never hand-edit generated SQL.
- API namespaces: three tiers — top-level `/api/v1/<resource>` = global
  infrastructure (needed by 2+ modules or by none); `/api/v1/<module>/…` =
  module-scoped configuration + operations; `/api/v1/modules/:id/…` =
  user-facing module content. Never add a new flat top-level path for a
  module-only resource.
- Settings structure: admin settings are the tabbed area at `/settings`
  (General / Infrastructure / Users / one tab per module; module tabs derive
  from the module registry ∩ the web's `SETTINGS_MODULE_IDS`, minus the
  hidden modules of #166). Storage: the generic `settings` table with
  dot-namespaced `<module>.<setting>` keys (module visibility lives under
  `modules.hidden`, served by `/api/v1/modules/visibility`) and the shared
  `quality_profiles` table with a `module` discriminator — one parameterized
  implementation per shared concept, never per-module copies.
  Full rules: `docs/architecture.md` (API namespaces, Settings
  architecture).
- Gates: `npm run preflight` runs exactly what CI runs
  (lint → build → typecheck → test → prod audit). The pre-push hook and the
  Qwen Code hook (`scripts/push-gate.sh` via `.qwen/settings.json`) enforce
  it — pushes that fail gates are blocked by design; fix, don't bypass.
- Dependency audits: prod deps are audited at high severity in CI and must
  stay clean; a full `npm audit` is clean too as of 2026-12-18. Two scoped
  npm overrides in the root `package.json` keep it that way — keep both:
  `esbuild ^0.25.12` under `@esbuild-kit/core-utils` (the former
  drizzle-kit GHSA-67mh-4wv8-2f99 exposure) and `vite 6.4.6` under
  `vitepress` (the docs-site vite/esbuild subtree from issue #53 —
  vitepress 1.6.4 declares `vite ^5.4.14` but builds fine on 6.4.6, and
  its `@vitejs/plugin-vue` 5.x peers allow vite 6). If drizzle-kit later
  drops `@esbuild-kit`, or vitepress ships a vite with esbuild ≥ 0.24.3
  natively, the corresponding override can be removed.

## Deployment

`compose.yml` at the repo root is the single deployment source (Postgres 18,
Redis 8, server, nginx-served web). `Dockerfile.server` / `Dockerfile.web`
build from the same lockfile CI uses. Never let a deployment file drift from
what you test locally — CI builds both images on every PR.