/**
 * Transmission RPC client (issue #30).
 *
 * Speaks Transmission's legacy JSON-RPC dialect — kebab-case methods
 * (`torrent-add`) with camelCase request fields (`percentDone`) and
 * kebab-case add arguments (`download-dir`) — because 4.1+ still accepts it
 * alongside the new snake_case names while the new names only exist from
 * 4.1 onward. The legacy dialect works across the supported range; the
 * baseline is Transmission 4.0, when `labels` became settable at add time.
 *
 * Every failure maps to a static reason code — response bodies, URLs and
 * credentials never flow into messages, mirroring the media-server probes.
 * `fetchImpl` is injectable so the client is testable without a live daemon.
 */
import type { TorrentStatus } from '@mediarr/shared';
import {
  classifyFetchError,
  PROBE_TIMEOUT_MS,
  type FetchResponse,
  type HttpFetch,
  type ProbeOutcome,
} from '../media-servers/clients.js';

/** Shape shared by every download-client implementation. */
export interface DownloadClientOptions {
  /**
   * Base URL the daemon is served at. The RPC endpoint resolves as
   * `<base>/transmission/rpc` — for a proxied daemon with a path prefix,
   * include the prefix here; the proxy forwards (or strips) it consistently.
   */
  url: string;
  username?: string | null;
  /** Plaintext password — the service decrypts before building the client. */
  password?: string | null;
  fetchImpl: HttpFetch;
}

/** A torrent as reported by a download client, normalized across clients. */
export interface DownloadClientTorrent {
  /** Client-stable torrent identifier: the info hash. */
  id: string;
  /** The v1 info hash, set only when the client's id is a different one. */
  infoHashV1?: string;
  name: string;
  status: TorrentStatus;
  /** Fraction complete, 0..1. */
  progress: number;
  downloadPath: string | null;
  /** The client's category/label; null when the torrent carries none. */
  category: string | null;
  addedAt: string | null;
  completedAt: string | null;
}

/** One file of a torrent, as its download client reports it. */
export interface DownloadClientFile {
  /** Path relative to the torrent's downloadPath, including any root folder. */
  name: string;
  size: number;
  /** Selected for download and fully written — safe to import. */
  complete: boolean;
}

export interface TorrentAddSpec {
  /** Magnet URI or http(s) URL of a .torrent file. */
  link: string;
  category?: string;
  path?: string;
  paused?: boolean;
  /**
   * Per-torrent seed limits (#29's apply-at-grab half): the grab service
   * fills them from the client's stored limits. Each client maps them to
   * its own dialect — best-effort, per-torrent where the RPC supports it.
   */
  seedRatioLimit?: number;
  /** Per-torrent idle-seeding limit, in minutes. */
  seedLimitMinutes?: number;
}

export interface TorrentAddOutcome {
  /** Null when the client reports no identity at add time — qBittorrent's
   *  add endpoint returns no body; a magnet's info hash stands in. */
  id: string | null;
  /** Null until the client has fetched the torrent's metadata. */
  name: string | null;
  /** True when the client already carried the torrent. qBittorrent 5.2+
   *  reports it through a 409; pre-5.2 confirms a magnet add by listing
   *  its torrents, and a refused URL add surfaces as an error (#284). */
  duplicate: boolean;
}

export interface DownloadClient {
  probe(): Promise<ProbeOutcome>;
  addTorrent(spec: TorrentAddSpec): Promise<TorrentAddOutcome>;
  listTorrents(): Promise<DownloadClientTorrent[]>;
  /** The files belonging to one torrent — never its neighbours in a shared folder. */
  listFiles(id: string): Promise<DownloadClientFile[]>;
  pause(ids: string[]): Promise<void>;
  resume(ids: string[]): Promise<void>;
  remove(ids: string[]): Promise<void>;
}

/**
 * Download-client failure. `code` is a static reason code (unreachable,
 * timeout, unauthorized, invalid_torrent_file, add_rejected,
 * unexpected_status_<n>, unexpected_response, rpc_error) — never
 * upstream text.
 */
export class DownloadClientRpcError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'DownloadClientRpcError';
  }
}

const RPC_PATH = 'transmission/rpc';
const TAG = 'mediarr';

/** Legacy-dialect torrent-get fields; the response keys mirror these. */
const TORRENT_FIELDS = [
  'hashString',
  'name',
  'status',
  'error',
  'percentDone',
  'leftUntilDone',
  'downloadDir',
  'labels',
  'addedDate',
  'doneDate',
];

