/**
 * Connectivity probes for Plex and Jellyfin.
 *
 * Every failure maps to a static reason code — response bodies, URLs and
 * credentials never flow into messages, mirroring the config-error rule in
 * apps/server/src/config.ts. `fetchImpl` is injectable so probes are testable
 * without a live server.
 */

export interface FetchResponse {
  status: number;
  headers: {
    get(name: string): string | null;
    /** One entry per Set-Cookie header; `get` joins them with commas. */
    getSetCookie?(): string[];
  };
  json(): Promise<unknown>;
  /** Plex speaks XML; the library walkers (issue #62) need the raw text. */
  text(): Promise<string>;
}

export type HttpFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<FetchResponse>;

export const PROBE_TIMEOUT_MS = 10_000;

/**
 * Jellyfin 12.x moved device identity and API auth into the standard
 * `Authorization` header — `MediaBrowser Client="…", …, Token="…"` — and
 * rejects the legacy `X-Emby-Token` (verified against Jellyfin 12.4 for
 * issue #64). Older servers authenticate with `X-Emby-Token`, so both are
 * sent; each server ignores whatever it does not understand.
 */
const JELLYFIN_DEVICE_INFO =
  'MediaBrowser Client="Mediarr", Device="Mediarr Server", DeviceId="mediarr-server", Version="1.0.0"';

/** Auth headers for authenticated Jellyfin API calls, 10.x and 12.x alike. */
export function jellyfinAuthHeaders(token: string): Record<string, string> {
  return {
    'X-Emby-Token': token,
    Authorization: `${JELLYFIN_DEVICE_INFO}, Token="${token}"`,
  };
}

export interface ProbeOutcome {
  ok: boolean;
  serverName?: string;
  version?: string;
  /** Static reason code: unreachable, timeout, unauthorized, invalid_credentials, unexpected_status_<n>. */
  message?: string;
}

export interface ExchangeOutcome extends ProbeOutcome {
  /** Present when ok — the Jellyfin API token to store (encrypted). */
  token?: string;
}

function fail(message: string): ProbeOutcome {
  return { ok: false, message };
}

/** Maps a thrown fetch error to the static codes shared by probes and walkers. */
export function classifyFetchError(error: unknown): ProbeOutcome {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return fail('timeout');
  }
  return fail('unreachable');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Validates a Plex token against the server's library API. Plex returns
 * 401 for an invalid X-Plex-Token and reports the platform version in the
 * X-Plex-Version response header.
 */
export async function probePlex(
  baseUrl: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<ProbeOutcome> {
  let res: FetchResponse;
  try {
    res = await fetchImpl(`${baseUrl}/library/sections`, {
      headers: { 'X-Plex-Token': token },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    return classifyFetchError(error);
  }
  if (res.status === 401 || res.status === 403) {
    return fail('unauthorized');
  }
  if (res.status < 200 || res.status >= 300) {
    return fail(`unexpected_status_${res.status}`);
  }
  const version = res.headers.get('x-plex-version');
  return { ok: true, version: isNonEmptyString(version) ? version : undefined };
}

/**
 * Validates a Jellyfin API key/token and collects server identity from the
 * authenticated /System/Info response. /Users/me is deliberately not used:
 * dashboard API keys are not attached to a user, so Jellyfin 12.4 answers
 * them there with 400 (and 401 to the legacy X-Emby-Token alone), while
 * /System/Info accepts both API keys and user access tokens (verified
 * against a real 12.4 server, #81).
 */
export async function probeJellyfin(
  baseUrl: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<ProbeOutcome> {
  try {
    const res = await fetchImpl(`${baseUrl}/System/Info`, {
      headers: jellyfinAuthHeaders(token),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) {
      return fail('unauthorized');
    }
    if (res.status < 200 || res.status >= 300) {
      return fail(`unexpected_status_${res.status}`);
    }
    const body = asRecord(await res.json());
    const serverName = isNonEmptyString(body.ServerName) ? body.ServerName : undefined;
    const version = isNonEmptyString(body.Version) ? body.Version : undefined;
    return { ok: true, serverName, version };
  } catch (error) {
    return classifyFetchError(error);
  }
}

/**
 * Exchanges Jellyfin username/password for an API token so only the token is
 * ever stored. The password is sent once and never persisted or logged.
 */
export async function exchangeJellyfinToken(
  baseUrl: string,
  username: string,
  password: string,
  fetchImpl: HttpFetch,
): Promise<ExchangeOutcome> {
  let res: FetchResponse;
  try {
    res = await fetchImpl(`${baseUrl}/Users/AuthenticateByName`, {
      method: 'POST',
      // Jellyfin 12.x throws without device identity in `Authorization`, and
      // its DTO field is `Pw` — never `Password` (verified against 12.4, #64).
      headers: { 'Content-Type': 'application/json', Authorization: JELLYFIN_DEVICE_INFO },
      body: JSON.stringify({ Username: username, Pw: password }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    return classifyFetchError(error);
  }
  if (res.status === 401 || res.status === 403) {
    return fail('invalid_credentials');
  }
  if (res.status < 200 || res.status >= 300) {
    return fail(`unexpected_status_${res.status}`);
  }
  const body = asRecord(await res.json());
  const accessToken = body.AccessToken;
  if (!isNonEmptyString(accessToken)) {
    return fail('unexpected_response');
  }
  const user = asRecord(body.User);
  const serverName = isNonEmptyString(user.Name) ? user.Name : undefined;
  return { ok: true, token: accessToken, serverName };
}