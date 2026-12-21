/**
 * Scraper definition contract (M17 slice D, #244). A definition describes
 * one scraped site — search endpoint template, row/field mappings,
 * pagination budget and the optional per-media-type category mapping — so
 * the scraper provider never branches per site. Definitions are
 * code-owned and code-reviewed (slice F, #246, fills in the real sites):
 * there is no user-authored selector, so the only injection surface is the
 * query string, which the provider URL-encodes.
 */

/**
 * One field mapping. For html definitions `selector` is a CSS selector
 * within the result row and `attr` reads an attribute instead of the text
 * content. For json definitions `selector` is a dot path into the item
 * object (`attr` is unused — json values are read directly). `capture`
 * post-processes whatever the mapping extracted, in both formats.
 */
export interface ScraperFieldMapping {
  selector: string;
  attr?: string;
  /**
   * An optional extraction regex (M17 slice F, #246): the first capture
   * group of the first match becomes the value; no match yields null —
   * the never-guess posture (#77). Sites carry identities embedded in
   * larger strings — an info hash inside a magnet href, a size beside a
   * nested mobile duplicate — and the definition declares the extraction
   * the way it declares selectors. The regex is code-reviewed like every
   * other definition field; keep it linear (no nested quantifiers).
   */
  capture?: string;
}

/**
 * The pagination strategy: when `searchPath` carries a `{page}`
 * placeholder, the provider fetches pages 1..maxRequests and stops early
 * on a page that yields zero rows. `maxRequests` is the hard per-search
 * request budget — a site (or a challenge wall) that keeps answering with
 * rows can never drive unbounded work (#244).
 */
export interface ScraperPagination {
  maxRequests: number;
}

export interface ScraperDefinition {
  /** Stable site id — what an indexer row's `definition` column stores. */
  id: string;
  /** Human-readable name for the settings UI. */
  displayName: string;
  /**
   * Canonical site URL. Goes through the normalizeIndexerUrl SSRF posture
   * (http(s), no userinfo, no fragment — enforced for every built-in
   * definition in definitions/registry.test.ts); it seeds the settings
   * UI's base-URL field. The stored row's baseUrl wins (a mirror
   * override), and that is what requests go through.
   */
  defaultBaseUrl: string;
  /**
   * Search endpoint template relative to the base URL. `{query}` is
   * required and URL-encoded by the provider; `{page}` enables pagination
   * (see ScraperPagination); `{category}` is replaced with the site's
   * category value for the searched media type — the empty string when
   * the definition maps none.
   */
  searchPath: string;
  format: 'html' | 'json';
  /**
   * The site is known to throw Cloudflare challenges at non-browser
   * clients (M17 slice E, #245). When a FlareSolverr solver is configured,
   * this definition's searches and probes go through the solver from the
   * start; with no solver configured the definition behaves exactly as
   * before. Real sites declare it as they are verified (slice F, #246).
   */
  needsSolver?: boolean;
  /**
   * An optional template the mapped downloadUrl value is expanded through
   * before the grabbable-link gate (M17 slice F, #246): `{value}` is
   * replaced by the mapped (and captured, if declared) text. Sites that
   * expose a bare info hash instead of a link — the apibay-style JSON API
   * — declare `magnet:?xt=urn:btih:{value}` so their rows carry a
   * grabbable magnet like every other provider shape. The expanded value
   * goes through the same resolveDownloadUrl gate: a template cannot
   * smuggle a non-grabbable link past it.
   */
  downloadUrlTemplate?: string;
  /** html: CSS selector matching a result row within each fetched page. */
  rowsSelector?: string;
  /** json: dot path to the items array; omitted = the parsed body IS the array. */
  itemsPath?: string;
  fields: {
    title: ScraperFieldMapping;
    /**
     * The grabbable link — a magnet: URI or an href resolving to an
     * http(s) .torrent download. A definition that maps a comments-page
     * href yields rows the grab layer rejects (isGrabbableLink, M10); the
     * framework stays neutral about what a site exposes.
     */
    downloadUrl: ScraperFieldMapping;
    /**
     * Size — raw byte count or human text ("1.5 GB"); unparseable text
     * stays null, never guessed.
     */
    size?: ScraperFieldMapping;
    /** Seeder/leecher counts as text; only pure numbers map ("1.2k" stays null). */
    seeders?: ScraperFieldMapping;
    leechers?: ScraperFieldMapping;
    /** Stable row identity for cross-indexer dedupe; null when absent. */
    guid?: ScraperFieldMapping;
  };
  /**
   * Optional per-media-type category mapping (module id → the site's
   * category value) feeding the `{category}` placeholder. Category
   * auto-detection beyond this explicit mapping is out of scope (#244).
   */
  categories?: Record<string, string | number>;
  pagination?: ScraperPagination;
}