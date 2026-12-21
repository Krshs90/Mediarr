/**
 * Torznab provider (M17 slice B, #242): the #77 torznab client wrapped in
 * the provider contract. Search behavior is searchTorznab, unchanged; the
 * probe is its minimal-search form (#79).
 */
import { searchTorznab } from '../clients.js';
import { indexerFailureCode, probeSearchRequest, type IndexerProvider } from './contract.js';

export const torznabProvider: IndexerProvider = {
  protocol: 'torznab',
  search(request, deps) {
    return searchTorznab(request, deps.fetchImpl);
  },
  async probe(config, deps) {
    try {
      await searchTorznab(probeSearchRequest(config), deps.fetchImpl);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: indexerFailureCode(error) };
    }
  },
};
