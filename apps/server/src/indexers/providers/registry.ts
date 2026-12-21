/**
 * Provider registry (M17 slice B, #242): the single dispatch point by
 * protocol id. Adding a protocol is one import plus one entry here — the
 * fan-out (search.ts), the probe (service.ts) and the health sweep
 * resolve through resolveProvider and never branch inline again.
 */
import { newznabProvider } from './newznab.js';
import { rssProvider } from './rss.js';
import { scraperProvider } from './scraper.js';
import { torznabProvider } from './torznab.js';
import type { IndexerProvider } from './contract.js';

const providers: ReadonlyMap<string, IndexerProvider> = new Map([
  [torznabProvider.protocol, torznabProvider],
  [newznabProvider.protocol, newznabProvider],
  [rssProvider.protocol, rssProvider],
  // The scraper framework (M17 slice D, #244): one provider behind the
  // code-owned definition registry — slice F (#246) adds sites as
  // definition files, never as new providers.
  [scraperProvider.protocol, scraperProvider],
]);

/**
 * Resolves the provider for a protocol id; undefined = none. The API/DB
 * enum gates writes to registered protocols today, so a miss means a
 * corrupted row — or a protocol whose provider has not landed yet.
 * Callers map a miss to the static code 'unsupported_protocol'.
 */
export function resolveProvider(protocol: string): IndexerProvider | undefined {
  return providers.get(protocol);
}
