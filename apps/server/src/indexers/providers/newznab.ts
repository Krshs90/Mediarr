/**
 * Newznab provider (M17 slice B, #242): the #77 newznab client wrapped in
 * the provider contract. Newznab and Torznab share the api?t= wire core
 * today; the separate provider keeps per-protocol divergence (category
 * vocabularies, endpoint quirks, non-search health probes) a local change.
 */
import { searchNewznab } from '../clients.js';
import { indexerFailureCode, probeSearchRequest, type IndexerProvider } from './contract.js';

export const newznabProvider: IndexerProvider = {
  protocol: 'newznab',
  search(request, deps) {
    return searchNewznab(request, deps.fetchImpl);
  },
  async probe(config, deps) {
    try {
      await searchNewznab(probeSearchRequest(config), deps.fetchImpl);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: indexerFailureCode(error) };
    }
  },
};
