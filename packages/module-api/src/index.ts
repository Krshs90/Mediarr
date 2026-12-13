import type { Router } from 'express';
import type { MediarrDb } from '@mediarr/db';
import type { IndexerSearchResponse } from '@mediarr/shared';

/**
 * Minimal logging surface modules may use. The server adapts pino to this,
 * so modules never depend on a logging library directly.
 */
export interface MediarrLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface ModuleDescriptor {
  /** Stable machine id, e.g. "tv", "movies", "music", "books", "games". */
  id: string;
  /** Human-readable name shown in the UI. */
  name: string;
  version: string;
  description: string;
}

export interface IndexerSearchQuery {
  query: string;
  /** Media module id the search is for ('tv', …); mapped to indexer categories server-side. */
  mediaType: string;
  limit?: number;
}

/**
 * Cross-module indexer search capability (issue #78) — the in-process
 * equivalent of Prowlarr's app sync. Optional on ModuleContext: modules
 * whose server didn't wire it answer 503 from their search routes.
 */
export interface IndexerSearch {
  search(query: IndexerSearchQuery): Promise<IndexerSearchResponse>;
}

export interface ModuleContext {
  db: MediarrDb;
  logger: MediarrLogger;
  /** Enqueues a background job and returns the job id. */
  enqueueJob(jobName: string, data: unknown): Promise<string>;
  /** Indexer search fan-out (M4, issue #78); absent when the server wires no search. */
  indexerSearch?: IndexerSearch;
}

/**
 * The contract every media module (TV, Movies, Music, Books, Games) implements.
 * Modules are registered with the server at startup and mounted under
 * /api/v1/modules/:moduleId.
 */
export interface MediarrModule {
  readonly descriptor: ModuleDescriptor;
  createRouter(ctx: ModuleContext): Router;
  onStartup?(ctx: ModuleContext): Promise<void>;
}