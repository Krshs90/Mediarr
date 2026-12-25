# Music module

Music library tracking — the Lidarr-parity module. It watches the music
libraries your media server exposes and keeps a tracked
artist → album → track database on top, with metadata from MusicBrainz.

## What you need

- A synced **Plex or Jellyfin** music library
  ([how syncing works](/architecture#media-server-integration)).
- **No API key** — MusicBrainz is anonymous, so music metadata works out of
  the box. Mediarr self-throttles to MusicBrainz's rate limit (~1 request/s)
  and sends the required descriptive User-Agent; album cover art comes from
  the Cover Art Archive and degrades to "no cover" instead of failing a
  lookup.
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Artist grid** with cover art, an **artist detail** page listing albums,
  and an **album detail** page listing tracks with disc/track numbering.
- **Monitored** flags at both levels — per artist and per album.
- **Wanted** — upgrade candidates only: tracks whose stored quality grade
  ranks below their artist's effective quality profile cutoff. (A
  missing-files list for music has no counterpart yet — the wanted view is
  upgrade-focused for now.)

## Metadata (MusicBrainz)

- Artist search, artist details, album (release-group) details with editions,
  and edition details with track lists — all searchable from the UI and the
  API.
- Matching happens **during library import**; there is no manual-identify
  flow for music (the MusicBrainz ids Jellyfin/Plex carry are authoritative
  when present).
- There is no scheduled metadata refresh for music — metadata arrives at
  import time and on demand.

## Quality profiles

Lidarr-style: quality profiles are assigned **per artist**, and their albums
and tracks inherit the artist's profile. Every artist starts on the seeded
**Any** profile, which cannot be deleted and is the fallback whenever an
assignment is missing. Editing, deleting, or reassigning a profile
automatically enqueues a **regrade** job.

## Naming

Music naming formats are configurable with a live **preview**.
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

Artist and album pages can search your configured indexers for releases. On
album pages, admins can **grab** a result, which sends it to a download
client, and see the album's grab history.

Monitored albums with missing tracks, by a monitored artist, are also
searched for **automatically**, unless the album is already matched to an item in your
media server. Upgrade candidates are not: grab those by hand from the album
page. See [Downloads](/architecture#downloads) for how auto-search and
import work.

## Library import

Admins trigger an **import** job that walks the synced media-server items
from your music libraries and attributes them:

1. The media server's MusicBrainz provider ids when present (Jellyfin
   exposes them),
2. otherwise path/filename parsing — patterns like
   `<artist> - <album> - <NN> - <title>` and `<artist>/<album> (<year])/`,
3. otherwise an exact-title match with a year tie-break (a surviving tie is
   reported `ambiguous_title`, never guessed),
4. otherwise new tracked artists/albums/tracks.

Track position and disc come from the media-server item's numbering,
durations from its runtime. Items that cannot be attributed are reported
with static reason codes (`no_file`, `no_artist`, `no_album`,
`no_track_number`, `ambiguous_title`).

::: info No audio-tag reading
Import parses paths and filenames only — it does not read ID3/Vorbis/FLAC
tags. Well-named libraries (the patterns above) attribute cleanly; messy
ones may need the media server's own MusicBrainz tagging to help.
:::

## UI surface

| Route | What it shows |
|---|---|
| `/music` | Artist grid and the wanted view |
| `/music/artists/:id` | Artist detail with albums and release search |
| `/music/albums/:id` | Album detail with tracks, release search and grabs |
| `/settings/music` | Music settings tab: quality profiles (per artist), naming |

Reads are available to any signed-in user; imports, regrade, grabs, naming,
monitored toggles, and profile assignment are **admin-only** (the music
settings tab and artist/album pages — module settings follow the
[settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- The wanted view lists upgrade candidates only. Missing items are searched
  for automatically but not listed there yet.
- No manual identify and no metadata-refresh job — matching happens at
  import; lookups are on demand.
- No audio-tag reading during import.
- Files already in your library are never renamed.