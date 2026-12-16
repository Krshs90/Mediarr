import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import { ERROR_RESPONSE, MUSIC_WANTED_RESPONSE_DTO } from '@mediarr/shared';
import { createMusicBrainzClient } from './metadata/musicbrainz.js';
import {
  MusicMetadataError,
  type MusicMetadataErrorReason,
  type MusicMetadataProvider,
} from './metadata/types.js';
import {
  createMusicLibraryStore,
  toMusicTrackDto,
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
export { parseMusicQuality, parseMusicTrackPath, type MusicPathParse } from './import/filename.js';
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
  toMusicTrackDto,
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
// (MOVIE_ID_SCHEMA uses it for library-row ids in the movies module).
const MBID_SCHEMA = z.string().uuid();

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
      version: '0.1.0',
      description:
        'Music library tracking — the Lidarr-equivalent module. MusicBrainz metadata and Cover Art Archive artwork land in M6 (#39); library, quality and UI views follow across the milestone.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      const library = options.libraryStore ?? createMusicLibraryStore(ctx.db);

      // Wanted list (issue #41): tracks whose stored grade ranks below
      // their artist's effective profile cutoff. Pure selection over store
      // rows; user-scoped read like the movies wanted route (#37).
      router.get('/wanted', async (_req: Request, res: Response) => {
        const [tracks, profiles] = await Promise.all([
          library.listUpgradeCandidateTracks(),
          library.listQualityProfiles(),
        ]);
        res.json(
          MUSIC_WANTED_RESPONSE_DTO.parse({
            upgradeCandidates: selectMusicUpgradeCandidates(tracks, profiles).map(toMusicTrackDto),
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