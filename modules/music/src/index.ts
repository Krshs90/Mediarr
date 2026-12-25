import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import {
  ERROR_RESPONSE,
  MUSIC_ALBUM_DETAIL_DTO,
  MUSIC_LIBRARY_DETAIL_DTO,
  MUSIC_LIBRARY_LIST_RESPONSE_DTO,
  MUSIC_WANTED_RESPONSE_DTO,
} from '@mediarr/shared';
import { createMusicBrainzClient } from './metadata/musicbrainz.js';
import {
  MusicMetadataError,
  type MusicMetadataErrorReason,
  type MusicMetadataProvider,
} from './metadata/types.js';
import {
  createMusicLibraryStore,
  toMusicAlbumDto,
  toMusicArtistDto,
  toMusicTrackDto,
  toMusicWantedTrackDto,
  type MusicLibraryStore,
} from './library/store.js';
import { selectMusicUpgradeCandidates } from './quality/wanted.js';

export { createMusicBrainzClient } from './metadata/musicbrainz.js';
export type {
  MusicBrainzClientOptions,
  MusicBrainzFetch,
  MusicBrainzFetchResponse,
} from './metadata/musicbrainz.js';
export { MusicMetadataError } from './metadata/types.js';
export type { MusicMetadataProvider } from './metadata/types.js';
export {
  runMusicImport,
  type MusicImportSummary,
  type MusicUnparsedReason,
} from './import/engine.js';
export {
  createMusicImportStore,
  type MusicAlbumRow,
  type MusicArtistRow,
  type MusicImportItemRow,
  type MusicImportStore,
  type MusicTrackWrite,
} from './import/store.js';
export {
  discFolderNumber,
  indexLooseTrackNumbers,
  musicFolderKey,
  parseMusicQuality,
  parseMusicReleaseQuality,
  parseMusicTrackPath,
  type MusicPathOptions,
  type MusicPathParse,
} from './import/filename.js';
export { isUpgrade, meetsProfile, qualityRank } from './quality/grade.js';
export { runMusicRegrade, type MusicRegradeSummary } from './quality/regrade.js';
export {
  createMusicRegradeStore,
  type MusicRegradeRow,
  type MusicRegradeStore,
} from './quality/regrade-store.js';
export { selectMusicUpgradeCandidates } from './quality/wanted.js';
export {
  createMusicLibraryStore,
  parseMusicFileQualityOrNull,
  toMusicAlbumDto,
  toMusicArtistDto,
  toMusicTrackDto,
  toMusicWantedTrackDto,
  type MusicAlbumLibraryRow,
  type MusicAlbumTrackRow,
  type MusicArtistLibraryRow,
  type MusicLibraryStore,
  type MusicQualityProfileRow,
  type MusicTrackCandidateRow,
} from './library/store.js';
export { renderMusicTrackFileName, type MusicNamingInput } from './naming/format.js';

export interface MusicModuleOptions {
  /** Test seam: use this provider instead of building the real MusicBrainz client. */
  metadataProvider?: MusicMetadataProvider;
  /** Test seam: use this store instead of querying ctx.db (issue #41). */
  libraryStore?: MusicLibraryStore;
}

// Provider failures are upstream problems, not client errors — except a
// missing entity (404) and rate-limit pressure (429), which the caller can
// act on. There is no `unauthorized` code: MusicBrainz is anonymous.
const STATUS_BY_REASON: Record<MusicMetadataErrorReason, number> = {
  not_found: 404,
  rate_limited: 429,
  upstream: 502,
  timeout: 502,
  unreachable: 502,
  invalid_response: 502,
};

// Matches the movies module's search bounds (issue #34).
const SEARCH_QUERY_SCHEMA = z.string().trim().min(1).max(100);
// MusicBrainz ids are UUIDs — the same shape z.string().uuid() validates
// (MOVIE_ID_SCHEMA uses it for library-row ids in the movies module), so
// the library-row ids (#42) ride the same guard.
const MBID_SCHEMA = z.string().uuid();
// Matches the shared INDEXER_SEARCH_REQUEST bounds (issue #78), same as
// the TV and movies release-search routes (#78/#38).
const RELEASE_SEARCH_SCHEMA = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().positive().max(100).optional(),
});

/**
 * Creates the Music module (M6). Slice B (issue #39) lands the metadata
 * routes — artist search, artist/release-group/release lookups and Cover
 * Art Archive artwork. MusicBrainz is anonymous, so the provider is always
 * built and there is no provider_not_configured path; passing
 * `metadataProvider` lets tests inject a fake without touching the network
 * — same seam as the TV and movies modules.
 */
