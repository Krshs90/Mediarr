// Indexer management (M4, issues #79/#80) + the indexer form — moved
// verbatim from the old monolithic Settings.tsx into the Infrastructure
// tab (issue #206).
import { useState, type FormEvent } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type {
  IndexerDefinitionDto,
  IndexerDto,
  IndexerProtocol,
  IndexerRequest,
} from '@mediarr/shared';
import {
  INDEXER_PROTOCOL_LABEL,
  indexerCategoriesText,
  indexerErrorText,
  indexerHealthText,
  indexerRefetchInterval,
  indexerTestResultText,
  inputClass,
  labelClass,
  parseIndexerCategories,
  secondaryButtonClass,
} from './helpers';

export function IndexersManager() {
  const queryClient = useQueryClient();
  // The server checks a just-saved indexer in the background; polling picks
  // that outcome up. Polling pauses when the tab is hidden (react-query
  // default).
  const indexers = useQuery({
    queryKey: ['indexers'],
    queryFn: api.indexers,
    refetchInterval: (query) => indexerRefetchInterval(query.state.data),
  });
  // Built-in scraper definitions (#244) feed the definition picker and the
  // site label on scraper rows.
  const definitions = useQuery({
    queryKey: ['indexer-definitions'],
    queryFn: api.indexerDefinitions,
  });
  const definitionNames = new Map(
    (definitions.data ?? []).map((definition) => [definition.id, definition.displayName]),
  );
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<IndexerDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The manual probe's outcome, shown on its row until the next action.
  const [probeOutcome, setProbeOutcome] = useState<{
    id: string;
    text: string;
    ok: boolean;
  } | null>(null);

  const unhealthy = (indexers.data ?? []).filter(
    (indexer) => indexer.enabled && indexer.health !== null && !indexer.health.ok,
  );

  // Switching rows remounts the form, which would drop the pending save's
  // error and list refetch — so Edit waits for the save to settle.
  const savePending = useIsMutating({ mutationKey: ['save-indexer'] }) > 0;

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteIndexer(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testIndexer(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      {indexers.isError && (
        <p className="text-sm text-red-400">{indexerErrorText(indexers.error)}</p>
      )}

      {indexers.data?.length === 0 && !showForm && (
        <p className="text-sm text-zinc-400">
          No indexers configured yet. Add a Torznab, Newznab, RSS or scraper indexer to enable
          release searches.
        </p>
      )}

      {unhealthy.length > 0 && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {unhealthy.length === 1
            ? `${unhealthy[0]?.name} is unhealthy.`
            : `${unhealthy.length} indexers are unhealthy.`}{' '}
          Results below are from the last health check — run Test to re-check now.
        </div>
      )}

      <ul className="space-y-2">
        {indexers.data?.map((indexer) => {
          return (
            <li
              key={indexer.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{indexer.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {INDEXER_PROTOCOL_LABEL[indexer.protocol]}
                  </span>
                  {!indexer.enabled && (
                    <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      disabled
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {/* Feed indexers carry no category vocabulary (#243) and
                   scraper rows carry a definition instead (#244) — the
                   category summary would misdescribe both. */}
                  {indexer.protocol === 'scraper'
                    ? `${indexer.baseUrl} · ${
                        indexer.definition !== null
                          ? (definitionNames.get(indexer.definition) ?? indexer.definition)
                          : 'no definition'
                      }`
                    : indexer.protocol === 'rss'
                      ? indexer.baseUrl
                      : `${indexer.baseUrl} · ${indexerCategoriesText(indexer.categories)}`}
                </p>
                {!indexer.enabled ? (
                  <p className="text-xs text-zinc-500">
                    Disabled — skipped by searches and health checks
                  </p>
                ) : indexer.health ? (
                  <p
                    className={`text-xs ${indexer.health.ok ? 'text-emerald-400' : 'text-red-400'}`}
                  >
                    {indexerHealthText(indexer.health)}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-500">Not checked yet</p>
                )}
                {probeOutcome !== null && probeOutcome.id === indexer.id && (
                  <p className={`text-xs ${probeOutcome.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                    {probeOutcome.text}
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={testMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    setProbeOutcome(null);
                    testMutation.mutate(indexer.id, {
                      // The probe result is persisted server-side; refetch so
                      // the health line is the single source of truth.
                      onSuccess: (result) => {
                        setProbeOutcome({
                          id: indexer.id,
                          text: indexerTestResultText(result),
                          ok: result.ok,
                        });
                        queryClient.invalidateQueries({ queryKey: ['indexers'] });
                      },
                      onError: (error) => setActionError(indexerErrorText(error)),
                    });
                  }}
                >
                  Test
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={savePending}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(indexer);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                  disabled={deleteMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    deleteMutation.mutate(indexer.id, {
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['indexers'] }),
                      onError: (error) => setActionError(indexerErrorText(error)),
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        // Keyed by the edited row: the form seeds its state from `initial`
        // once, so switching Edit targets must remount it (#279).
        <IndexerForm
          key={editing?.id ?? 'new'}
          initial={editing}
          definitions={definitions.data ?? []}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add indexer
        </button>
      )}
    </div>
  );
}

function IndexerForm({
  initial,
  definitions,
  onSaved,
  onCancel,
}: {
  initial: IndexerDto | null;
  /** Built-in scraper definitions (#244) the picker lists. */
  definitions: IndexerDefinitionDto[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [protocol, setProtocol] = useState<IndexerProtocol>(initial?.protocol ?? 'torznab');
  const [definitionId, setDefinitionId] = useState(initial?.definition ?? '');
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [categoriesInput, setCategoriesInput] = useState(
    initial !== null ? initial.categories.join(', ') : '',
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  // Feed indexers (#243) keyless-public first: no key field (the stored-key
  // slot stays reserved for a future private-feed decision) and no category
  // field (raw feeds carry no category vocabulary — relevance comes from
  // which feed is configured).
  const isRss = protocol === 'rss';
  // Scraper rows (#244) are public-site shapes like feeds: no key field
  // (definitions carry no auth) and no category field (the definition's
  // per-media-type mapping drives the search URL).
  const isScraper = protocol === 'scraper';
  const activeDefinition = definitions.find((definition) => definition.id === definitionId);
  const urlPlaceholder = isRss
    ? 'https://tracker.example.org/rss?cat=5040'
    : isScraper
      ? (activeDefinition?.defaultBaseUrl ?? 'https://tracker.example.org')
      : 'https://indexers.example.org/api';

  const saveMutation = useMutation({
    mutationKey: ['save-indexer'],
    mutationFn: (body: IndexerRequest) =>
      initial ? api.updateIndexer(initial.id, body) : api.createIndexer(body),
  });

  // A blank API key creates a public (keyless) indexer; on edit it keeps
  // the stored one.
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (isScraper && definitionId === '') {
      setError('Pick a site definition.');
      return;
    }
    // Scraper (#244) and RSS (#243) rows carry no categories: skip the hidden
    // field so stale text can't leak into the request or block saving.
    let categories: number[] = [];
    if (!isScraper && !isRss) {
      const parsed = parseIndexerCategories(categoriesInput);
      if (!parsed.ok) {
        setError('Category ids must be positive integers, separated by commas.');
        return;
      }
      categories = parsed.categories;
    }
    const request: IndexerRequest = { name, protocol, baseUrl, categories, enabled };
    if (isScraper) {
      request.definition = definitionId;
    }
    if (apiKey !== '') {
      request.apiKey = apiKey;
    }
    saveMutation.mutate(request, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['indexers'] });
        onSaved();
      },
      onError: (err) => setError(indexerErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add indexer'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="indexer-name" className={labelClass}>
            Name
          </label>
          <input
            id="indexer-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="indexer-protocol" className={labelClass}>
            Protocol
          </label>
          <select
            id="indexer-protocol"
            value={protocol}
            onChange={(event) => setProtocol(event.target.value as IndexerProtocol)}
            className={inputClass}
          >
            <option value="torznab">Torznab</option>
            <option value="newznab">Newznab</option>
            <option value="rss">RSS</option>
            <option value="scraper">Scraper</option>
          </select>
        </div>
      </div>

      {isScraper && (
        <div>
          <label htmlFor="indexer-definition" className={labelClass}>
            Site definition
          </label>
          <select
            id="indexer-definition"
            value={definitionId}
            required
            className={inputClass}
            onChange={(event) => {
              const nextId = event.target.value;
              setDefinitionId(nextId);
              // Seeding the base URL: on create the definition's default
              // site fills the field (the user can still point it at a
              // mirror); on edit the stored URL wins.
              if (initial === null) {
                const next = definitions.find((definition) => definition.id === nextId);
                if (next !== undefined) {
                  setBaseUrl(next.defaultBaseUrl);
                }
              }
            }}
          >
            <option value="" disabled>
              Select a definition…
            </option>
            {definitions.map((definition) => (
              <option key={definition.id} value={definition.id}>
                {definition.displayName}
                {definition.needsSolver === true ? ' (Cloudflare-protected)' : ''}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-zinc-500">
            Built-in, curated definitions ship with Mediarr. The base URL
            starts at the definition&apos;s default site — change it to point
            at a mirror.
          </p>
          {activeDefinition?.needsSolver === true && (
            <p className="mt-1 text-xs text-amber-400">
              Cloudflare-protected site — when a solver is configured
              (Infrastructure → Cloudflare solver), this definition&apos;s
              requests go through FlareSolverr.
            </p>
          )}
          {activeDefinition?.categories !== undefined && (
            <p className="mt-1 text-xs text-zinc-500">
              Searches narrow by media type:{' '}
              {Object.entries(activeDefinition.categories)
                .map(([mediaType, value]) => `${mediaType} → ${String(value)}`)
                .join(', ')}
              . Unmapped media types search every category.
            </p>
          )}
        </div>
      )}

      <div>
        <label htmlFor="indexer-url" className={labelClass}>
          {isRss ? 'Feed URL' : 'Base URL'}
        </label>
        <input
          id="indexer-url"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          required
          type="url"
          placeholder={urlPlaceholder}
          className={inputClass}
        />
        {isRss && (
          <p className="mt-1 text-xs text-zinc-500">
            The tracker&apos;s public RSS feed. Query parameters (e.g. category feeds) are
            allowed; results are filtered client-side.
          </p>
        )}
      </div>

      {!isRss && !isScraper && (
        <div>
          <label htmlFor="indexer-api-key" className={labelClass}>
            API key{' '}
            {initial !== null
              ? '(leave blank to keep the stored one)'
              : '(optional — public indexers need none)'}
          </label>
          <input
            id="indexer-api-key"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            autoComplete="off"
            className={inputClass}
          />
        </div>
      )}

      {!isRss && !isScraper && (
        <div>
          <label htmlFor="indexer-categories" className={labelClass}>
            Categories
          </label>
          <input
            id="indexer-categories"
            value={categoriesInput}
            onChange={(event) => setCategoriesInput(event.target.value)}
            placeholder="e.g. 5000, 5030, 5040"
            className={inputClass}
          />
          <p className="mt-1 text-xs text-zinc-500">
            Torznab/Newznab category ids. Leave empty to search every category of each media
            type.
          </p>
        </div>
      )}

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
          className="rounded border-zinc-700 bg-zinc-800"
        />
        Enabled — include this indexer in searches and health checks
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

