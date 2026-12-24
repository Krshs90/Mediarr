/**
 * qBittorrent Web API client (issue #31).
 *
 * Speaks qBittorrent's v2 Web API (`/api/v2/...`, present since 4.1; the
 * 5.x behaviour below was verified against the official API spec):
 *
 * - Login exchanges form-encoded credentials for a session cookie. 5.2+
 *   answers success with 204 No Content, older versions with 200 and an
 *   "Ok." body ("Fails." on bad credentials, which 5.2+ answers with 401
 *   instead). The cookie name is daemon-configurable (`SID` by default,
 *   `QBT_SID_<port>` when set), so whatever name the daemon hands out is
 *   echoed back verbatim.
 * - Every request carries an `Origin` header matching the configured base:
 *   the daemon rejects API calls whose Origin does not match the Host it
 *   receives (its CSRF defence). The 5.x API has no X-XSRF-TOKEN.
 * - The add endpoint takes multipart/form-data. Versions before 5.2 answer
 *   200 whatever happened; 5.2+ reports the outcome through status codes
 *   (202 added, 409 nothing added, 415 invalid file) — and returns no
 *   torrent identity either way, so the add outcome's id is parsed from a
 *   magnet's info hash when there is one.
 *
 * The service builds one client per operation, so an authenticated
 * operation costs a login round trip on top of the operation itself —
 * acceptable at Mediarr's scale, and it keeps sessions stateless.
 *
 * Every failure maps to a static reason code — response bodies, URLs and
 * credentials never flow into messages, mirroring the Transmission client.
 */
import type { TorrentStatus } from '@mediarr/shared';
import { classifyFetchError, PROBE_TIMEOUT_MS, type FetchResponse } from '../media-servers/clients.js';
import {
  asRecord,
  DownloadClientRpcError,
  unixToIso,
  type DownloadClient,
  type DownloadClientFile,
  type DownloadClientOptions,
  type DownloadClientTorrent,
  type TorrentAddOutcome,
  type TorrentAddSpec,
} from './clients.js';

const API_PREFIX = 'api/v2';
const ADD_BOUNDARY = 'mediarr-qbittorrent-add';

/** A well-formed magnet's info hash — the id qBittorrent files it under. */
const BTIH_HEX = /xt=urn:btih:([0-9a-fA-F]{40})/;

/**
 * qBittorrent's 19 torrent states onto the normalized set. Active transfer
 * phases — including metadata fetching (metaDL) and disk allocation
 * (allocating) — map to 'downloading'; resting states map to their nearest
 * counterpart ('moving' is a transient relocation, so 'queued'). An
 * unnameable state surfaces as 'error': the daemon reporting one is worth
 * showing, not hiding.
 */
export function mapQbittorrentState(state: unknown): TorrentStatus {
  switch (state) {
    case 'downloading':
    case 'metaDL':
    case 'forcedDL':
    case 'stalledDL':
    case 'allocating':
      return 'downloading';
    case 'uploading':
    case 'forcedUP':
    case 'stalledUP':
      return 'seeding';
    case 'pausedUP':
    case 'pausedDL':
      return 'paused';
    case 'queuedUP':
    case 'queuedDL':
    case 'moving':
      return 'queued';
    case 'checkingUP':
    case 'checkingDL':
    case 'checkingResumeData':
      return 'verifying';
    case 'error':
    case 'missingFiles':
      return 'error';
    default:
      return 'error';
  }
}

function toTorrent(value: unknown): DownloadClientTorrent | null {
  const torrent = asRecord(value);
  const id = torrent.hash;
  const name = torrent.name;
  if (typeof id !== 'string' || id.length === 0 || typeof name !== 'string') {
    return null;
  }
  const progress = typeof torrent.progress === 'number' ? torrent.progress : 0;
  const category = torrent.category;
  const hashV1 = torrent.infohash_v1;
  return {
    id,
    // Hybrid torrents: `hash` is the truncated v2 hash. The field is empty
    // for a v2-only torrent and absent on daemons that predate it.
    ...(typeof hashV1 === 'string' && hashV1 !== '' && hashV1 !== id
      ? { infoHashV1: hashV1 }
      : {}),
    name,
    status: mapQbittorrentState(torrent.state),
    // qBittorrent already reports progress as a 0..1 fraction.
    progress: Math.min(1, Math.max(0, progress)),
    downloadPath: typeof torrent.save_path === 'string' ? torrent.save_path : null,
    category: typeof category === 'string' && category.length > 0 ? category : null,
    addedAt: unixToIso(torrent.added_on),
    completedAt: unixToIso(torrent.completion_on),
  };
}

