import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { IndexerRelease, IndexerSearchResponse } from '@mediarr/shared';
import {
  formatReleaseSize,
  releaseSearchErrorText,
  releaseSearchFailureNote,
  seedersLabel,
} from '../lib/media-helpers';

const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40';

const grabbedButtonClass =
  'rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-1.5 text-sm text-emerald-300 transition hover:bg-emerald-900/40 disabled:opacity-40';

/**
 * The grab capability (issue #29): present for admins on modules whose grab
 * route is wired — every release row then offers a Grab button with
 * per-release feedback. Absent leaves the link-only row (movies until
 * #145).
 */
export interface ReleaseGrabCapability {
  grab: (release: IndexerRelease) => Promise<unknown>;
  /** Renders the failure under the row it happened on. */
  errorText: (error: unknown) => string;
  /** Fires after a successful grab — the caller refreshes its grab history. */
  onGrabbed?: () => void;
}

export interface ReleaseSearchPanelProps {
  /** The prefilled query — the movie's or series' title. */
  initialQuery: string;
  /** Input placeholder, e.g. "Movie title…". */
  placeholder: string;
  /** The guidance line under the heading; names the module's query shape. */
  guidance: string;
  /** The module's release-search API call (TV or movies — issue #140/#38). */
  search: (query: string) => Promise<IndexerSearchResponse>;
  /** The grab capability, when the page wires one (#29). */
  grab?: ReleaseGrabCapability;
}

/**
 * Release search across the configured indexers (issue #140, the search
 * half of #29): the fan-out service from M4 #78, user-scoped like the rest
 * of the module's reads. With a grab capability wired (issue #29 — the
 * admin half), every release row offers its download link AND a Grab button
 * that pushes the release to the module's download client. Extracted from
 * the TV detail page (#125) so the movie detail page (#38) renders the same
 * panel over its own search endpoint.
 */
export function ReleaseSearchPanel({
  initialQuery,
  placeholder,
  guidance,
  search,
  grab,
}: ReleaseSearchPanelProps) {
  const [query, setQuery] = useState(initialQuery);

  // Wrapped, not referenced directly: react-query hands mutationFn extra
  // arguments, and only the query string belongs to the API call.
  const searchMutation = useMutation({
    mutationFn: (q: string) => search(q),
  });

  // One mutation backs every row's Grab button: react-query keeps the last
  // call's variables, so per-row feedback compares against them — a stale
  // result never renders on the wrong row, and a fresh search (new result
  // objects) clears the feedback.
  const grabMutation = useMutation({
    mutationFn: (release: IndexerRelease) => {
      // The button only renders with the capability present; the guard
      // keeps the closure total.
      if (grab === undefined) {
        return Promise.resolve(null);
      }
      return grab.grab(release);
    },
    onSuccess: () => {
      grab?.onGrabbed?.();
    },
  });

  const result = searchMutation.data;
  const failureNote = result === undefined ? null : releaseSearchFailureNote(result.errors);

  return (
    <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
      <div>
        <h2 className="text-lg font-semibold">Search releases</h2>
        <p className="text-sm text-zinc-500">{guidance}</p>
      </div>

      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = query.trim();
          if (trimmed !== '') {
            searchMutation.mutate(trimmed);
          }
        }}
      >
        <input
          aria-label="Release search query"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={placeholder}
          className="w-full max-w-sm rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-indigo-500"
        />
        <button
          type="submit"
          disabled={query.trim() === '' || searchMutation.isPending}
          // Distinct accessible name: the identify panel above has its own
          // "Search" button and both can be on screen at once.
          aria-label="Search releases"
          className={secondaryButtonClass}
        >
          Search
        </button>
      </form>

      {searchMutation.isError && (
        <p className="text-sm text-red-400">{releaseSearchErrorText(searchMutation.error)}</p>
      )}

      {result !== undefined && (
        <>
          {failureNote !== null && (
            <p className="text-sm text-amber-400">{failureNote}</p>
          )}
          {result.results.length === 0 && (
            <p className="text-sm text-zinc-500">No releases found.</p>
          )}
          {result.results.length > 0 && (
            <ul className="divide-y divide-zinc-800">
              {result.results.map((release, index) => (
                <li key={`${release.guid ?? release.downloadUrl}-${index}`} className="flex items-center gap-3 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-zinc-200">{release.title}</p>
                    <p className="text-xs text-zinc-500">
                      {formatReleaseSize(release.size)} · {seedersLabel(release.seeders)}
                      {release.category === null ? '' : ` · cat ${release.category}`}
                    </p>
                    {grab !== undefined &&
                      grabMutation.isError &&
                      grabMutation.variables === release && (
                        <p className="text-xs text-red-400">
                          {grab.errorText(grabMutation.error)}
                        </p>
                      )}
                  </div>
                  {grab !== undefined && (
                    <button
                      type="button"
                      disabled={grabMutation.isPending}
                      onClick={() => grabMutation.mutate(release)}
                      className={
                        grabMutation.isSuccess && grabMutation.variables === release
                          ? grabbedButtonClass
                          : secondaryButtonClass
                      }
                    >
                      {grabMutation.isPending && grabMutation.variables === release
                        ? 'Grabbing…'
                        : grabMutation.isSuccess && grabMutation.variables === release
                          ? 'Grabbed'
                          : 'Grab'}
                    </button>
                  )}
                  <a
                    href={release.downloadUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={secondaryButtonClass}
                  >
                    Download
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}