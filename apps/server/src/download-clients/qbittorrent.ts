/**
 * qBittorrent Web API client (issue #31).
 *
 * Speaks qBittorrent's v2 Web API (`/api/v2/...`, present since 4.1; the
 * per-version behaviour below was verified against the 4.6 and 5.x
 * sources and the project's WebAPI_Changelog):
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
 * - 5.0 renamed pause/resume to stop/start, the add-time "paused" field
 *   to "stopped", and the pausedUP/pausedDL states to stoppedUP/
 *   stoppedDL (#284). The client speaks both dialects: the add form
 *   carries `paused` and `stopped` side by side — each daemon reads its
 *   own and ignores the other — and the control endpoints try the 5.x
 *   pair first, falling back to the 4.x pair on the 404 its router
 *   answers an unknown action with.
 * - The add endpoint takes multipart/form-data. Versions before 5.2
 *   answer 200 with an "Ok."/"Fails." body — "Fails." means the daemon
 *   refused the add (or already carried the torrent), and a magnet's
 *   info hash confirms which by listing torrents. 5.2+ reports the
 *   outcome through status codes (202 pending, 409 nothing added, 415
 *   invalid file) and a JSON body. The client parses no torrent identity
 *   from any of them, so the add outcome's id comes from a magnet's info
 *   hash when there is one.
 * - The add-time idle-seeding limit exists from 4.6. Older daemons only
 *   know the total seeding time, so the limit goes out as that instead —
 *   dropping it would leave their torrents seeding without any limit.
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

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** The Web API version of 4.6.0 — the first to read `inactiveSeedingTimeLimit`. */
const IDLE_LIMIT_API_VERSION = [2, 9, 2] as const;

/**
 * qBittorrent's string states onto the normalized set. Active transfer
 * phases — including metadata fetching (metaDL and its forced variant)
 * and disk allocation (allocating) — map to 'downloading'; resting states
 * map to their nearest counterpart ('moving' is a transient relocation,
 * so 'queued'). 5.0 renamed the paused states to the stopped ones —
 * both generations of the deliberate-stop state land on 'paused'. An
 * unnameable state surfaces as 'error': the daemon reporting one is
 * worth showing, not hiding.
 */
