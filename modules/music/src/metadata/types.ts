import type {
  MusicAlbumMetadata,
  MusicMetadata,
  MusicMetadataSearchHit,
  MusicReleaseMetadata,
} from '@mediarr/shared';

/**
 * Music metadata source (M6, issue #39). MusicBrainz is the only provider —
 * Lidarr parity: Lidarr itself is MusicBrainz-only, and Discogs is a
 * documented non-goal for now (issue #39 asks for the decision on file).
 * Cover art comes from the Cover Art Archive (CASA), folded into getAlbum
 * so callers make one call per album view.
 *
 * Failures surface as MusicMetadataError with a static reason code —
 * upstream bodies, URLs and query text never leak into messages, mirroring
 * MovieMetadataProvider. There is no `unauthorized` reason: MusicBrainz is
 * anonymous (a descriptive User-Agent is required by their policy, not a
 * credential), so the movies module's 503 provider_not_configured path has
 * no counterpart here.
 */
export interface MusicMetadataProvider {
  searchArtists(query: string): Promise<MusicMetadataSearchHit[]>;
  /** Null when MusicBrainz has no artist with that MBID. */
  getArtist(artistMbid: string): Promise<MusicMetadata | null>;
  /** Null when MusicBrainz has no release group with that MBID. */
  getAlbum(releaseGroupId: string): Promise<MusicAlbumMetadata | null>;
  /** Null when MusicBrainz has no release with that MBID. */
  getRelease(releaseMbid: string): Promise<MusicReleaseMetadata | null>;
}

export type MusicMetadataErrorReason =
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class MusicMetadataError extends Error {
  readonly reason: MusicMetadataErrorReason;

  constructor(reason: MusicMetadataErrorReason) {
    super(`music metadata provider failure: ${reason}`);
    this.name = 'MusicMetadataError';
    this.reason = reason;
  }
}