/** Per-torrent file fields: fileStats runs parallel to files. */
const TORRENT_FILE_FIELDS = ['hashString', 'files', 'fileStats'];

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** Unix-seconds timestamps become ISO strings; 0/absent means "never". */
export function unixToIso(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return new Date(value * 1000).toISOString();
}

/**
 * Transmission status is numeric (0–6); map onto the normalized set so
 * qBittorrent's string states (#31) can join the same shape. A nonzero
 * `error` flag — or an unknown number — surfaces as 'error'.
 */
export function mapTransmissionStatus(status: unknown, error: unknown): TorrentStatus {
  if (typeof error === 'number' && error !== 0) {
    return 'error';
  }
  switch (status) {
    case 0:
      return 'paused';
    case 1:
    case 3:
    case 5:
      return 'queued';
    case 2:
      return 'verifying';
    case 4:
      return 'downloading';
    case 6:
      return 'seeding';
    default:
      return 'error';
  }
}

/**
 * The largest fraction below 1 that Transmission's four-decimal
 * serialization can express: what an unfinished torrent is capped at.
 */
const MAX_UNFINISHED_PROGRESS = 0.9999;

function toTorrent(value: unknown): DownloadClientTorrent | null {
  const torrent = asRecord(value);
  const id = torrent.hashString;
  const name = torrent.name;
  if (typeof id !== 'string' || id.length === 0 || typeof name !== 'string') {
    return null;
  }
  const percent = typeof torrent.percentDone === 'number' ? torrent.percentDone : 0;
  // Transmission 4.0.x rounds percentDone to four decimals, so a torrent
  // that is still downloading can report 1 — and the import sweep takes a
  // full bar as completion. Bytes left to download rule that out. A zero
  // proves nothing by itself: a magnet without metadata reports it too.
  const unfinished = typeof torrent.leftUntilDone === 'number' && torrent.leftUntilDone > 0;
  const labels = Array.isArray(torrent.labels) ? torrent.labels : [];
  const category = labels.find(
    (label): label is string => typeof label === 'string' && label.length > 0,
  );
  return {
    id,
    name,
    status: mapTransmissionStatus(torrent.status, torrent.error),
    progress: Math.min(unfinished ? MAX_UNFINISHED_PROGRESS : 1, Math.max(0, percent)),
    downloadPath: typeof torrent.downloadDir === 'string' ? torrent.downloadDir : null,
    category: category ?? null,
    addedAt: unixToIso(torrent.addedDate),
    completedAt: unixToIso(torrent.doneDate),
  };
}

function toFile(value: unknown, stats: unknown): DownloadClientFile | null {
  const file = asRecord(value);
  const { name, length, bytesCompleted } = file;
  if (typeof name !== 'string' || name.length === 0 || typeof length !== 'number') {
    return null;
  }
  const wanted = asRecord(stats).wanted !== false;
  return {
    name,
    size: length,
    complete: wanted && typeof bytesCompleted === 'number' && bytesCompleted >= length,
  };
}

