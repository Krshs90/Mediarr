/**
 * RSS provider (M17 slice C, #243): native public-tracker feeds. Raw RSS
 * 2.0 carries no server-side search — the provider fetches the configured
 * feed URL verbatim (it may carry query parameters, e.g. category feeds)
 * and filters items client-side, so a feed indexer is never category-gated
 * (#78's intersection applies to category-aware providers only; this
 * provider declares categoryAware: false).
 *
 * Parsing reuses the clients.ts wire primitives — the same parser
 * configuration, the RSS 2.0 structure check and the coercing helpers;
 * only the item mapping is protocol-specific.
 */
import type { IndexerRelease } from '@mediarr/shared';
import {
  asNonNegativeInt,
  asRecord,
  asString,
  attrMap,
  fetchFeed,
  firstNumber,
  parseRssItems,
  type XmlRecord,
} from '../clients.js';
import { indexerFailureCode, type IndexerProvider } from './contract.js';

/**
 * The grabbable link (#243): the enclosure url (the .torrent download),
 * then a torznab-style magneturl attribute, then a magnet carried by the
 * item's <link>. Items with none of them can't be grabbed and are dropped
 * — unlike the Torznab/Newznab chain there is no comments-page fallback:
 * a raw feed's detail page is not a download, and the grab layer would
 * reject it anyway (isGrabbableLink, M10).
 */
function rssDownloadUrl(item: XmlRecord, attrs: Map<string, string>): string | null {
  const enclosureUrl = asString(asRecord(item['enclosure'])['@_url']);
  if (enclosureUrl !== null) {
    return enclosureUrl;
  }
  const magnetAttr = attrs.get('magneturl');
  if (magnetAttr !== undefined) {
    return magnetAttr;
  }
  const link = asString(item['link']);
  return link !== null && link.startsWith('magnet:') ? link : null;
}

function toRssRelease(item: XmlRecord): IndexerRelease | null {
  const title = asString(item['title']);
  const attrs = attrMap(item);
  const downloadUrl = rssDownloadUrl(item, attrs);
  if (title === null || downloadUrl === null) {
    return null;
  }
  const enclosure = asRecord(item['enclosure']);
  return {
    title,
    // RSS 2.0 carries the byte count in the enclosure length; a <size>
    // element wins when a feed carries both (the wire core's chain).
    size: firstNumber(item['size'], enclosure['@_length']),
    seeders: asNonNegativeInt(attrs.get('seeders')),
    leechers: asNonNegativeInt(attrs.get('leechers')),
    downloadUrl,
    guid: asString(item['guid']),
    // Raw feeds label categories as text ("TV Shows"); only a numeric id
    // maps, everything else stays null (the never-guess posture).
    category: firstNumber(item['category'], attrs.get('category')),
  };
}

/**
 * Client-side query filtering (#243): raw feeds carry no `q` parameter, so
 * the search query becomes a title filter — every whitespace-separated
 * token must appear, case-insensitively, in the release title. A title
 * missing any query token never passes.
 */
function titleMatchesQuery(title: string, query: string): boolean {
  const haystack = title.toLowerCase();
  return query
    .split(/\s+/)
    .filter((token) => token !== '')
    .every((token) => haystack.includes(token.toLowerCase()));
}

export const rssProvider: IndexerProvider = {
  protocol: 'rss',
  // Raw feeds carry no category vocabulary: relevance comes from which
  // feed the user configures, so the #78 intersection gate must not skip
  // feed indexers (search.ts consults this flag).
  categoryAware: false,
  async search(request, deps) {
    // The feed URL is fetched verbatim — no api path, no t/q/cat/limit
    // parameters (raw feeds answer none of them). A stored key is not
    // sent: the slot is reserved for a future private-feed decision
    // (#243); hasKey still classifies a 401/403 per #240.
    const xml = await fetchFeed(request.baseUrl, deps.fetchImpl, request.apiKey !== undefined);
    const matched = parseRssItems(xml)
      .map(toRssRelease)
      .filter((release): release is IndexerRelease => release !== null)
      .filter((release) => titleMatchesQuery(release.title, request.query));
    // The limit is a client-side slice here — there is no advisory server
    // parameter to honor (the wire core needs one only because feeds vary).
    return request.limit === undefined ? matched : matched.slice(0, request.limit);
  },
  async probe(config, deps) {
    try {
      // Probe = fetch + parse (#243): a structurally valid feed — even an
      // empty one — proves connectivity and the response shape end to end.
      parseRssItems(
        await fetchFeed(config.baseUrl, deps.fetchImpl, config.apiKey !== undefined),
      );
      return { ok: true };
    } catch (error) {
      return { ok: false, message: indexerFailureCode(error) };
    }
  },
};