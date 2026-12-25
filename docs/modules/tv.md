# TV module

Series and episode tracking — the Sonarr-parity module. It watches the TV
libraries your media server exposes, keeps a tracked series/episode database
on top, and tells you what aired, what is missing, and what to look for.

## What you need

- A synced **Plex or Jellyfin** TV library ([how syncing works](/architecture#media-server-integration)).
- **`TMDB_API_KEY`** for metadata (search, series details, episode lists,
  the daily refresh). Without it, metadata routes answer
  `provider_not_configured` — everything else keeps working.
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Series grid** with cover art, and a **series detail** page listing
  seasons and episodes with per-series stats. Season 0 holds specials.
- **Monitored** flag per series — monitored series feed the missing list and
  the metadata refresh.
- Episodes track their file state from the synced media-server items; an
  episode whose file disappears in Jellyfin/Plex stops counting as present.

## Calendar and missing

- **Calendar** — episodes that aired (or will air) in a window, up to 366
  days per query.
- **Missing** — monitored episodes with no file, as of now. This is the
  "what should I go find" list. Specials (season 0) are left out.

## Metadata (TMDB)

- Search TMDB for a series, view season/episode details, and attach the
  result to a tracked series.
- A **daily refresh** job keeps tracked series' metadata current — it runs
  only when a TMDB key is configured; it can also be triggered manually
  (admin).
- **Manual identify**: if a series was matched to the wrong TMDB entry (or
  not matched at all), an admin can reassign it — the replacement flows
  through on the next refresh.

## Quality profiles

Per-series quality profiles decide what "good enough" means. Every series
starts on the seeded **Any** profile, which cannot be deleted and is the
fallback whenever a profile assignment is missing. Editing, deleting, or
reassigning a profile automatically enqueues a **regrade** job that
re-parses stored episode qualities against the new rules.

## Naming

Episode naming formats are configurable with a live **preview**.
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

The series detail page can search your configured indexers for releases of
that series. Admins can **grab** a result, which sends it to a download
client, and see the series' grab history on the same page.

Monitored episodes that have aired and have no file are also searched for
**automatically**, as long as their series is monitored. Specials
(season 0) and rows that cover several episodes (`5-6`) are left to manual
grabs. See
[Downloads](/architecture#downloads) for how auto-search and import work.

## Library import

Admins trigger an **import** job that walks the synced media-server items
from your TV libraries and attributes them to tracked series:

1. The media server's TMDB provider id when present (Jellyfin exposes it),
2. otherwise an exact title match,
3. with an optional **filename attribution** mode (default off, admin
   setting) that tries a filename-derived series title before creating
   anything new.

Episode numbering comes from the media-server item first, filename parsing
as fallback. Items that cannot be attributed are reported with static reason
codes — Mediarr never guesses a match. Import reads no media files:
attribution is by provider ids, paths, and filenames only.

## UI surface

| Route | What it shows |
|---|---|
| `/tv` | Series grid, calendar, missing episodes |
| `/tv/series/:id` | Series detail: seasons/episodes, monitored toggle, identify, release search, grabs |
| `/settings/tv` | TV settings tab: quality profiles, episode naming, series attribution |

Reads are available to any signed-in user; imports, refresh, regrade,
grabs, naming, identify, monitored toggles, and profile assignment are
**admin-only** (the TV settings tab and series detail — module settings
follow the [settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- **TMDB only** for now — TVDB can be added behind the same provider
  interface later.
- Files already in your library are never renamed.
- Import attributes from library metadata and filenames — it does not open
  episode files.