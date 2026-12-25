# Movies module

Movie library tracking — the Radarr-parity module. It watches the movie
libraries your media server exposes, keeps a tracked movie database on top,
and tells you what is missing and what is worth upgrading.

## What you need

- A synced **Plex or Jellyfin** movie library
  ([how syncing works](/architecture#media-server-integration)).
- **`TMDB_API_KEY`** for metadata (search, movie details). Without it,
  metadata routes answer `provider_not_configured` — everything else keeps
  working.
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Movie grid** with cover art and a **movie detail** page.
- **Monitored** flag per movie — monitored movies feed the missing list and
  the wanted view.
- **Collections**: TMDB collections (franchises) are tracked with their
  member movies; each collection carries a monitored toggle in the admin
  surface.
- Movies track their file state from the synced media-server items; a movie
  whose file disappears in Plex/Jellyfin stops counting as present.

## Missing and wanted

- **Missing** — monitored movies with no file.
- **Wanted** — two halves: the missing list, plus **upgrade candidates**:
  movies whose stored quality grade ranks below their effective quality
  profile's cutoff.

## Metadata (TMDB)

- Search TMDB for a movie and attach the result to a tracked movie.
- **Manual identify**: if a movie was matched to the wrong TMDB entry, an
  admin can reassign it — the replacement applies directly; refreshed
  metadata arrives with the next refresh run.
- Metadata refresh is an **admin-triggered job** — unlike TV, movies have no
  daily scheduler; run it after bulk imports or identify corrections.

## Quality profiles

Movie quality profiles decide what "good enough" means and drive the wanted
list's upgrade candidates. Every movie starts on the seeded **Any** profile,
which cannot be deleted and is the fallback whenever an assignment is
missing. Editing, deleting, or reassigning a profile automatically enqueues
a **regrade** job that re-grades stored movie qualities.

## Naming

Movie naming formats are configurable with a live **preview** (`{movie}`,
`{year}` placeholders).
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

Movie detail pages can search your configured indexers for releases of that
movie. Admins can **grab** a result, which sends it to a download client,
and see the movie's grab history on the same page.

Monitored movies without a file are also searched for **automatically**.
Upgrade candidates are not: grab those by hand from the movie page. See
[Downloads](/architecture#downloads) for how auto-search and import work.

## Library import

Admins trigger an **import** job that walks the synced media-server items
from your movie libraries and attributes them:

1. The media server's TMDB provider id when present (Jellyfin exposes it),
2. otherwise an exact title match, with the year as tie-break for remakes —
   a surviving tie is reported `ambiguous_title`, never guessed,
3. otherwise a new tracked movie, created with the server's year or a
   filename-year backfill.

Filenames also supply a missing year and the movie's quality grade (parsed,
never guessed — it stays null when unparseable). Items that cannot be
attributed are reported with static reason codes. Import reads no media
files: attribution is by provider ids, paths, and filenames only.

## UI surface

| Route | What it shows |
|---|---|
| `/movies` | Movie grid and the wanted view (missing + upgrade candidates) |
| `/movies/:id` | Movie detail with release search and grabs |
| `/settings/movies` | Movie settings tab: quality profiles, naming |

Reads are available to any signed-in user; imports, refresh, regrade,
grabs, naming, identify, monitored toggles, and profile assignment are
**admin-only** (the movie settings tab and movie detail — module settings
follow the [settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- No daily metadata scheduler — movie metadata refresh is manual (by design
  for now).
- Files already in your library are never renamed.
- TMDB only; import attributes from library metadata and filenames — it
  does not open movie files.