export function createTransmissionClient(options: DownloadClientOptions): DownloadClient {
  const rpcUrl = new URL(RPC_PATH, `${options.url.replace(/\/+$/, '')}/`).href;
  const auth =
    options.username && options.password
      ? `Basic ${Buffer.from(`${options.username}:${options.password}`).toString('base64')}`
      : null;
  // The session id the daemon handed out through its 409 challenge; null
  // until the first challenge is answered.
  let sessionId: string | null = null;

  async function rpc(method: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (auth) {
        headers.Authorization = auth;
      }
      if (sessionId !== null) {
        headers['X-Transmission-Session-Id'] = sessionId;
      }
      let res: FetchResponse;
      try {
        res = await options.fetchImpl(rpcUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ tag: TAG, method, arguments: args }),
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
      } catch (error) {
        throw new DownloadClientRpcError(classifyFetchError(error).message ?? 'unreachable');
      }
      // CSRF challenge: the daemon answers 409 with the session id header;
      // store it and resend once. A second 409 (or a challenge without the
      // header) means the daemon is not speaking the expected protocol.
      if (res.status === 409) {
        const challenge = res.headers.get('X-Transmission-Session-Id');
        if (challenge === null || attempt >= 1) {
          throw new DownloadClientRpcError('unexpected_status_409');
        }
        sessionId = challenge;
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        throw new DownloadClientRpcError('unauthorized');
      }
      if (res.status < 200 || res.status >= 300) {
        throw new DownloadClientRpcError(`unexpected_status_${res.status}`);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new DownloadClientRpcError('rpc_error');
      }
      const envelope = asRecord(body);
      if (envelope.result !== 'success') {
        throw new DownloadClientRpcError('rpc_error');
      }
      return asRecord(envelope.arguments);
    }
  }

  /**
   * The per-torrent seed limits (#29): torrent-add never accepted them —
   * they live on torrent-set (verified against 4.0's rpcimpl). Mode 1 is
   * TR_RATIOLIMIT_SINGLE / TR_IDLELIMIT_SINGLE, the per-torrent override
   * (0 follows the session default, 2 seeds regardless of the limit); the
   * idle limit is in minutes, which is the unit Mediarr stores. A failed
   * set is swallowed: the torrent is downloading, and failing the add
   * would desynchronize the grab record from the client.
   */
  async function applySeedLimits(spec: TorrentAddSpec, id: string): Promise<void> {
    if (spec.seedRatioLimit === undefined && spec.seedLimitMinutes === undefined) {
      return;
    }
    const args: Record<string, unknown> = { ids: [id] };
    if (spec.seedRatioLimit !== undefined) {
      args.seedRatioLimit = spec.seedRatioLimit;
      args.seedRatioMode = 1;
    }
    if (spec.seedLimitMinutes !== undefined) {
      args.seedIdleLimit = spec.seedLimitMinutes;
      args.seedIdleMode = 1;
    }
    try {
      await rpc('torrent-set', args);
    } catch (error) {
      if (error instanceof DownloadClientRpcError) {
        return;
      }
      throw error;
    }
  }

  return {
    async probe() {
      try {
        const args = await rpc('session-get', {});
        const version =
          typeof args.version === 'string' && args.version.length > 0 ? args.version : undefined;
        return { ok: true, version };
      } catch (error) {
        return error instanceof DownloadClientRpcError
          ? { ok: false, message: error.code }
          : { ok: false, message: 'unreachable' };
      }
    },

    async addTorrent(spec) {
      const args: Record<string, unknown> = { filename: spec.link };
      if (spec.category !== undefined) {
        args.labels = [spec.category];
      }
      if (spec.path !== undefined) {
        args['download-dir'] = spec.path;
      }
      if (spec.paused === true) {
        args.paused = true;
      }
      const result = await rpc('torrent-add', args);
      const added = asRecord(result['torrent-added']);
      const duplicate = asRecord(result['torrent-duplicate']);
      const torrent = Object.keys(added).length > 0 ? added : duplicate;
      const id = torrent.hashString;
      const name = torrent.name;
      if (typeof id !== 'string' || id.length === 0 || typeof name !== 'string') {
        throw new DownloadClientRpcError('unexpected_response');
      }
      const isDuplicate = Object.keys(duplicate).length > 0;
      if (!isDuplicate) {
        // A duplicate already carries its own configuration — the limits
        // apply to what Mediarr adds, not to pre-existing torrents.
        await applySeedLimits(spec, id);
      }
      return { id, name, duplicate: isDuplicate };
    },

    async listTorrents() {
      const result = await rpc('torrent-get', { fields: TORRENT_FIELDS });
      const entries = result.torrents;
      if (!Array.isArray(entries)) {
        throw new DownloadClientRpcError('unexpected_response');
      }
      const torrents: DownloadClientTorrent[] = [];
      for (const entry of entries) {
        const torrent = toTorrent(entry);
        // hashString/name are core fields — a malformed entry means the
        // daemon is not speaking the expected dialect; surface it rather
        // than silently dropping content from the list.
        if (torrent === null) {
          throw new DownloadClientRpcError('unexpected_response');
        }
        torrents.push(torrent);
      }
      return torrents;
    },

    async listFiles(id) {
      const result = await rpc('torrent-get', { ids: [id], fields: TORRENT_FILE_FIELDS });
      const torrent = asRecord(Array.isArray(result.torrents) ? result.torrents[0] : undefined);
      // No torrent under this id (removed since the listing) carries no file
      // list either: both are answers the caller must not read as "no files".
      if (!Array.isArray(torrent.files)) {
        throw new DownloadClientRpcError('unexpected_response');
      }
      const stats: unknown[] = Array.isArray(torrent.fileStats) ? torrent.fileStats : [];
      return torrent.files.map((entry, index) => {
        const file = toFile(entry, stats.at(index));
        if (file === null) {
          throw new DownloadClientRpcError('unexpected_response');
        }
        return file;
      });
    },

    async pause(ids) {
      await rpc('torrent-stop', { ids });
    },

    async resume(ids) {
      await rpc('torrent-start', { ids });
    },

    async remove(ids) {
      // No delete-local-data: the import pipeline (#32) moves or hardlinks
      // the data out of the download directory before anything is removed.
      await rpc('torrent-remove', { ids });
    },
  };
}