export function mapQbittorrentState(state: unknown): TorrentStatus {
  switch (state) {
    case 'downloading':
    case 'metaDL':
    case 'forcedMetaDL':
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
    case 'stoppedUP':
    case 'stoppedDL':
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

/** A base32 v1 info hash (32 characters, 160 bits) as 40 hex digits. */
function base32ToHex(value: string): string {
  let bits = '';
  for (const char of value) {
    bits += BASE32_ALPHABET.indexOf(char).toString(2).padStart(5, '0');
  }
  return (bits.match(/.{4}/g) ?? []).map((nibble) => parseInt(nibble, 2).toString(16)).join('');
}

/**
 * The info hashes a magnet URI names, as the ids qBittorrent lists
 * torrents under: v1 (hex or base32) first, then v2, which it truncates
 * to 40 digits. The add endpoint returns no identity, but a well-formed
 * magnet's hash is already known to us. Empty for .torrent URLs and for
 * magnets no daemon could parse either.
 */
function magnetInfoHashes(link: string): string[] {
  if (!/^magnet:/i.test(link)) {
    return [];
  }
  const v1: string[] = [];
  const v2: string[] = [];
  for (const [key, value] of new URLSearchParams(link.slice(link.indexOf('?') + 1))) {
    // A magnet naming several hashes may number them: xt.1, xt.2.
    const name = key.toLowerCase();
    if (name !== 'xt' && !name.startsWith('xt.')) {
      continue;
    }
    const topic = value.toLowerCase();
    const hex = /^urn:btih:([0-9a-f]{40})$/.exec(topic)?.[1];
    const base32 = /^urn:btih:([a-z2-7]{32})$/.exec(topic)?.[1];
    // 1220 is the multihash prefix: SHA-256, 32 bytes.
    const sha256 = /^urn:btmh:1220([0-9a-f]{64})$/.exec(topic)?.[1];
    if (hex !== undefined) {
      v1.push(hex);
    } else if (base32 !== undefined) {
      v1.push(base32ToHex(base32));
    } else if (sha256 !== undefined) {
      v2.push(sha256.slice(0, 40));
    }
  }
  return [...v1, ...v2];
}

/** Whether a dotted version is at least `minimum`; null when it is not a version. */
function isVersionAtLeast(version: string, minimum: readonly number[]): boolean | null {
  const segments = version.split('.');
  if (!segments.every((segment) => /^\d+$/.test(segment))) {
    return null;
  }
  const parts = segments.map(Number);
  for (const [index, wanted] of minimum.entries()) {
    const part = parts.at(index) ?? 0;
    if (part !== wanted) {
      return part > wanted;
    }
  }
  return true;
}

/** The names qBittorrent gives its session cookie. */
const SESSION_COOKIE_PATTERN = /^(?:SID|QBT_SID_[^=]*)=/;

/** Splits joined Set-Cookie headers; the comma inside an Expires date is not followed by a name=. */
const JOINED_COOKIE_SEPARATOR = /,(?=\s*[^\s;,=]+=)/;

/**
 * Extracts the session cookie from a login response, as the name=value pair
 * to send back. A reverse proxy or auth layer may set cookies of its own
 * (#387), so qBittorrent's names win; the first cookie is the fallback for
 * a daemon that uses another name.
 */
function sessionCookieFrom(res: FetchResponse): string | null {
  const setCookies =
    res.headers.getSetCookie?.() ??
    res.headers.get('set-cookie')?.split(JOINED_COOKIE_SEPARATOR) ??
    [];
  const pairs = setCookies
    .map((setCookie) => setCookie.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.includes('='));
  return pairs.find((pair) => SESSION_COOKIE_PATTERN.test(pair)) ?? pairs[0] ?? null;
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
    // stop/start/pause/resume/delete answer 200 whatever the torrent list
    // looked like; only transport and auth failures surface.
    await api(path, {
      method: 'POST',
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams(fields).toString(),
    });
  }

  /**
   * 5.0 replaced the pause/resume endpoints with stop/start; 4.x has
   * none of the 5.x names, and its router answers an unknown action with
   * 404 (#284). The 5.x pair goes out first — the current daemon
   * generation — with the 4.x pair as the 404 fallback. A 404 from a
   * valid endpoint cannot mean "torrent missing": unknown hashes are
   * skipped, not errored.
   */
  async function postTorrentAction(
    path5: string,
    path4: string,
    fields: Record<string, string>,
  ): Promise<void> {
    try {
      await postForm(path5, fields);
    } catch (error) {
      if (error instanceof DownloadClientRpcError && error.code === 'unexpected_status_404') {
        await postForm(path4, fields);
        return;
      }
      throw error;
    }
  }

  /** The full torrent listing — shared by the list operation and the
   *  pre-5.2 add verification (#284). */
  async function listAll(): Promise<DownloadClientTorrent[]> {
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
  }

  /**
   * The add field that carries the seed-time limit. The version is asked
   * for only when there is a limit to send, and a daemon that won't name
   * one is taken for a current one: the limit is best-effort and never
   * fails the add.
   */
  async function seedTimeLimitField(): Promise<string> {
    let version = '';
    try {
      version = (await (await api('app/webapiVersion')).text()).trim();
    } catch {
      // Whatever is wrong with the daemon, the add itself reports it.
    }
    return isVersionAtLeast(version, IDLE_LIMIT_API_VERSION) === false
      ? 'seedingTimeLimit'
      : 'inactiveSeedingTimeLimit';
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
        // 4.x reads `paused`; 5.0 renamed the field to `stopped` and
        // ignores the old name (#284). Both go out — each daemon picks
        // up its own and discards the other.
        fields.push(['paused', 'true'], ['stopped', 'true']);
      }
      if (spec.seedRatioLimit !== undefined) {
        fields.push(['ratioLimit', String(spec.seedRatioLimit)]);
      }
      if (spec.seedLimitMinutes !== undefined) {
        // The idle-seeding limit is `inactiveSeedingTimeLimit`, in
        // minutes — `seedingTimeLimit` caps the TOTAL seeding time
        // (#284), and is all a daemon before 4.6 has to offer.
        fields.push([await seedTimeLimitField(), String(spec.seedLimitMinutes)]);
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
      // 5.2+ reports the outcome through the status code and a JSON
      // body; older versions answer 200 with an "Ok."/"Fails." body.
      const hashes = magnetInfoHashes(spec.link);
      const id = hashes[0] ?? null;
      if (res.status === 409) {
        return { id, name: null, duplicate: true };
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
      if (res.status === 200) {
        // A pre-5.2 daemon answers a refused add — or one it already
        // carried — with 200 and "Fails." (#284); the 5.2+ JSON body
        // never reads as a verdict. Nor does a body that breaks off: the
        // daemon answered 200, and failing the add here would leave a
        // downloading torrent without its grab record.
        let verdict = '';
        try {
          verdict = (await res.text()).trim().toLowerCase();
        } catch {
          // Taken as accepted.
        }
        if (verdict === 'fails.' || verdict === 'fails') {
          if (id !== null) {
            // A magnet's hash is known: the listing says whether the
            // daemon carried it already or refused the add. Hybrid
            // torrents list under the v2 hash, so v1 matches too.
            const carried = (await listAll()).some(
              (torrent) =>
                hashes.includes(torrent.id) ||
                (torrent.infoHashV1 !== undefined && hashes.includes(torrent.infoHashV1)),
            );
            if (carried) {
              return { id, name: null, duplicate: true };
            }
          }
          // A URL add carries no hash to verify against — surface the
          // refusal instead of reporting an add that did not happen.
          throw new DownloadClientRpcError('add_rejected');
        }
      }
      return { id, name: null, duplicate: false };
    },

    async listTorrents() {
      return listAll();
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
      await postTorrentAction('torrents/stop', 'torrents/pause', { hashes: ids.join('|') });
    },

    async resume(ids) {
      await postTorrentAction('torrents/start', 'torrents/resume', { hashes: ids.join('|') });
    },

    async remove(ids) {
      // No deleteFiles: the import pipeline (#32) moves or hardlinks the
      // data out of the download directory before anything is removed —
      // mirrors the Transmission client's no-delete-local-data rule.
      await postForm('torrents/delete', { hashes: ids.join('|') });
    },
  };
}