export function createMusicModule(options: MusicModuleOptions = {}): MediarrModule {
  const provider: MusicMetadataProvider =
    options.metadataProvider ?? createMusicBrainzClient();

  function respondError(res: Response, reason: MusicMetadataErrorReason): void {
    // eslint-disable-next-line security/detect-object-injection -- reason is a MusicMetadataErrorReason union member, never user input
    res.status(STATUS_BY_REASON[reason]).json(ERROR_RESPONSE.parse({ error: reason }));
  }

  async function run(res: Response, work: (p: MusicMetadataProvider) => Promise<unknown>): Promise<void> {
    try {
      res.json(await work(provider));
    } catch (error) {
      if (error instanceof MusicMetadataError) {
        respondError(res, error.reason);
        return;
      }
      // Unknown failures propagate to the server's error handler, which
      // logs and answers a static internal_error.
      throw error;
    }
  }

  function badRequest(res: Response, error: string): void {
    res.status(400).json(ERROR_RESPONSE.parse({ error }));
  }

  return {
    descriptor: {
      id: 'music',
      name: 'Music',
      description:
        'Music library tracking — the Lidarr-equivalent module. MusicBrainz metadata, Cover Art Archive artwork, quality profiles and library views.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      const library = options.libraryStore ?? createMusicLibraryStore(ctx.db);

      // Wanted list (issue #41): tracks whose stored grade ranks below
      // their artist's effective profile cutoff. Pure selection over store
      // rows; user-scoped read like the movies wanted route (#37). The
      // rows carry artist/album context (#42) so the UI can render them.
      router.get('/wanted', async (_req: Request, res: Response) => {
        const [tracks, profiles] = await Promise.all([
          library.listUpgradeCandidateTracks(),
          library.listQualityProfiles(),
        ]);
        res.json(
          MUSIC_WANTED_RESPONSE_DTO.parse({
            upgradeCandidates: selectMusicUpgradeCandidates(tracks, profiles).map(
              toMusicWantedTrackDto,
            ),
          }),
        );
      });

      // Library views (issue #42): the artist grid and the artist/album
      // detail reads the Music page consumes — user-scoped like the other
      // library reads; the mutations (monitored toggles) are admin-only
      // under /api/v1/music.
      router.get('/library', async (_req: Request, res: Response) => {
        const artists = await library.listArtists();
        res.json(MUSIC_LIBRARY_LIST_RESPONSE_DTO.parse({ artists: artists.map(toMusicArtistDto) }));
      });

      router.get('/library/:artistId', async (req: Request, res: Response) => {
        const parsed = MBID_SCHEMA.safeParse(req.params.artistId);
        if (!parsed.success) {
          badRequest(res, 'invalid_artist_id');
          return;
        }
        const detail = await library.getArtistWithAlbums(parsed.data);
        if (detail === null) {
          res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
          return;
        }
        res.json(
          MUSIC_LIBRARY_DETAIL_DTO.parse({
            artist: toMusicArtistDto(detail.artist),
            albums: detail.albums.map(toMusicAlbumDto),
          }),
        );
      });

      router.get('/albums/:albumId', async (req: Request, res: Response) => {
        const parsed = MBID_SCHEMA.safeParse(req.params.albumId);
        if (!parsed.success) {
          badRequest(res, 'invalid_album_id');
          return;
        }
        const detail = await library.getAlbumWithTracks(parsed.data);
        if (detail === null) {
          res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
          return;
        }
        res.json(
          MUSIC_ALBUM_DETAIL_DTO.parse({
            album: toMusicAlbumDto(detail.album),
            tracks: detail.tracks.map(toMusicTrackDto),
          }),
        );
      });

      // Release search through the indexer search service (issue #78): the
      // music module routes it at mediaType 'music' — the shared category
      // map (#42) decides which indexer categories contribute. Like the TV
      // and movies routes, any signed-in user may query it; without the
      // capability wired the route answers 503. Grabbing shipped with M10 (#161).
      router.get('/releases/search', async (req: Request, res: Response) => {
        const indexerSearch = ctx.indexerSearch;
        if (!indexerSearch) {
          res.status(503).json(ERROR_RESPONSE.parse({ error: 'indexer_search_unavailable' }));
          return;
        }
        const parsed = RELEASE_SEARCH_SCHEMA.safeParse({
          query: req.query.q,
          limit: req.query.limit,
        });
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        res.json(
          await indexerSearch.search({
            query: parsed.data.query,
            mediaType: 'music',
            limit: parsed.data.limit,
          }),
        );
      });

      // Artist search — the library's entry point (issue #39). Any
      // signed-in user may query it, mirroring the movies search route.
      router.get('/metadata/search', async (req: Request, res: Response) => {
        const parsed = SEARCH_QUERY_SCHEMA.safeParse(req.query.q);
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        await run(res, (p) => p.searchArtists(parsed.data));
      });

      router.get('/metadata/artist/:artistMbid', async (req: Request, res: Response) => {
        const parsed = MBID_SCHEMA.safeParse(req.params.artistMbid);
        if (!parsed.success) {
          badRequest(res, 'invalid_artist_mbid');
          return;
        }
        await run(res, async (p) => {
          const artist = await p.getArtist(parsed.data);
          if (artist === null) {
            throw new MusicMetadataError('not_found');
          }
          return artist;
        });
      });

      // Album = MusicBrainz release group; the response carries the group's
      // editions plus CASA cover art (best-effort, null when there is none).
      router.get('/metadata/album/:releaseGroupId', async (req: Request, res: Response) => {
        const parsed = MBID_SCHEMA.safeParse(req.params.releaseGroupId);
        if (!parsed.success) {
          badRequest(res, 'invalid_release_group_id');
          return;
        }
        await run(res, async (p) => {
          const album = await p.getAlbum(parsed.data);
          if (album === null) {
            throw new MusicMetadataError('not_found');
          }
          return album;
        });
      });

      // Release (edition) detail with the track list — the recording-level
      // data #160's import uses for MusicBrainz-first attribution.
      router.get('/metadata/release/:releaseMbid', async (req: Request, res: Response) => {
        const parsed = MBID_SCHEMA.safeParse(req.params.releaseMbid);
        if (!parsed.success) {
          badRequest(res, 'invalid_release_mbid');
          return;
        }
        await run(res, async (p) => {
          const release = await p.getRelease(parsed.data);
          if (release === null) {
            throw new MusicMetadataError('not_found');
          }
          return release;
        });
      });

      return router;
    },
  };
}