function toFile(value: unknown): DownloadClientFile | null {
  const { name, size, progress, priority } = asRecord(value);
  if (typeof name !== 'string' || name.length === 0 || typeof size !== 'number') {
    return null;
  }
  return {
    name,
    size,
    // Priority 0 is "do not download".
    complete: priority !== 0 && typeof progress === 'number' && progress >= 1,
  };
}

/**
 * Parses the info hash out of a magnet URI. The add endpoint returns no
 * identity, but a well-formed magnet's hash is already known to us;
 * base32 btih links and .torrent URLs yield null.
 */
function magnetInfoHash(link: string): string | null {
  const match = BTIH_HEX.exec(link);
  if (!match || !match[1]) {
    return null;
  }
  return match[1].toLowerCase();
}

/**
 * Extracts the session cookie from a login response. The cookie name is
 * daemon-configurable, so the name=value pair goes back out under whatever
 * name the daemon chose.
 */
function sessionCookieFrom(res: FetchResponse): string | null {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) {
    return null;
  }
  const pair = setCookie.split(';')[0]?.trim();
  return pair && pair.includes('=') ? pair : null;
}

/** Builds the multipart/form-data body the add endpoint expects. Field
 *  values must not carry CR/LF — the service rejects those at the request
 *  boundary. */
