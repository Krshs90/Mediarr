# Books module

Book library tracking — the Readarr-parity module. It watches the book
libraries your media server exposes and keeps a tracked
author → book → edition database on top, with metadata from OpenLibrary.

## What you need

- A synced **Jellyfin** book library
  ([how syncing works](/architecture#media-server-integration)).

::: warning Plex cannot map book libraries
The content-type mapping has no Plex books entry: a books library synced
through Plex is kept for display but never walked or imported. Books
tracking requires Jellyfin (with its books plugin).
:::
- **No API key** — OpenLibrary is anonymous, so book metadata works out of
  the box. Mediarr self-throttles (~1 request/s) and sends the required
  descriptive User-Agent; cover art comes from OpenLibrary's deterministic
  cover URLs.
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Author grid**, an **author detail** page listing books, and a **book
  detail** page listing editions.
- **Monitored** flags at both levels — per author and per book.
- **Wanted** — upgrade candidates only: books whose stored quality grade
  ranks below their author's effective quality profile cutoff. (A
  missing-files list for books has no counterpart yet — the wanted view is
  upgrade-focused for now.)
- Edition records carry ISBN-10/ISBN-13; the import engine deduplicates
  editions.

## Metadata (OpenLibrary)

- Title **and ISBN** searches both work (ISBN-shaped queries hit
  OpenLibrary's ISBN qualifier); author, work, and edition entities are all
  addressable.
- **ASINs intentionally return an empty result** — OpenLibrary indexes none,
  and conflating identifier systems is a documented non-goal.
- Matching happens **during library import**; there is no manual-identify
  flow for books, and no scheduled metadata refresh — metadata arrives at
  import time and on demand.

## Quality profiles

Readarr-style: quality profiles are assigned **per author**, and their books
inherit the author's profile. Every author starts on the seeded **Any**
profile, which cannot be deleted and is the fallback whenever an assignment
is missing. Editing, deleting, or reassigning a profile automatically
enqueues a **regrade** job.

## Naming

Book naming formats are configurable with a live **preview**.
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

Author and book pages can search your configured indexers for releases. On
book pages, admins can **grab** a result, which sends it to a download
client, and see the book's grab history.

Monitored books without a file, by a monitored author, are also searched
for **automatically**, unless the book is already matched to an item in your media server. Upgrade
candidates are not: grab those by hand from the book page. See
[Downloads](/architecture#downloads) for how auto-search and import work.

## Library import

Admins trigger an **import** job that walks the synced media-server items
from your book libraries and attributes them:

1. The **Jellyfin books plugin's edition ISBN** when present — an ISBN that
   resolves to exactly one tracked book wins (ASINs and Google Books ids are
   different identifier systems, never conflated with an ISBN),
2. otherwise path/filename parsing — patterns like `<author> - <title>` and
   `<author>/<book dir> (<year))/`,
3. otherwise an exact (author, title) match with a year tie-break (a
   surviving tie is reported `ambiguous_title`, never guessed),
4. otherwise new tracked authors/books/editions.

::: info No file reading
Import never opens EPUB/PDF files — the compose topology gives the media
volume to your media server, not to Mediarr. An edition's format and quality
grade come from the file extension and filename, and stay null when they
cannot be parsed rather than being guessed.
:::

Items that cannot be attributed are reported with static reason codes
(`no_file`, `no_author`, `ambiguous_title`).

## UI surface

| Route | What it shows |
|---|---|
| `/books` | Author grid and the wanted view |
| `/books/authors/:id` | Author detail with books and release search |
| `/books/books/:id` | Book detail with editions, release search and grabs |
| `/settings/books` | Book settings tab: quality profiles (per author), naming |

Reads are available to any signed-in user; imports, regrade, grabs, naming,
monitored toggles, and profile assignment are **admin-only** (the book
settings tab and author/book pages — module settings follow the
[settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- Book-library syncing requires **Jellyfin** (Plex has no books mapping).
- The wanted view lists upgrade candidates only. Missing items are searched
  for automatically but not listed there yet.
- No manual identify and no metadata-refresh job — matching happens at
  import; lookups are on demand.
- No EPUB/PDF file reading during import.
- Files already in your library are never renamed.