function multipartBody(fields: Array<[string, string]>): string {
  const parts = fields.map(
    ([name, value]) =>
      `--${ADD_BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
  return `${parts.join('')}--${ADD_BOUNDARY}--\r\n`;
}

export function createQbittorrentClient(options: DownloadClientOptions): DownloadClient {
  const base = options.url.replace(/\/+$/, '');
  // The daemon checks Origin against the Host it receives; deriving Origin
  // from the configured base keeps the two in agreement.
  const origin = new URL(base).origin;
  const credentials =
    options.username && options.password
      ? { username: options.username, password: options.password }
      : null;
  // Set once the login succeeds; the service builds one client per
  // operation, so a session never outlives its call chain.
  let cookie: string | null = null;
  let loggedIn = false;

  async function rawFetch(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string },
  ): Promise<FetchResponse> {
    try {
      return await options.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
    } catch (error) {
      throw new DownloadClientRpcError(classifyFetchError(error).message ?? 'unreachable');
    }
  }

  async function login(): Promise<void> {
    const body = new URLSearchParams({
      username: credentials?.username ?? '',
      password: credentials?.password ?? '',
    }).toString();
    const res = await rawFetch(`${base}/${API_PREFIX}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: origin,
      },
      body,
    });
    if (res.status === 204) {
      // 5.2+: success is a bare 204.
      cookie = sessionCookieFrom(res);
      return;
    }
    if (res.status === 401 || res.status === 403) {
      throw new DownloadClientRpcError('unauthorized');
    }
    if (res.status !== 200) {
      throw new DownloadClientRpcError(`unexpected_status_${res.status}`);
    }
    const verdict = (await res.text()).trim().toLowerCase();
    if (verdict === 'ok.' || verdict === 'ok') {
      cookie = sessionCookieFrom(res);
      return;
    }
    if (verdict === 'fails.' || verdict === 'fails') {
      throw new DownloadClientRpcError('unauthorized');
    }
    throw new DownloadClientRpcError('unexpected_response');
  }

  async function ensureSession(): Promise<void> {
    if (!credentials || loggedIn) {
      return;
    }
    await login();
    loggedIn = true;
  }

  /** One authenticated API call; 401/403 and other non-2xx never return. */
  async function api(
    path: string,
    init: { method?: string; contentType?: string; body?: string } = {},
  ): Promise<FetchResponse> {
    await ensureSession();
    const headers: Record<string, string> = { Origin: origin };
    if (cookie) {
      headers.Cookie = cookie;
    }
    if (init.contentType !== undefined) {
      headers['Content-Type'] = init.contentType;
    }
    const res = await rawFetch(`${base}/${API_PREFIX}/${path}`, {
      method: init.method ?? 'GET',
      headers,
      ...(init.body !== undefined ? { body: init.body } : {}),
    });
    if (res.status === 401 || res.status === 403) {
      throw new DownloadClientRpcError('unauthorized');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new DownloadClientRpcError(`unexpected_status_${res.status}`);
    }
    return res;
  }

  async function postForm(path: string, fields: Record<string, string>): Promise<void> {
    // stop/start/delete answer 200 whatever the torrent list looked like;
    // only transport and auth failures surface.
    await api(path, {
      method: 'POST',
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams(fields).toString(),
    });
  }

  return {
    async probe() {
      try {
        const res = await api('app/version');
        const version = (await res.text()).trim();
        return { ok: true, version: version.length > 0 ? version : undefined };
      } catch (error) {
        return error instanceof DownloadClientRpcError
          ? { ok: false, message: error.code }
          : { ok: false, message: 'unreachable' };
      }
    },

    async addTorrent(spec: TorrentAddSpec): Promise<TorrentAddOutcome> {
      await ensureSession();
      const fields: Array<[string, string]> = [['urls', spec.link]];
      if (spec.path !== undefined) {
        fields.push(['savepath', spec.path]);
      }
      if (spec.category !== undefined) {
        fields.push(['category', spec.category]);
      }
      if (spec.paused === true) {
        fields.push(['stopped', 'true']);
      }
      if (spec.seedRatioLimit !== undefined) {
        fields.push(['ratioLimit', String(spec.seedRatioLimit)]);
      }
      if (spec.seedLimitMinutes !== undefined) {
        // The add endpoint takes the idle-seeding limit in minutes and
        // the fields exist since API 2.8.1; older daemons ignore unknown
        // multipart fields — the best-effort posture covers them.
        fields.push(['seedingTimeLimit', String(spec.seedLimitMinutes)]);
      }
      const headers: Record<string, string> = {
        Origin: origin,
        'Content-Type': `multipart/form-data; boundary=${ADD_BOUNDARY}`,
      };
      if (cookie) {
        headers.Cookie = cookie;
      }
      const res = await rawFetch(`${base}/${API_PREFIX}/torrents/add`, {
        method: 'POST',
        headers,
        body: multipartBody(fields),
      });
      // 5.2+ reports the outcome through the status code; older versions
      // answer 200 whether or not the torrent was already present.
      if (res.status === 409) {
        return { id: magnetInfoHash(spec.link), name: null, duplicate: true };
      }
      if (res.status === 415) {
        throw new DownloadClientRpcError('invalid_torrent_file');
      }
      if (res.status === 401 || res.status === 403) {
        throw new DownloadClientRpcError('unauthorized');
      }
      if (res.status !== 200 && res.status !== 202) {
        throw new DownloadClientRpcError(`unexpected_status_${res.status}`);
      }
      return { id: magnetInfoHash(spec.link), name: null, duplicate: false };
    },

    async listTorrents() {
      const res = await api('torrents/info');
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new DownloadClientRpcError('unexpected_response');
      }
      if (!Array.isArray(body)) {
        throw new DownloadClientRpcError('unexpected_response');
      }
      const torrents: DownloadClientTorrent[] = [];
      for (const entry of body) {
        const torrent = toTorrent(entry);
        // hash/name are core fields — a malformed entry means the daemon
        // is not speaking the expected dialect; surface it rather than
        // silently dropping content from the list (mirrors Transmission).
        if (torrent === null) {
          throw new DownloadClientRpcError('unexpected_response');
        }
        torrents.push(torrent);
      }
      return torrents;
    },

    async listFiles(id) {
      // content_path would be cheaper, but for a multi-file torrent without
      // a root folder it is the shared save path itself.
      const res = await api(`torrents/files?${new URLSearchParams({ hash: id }).toString()}`);
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new DownloadClientRpcError('unexpected_response');
      }
      if (!Array.isArray(body)) {
        throw new DownloadClientRpcError('unexpected_response');
      }
      return body.map((entry) => {
        const file = toFile(entry);
        if (file === null) {
          throw new DownloadClientRpcError('unexpected_response');
        }
        return file;
      });
    },

    async pause(ids) {
      await postForm('torrents/stop', { hashes: ids.join('|') });
    },

    async resume(ids) {
      await postForm('torrents/start', { hashes: ids.join('|') });
    },

    async remove(ids) {
      // No deleteFiles: the import pipeline (#32) moves or hardlinks the
      // data out of the download directory before anything is removed —
      // mirrors the Transmission client's no-delete-local-data rule.
      await postForm('torrents/delete', { hashes: ids.join('|') });
    },
  };
}