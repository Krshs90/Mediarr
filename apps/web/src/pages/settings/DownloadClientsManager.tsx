// Download-client management + connection testing + acquisition defaults
// (M10, issue #33) — the Infrastructure tab's download-clients section.
// Mirrors the IndexersManager/MediaServersManager pattern: list with health,
// per-row Test/Edit/Delete, and a form with an unsaved-config probe.
import { useState, type FormEvent } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import {
  ROOT_FOLDER_MODULE,
  type DownloadAcquisitionDefaults,
  type DownloadAcquisitionDefaultsRequest,
  type DownloadClientDto,
  type DownloadClientRequest,
  type DownloadClientTestResult,
  type DownloadClientType,
  type RemotePathMapping,
  type RootFolderModule,
} from '@mediarr/shared';
import {
  DOWNLOAD_CLIENT_TYPE_LABEL,
  MODULE_LABEL,
  downloadClientErrorText,
  downloadClientHealthText,
  downloadClientTestResultText,
  downloadDefaultsErrorText,
  inputClass,
  labelClass,
  secondaryButtonClass,
} from './helpers';

export function DownloadClientsManager() {
  const queryClient = useQueryClient();
  const clients = useQuery({ queryKey: ['download-clients'], queryFn: api.downloadClients });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<DownloadClientDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The manual probe's outcome, shown on its row until the next action.
  const [probeOutcome, setProbeOutcome] = useState<{
    id: string;
    text: string;
    ok: boolean;
  } | null>(null);

  const unhealthy = (clients.data ?? []).filter(
    (client) => client.health !== null && !client.health.ok,
  );

  // Switching rows remounts the form, which would drop the pending save's
  // error and list refetch — so Edit waits for the save to settle.
  const savePending = useIsMutating({ mutationKey: ['save-download-client'] }) > 0;

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteDownloadClient(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testDownloadClient(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      {clients.isError && (
        <p className="text-sm text-red-400">{downloadClientErrorText(clients.error)}</p>
      )}

      {clients.data?.length === 0 && !showForm && (
        <p className="text-sm text-zinc-400">
          No download clients configured yet. Add a Transmission or qBittorrent client to enable
          grabbing.
        </p>
      )}

      {unhealthy.length > 0 && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {unhealthy.length === 1
            ? `${unhealthy[0]?.name} is unhealthy.`
            : `${unhealthy.length} download clients are unhealthy.`}{' '}
          Results below are from the last health check — run Test to re-check now.
        </div>
      )}

      <ul className="space-y-2">
        {clients.data?.map((client) => {
          return (
            <li
              key={client.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{client.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {DOWNLOAD_CLIENT_TYPE_LABEL[client.type]}
                  </span>
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {client.url}
                  {client.username !== null ? ` · ${client.username}` : ''}
                </p>
                {client.seedRatioLimit !== null || client.seedLimitMinutes !== null ? (
                  <p className="text-xs text-zinc-500">
                    Seed limits:{' '}
                    {[
                      client.seedRatioLimit !== null ? `ratio ${client.seedRatioLimit}` : null,
                      client.seedLimitMinutes !== null
                        ? `${client.seedLimitMinutes} min idle`
                        : null,
                    ]
                      .filter((part) => part !== null)
                      .join(' · ')}
                  </p>
                ) : null}
                {client.remotePathMappings.length > 0 ? (
                  <p className="text-xs text-zinc-500">
                    Remote path mappings: {client.remotePathMappings.length}
                  </p>
                ) : null}
                {client.health ? (
                  <p
                    className={`text-xs ${client.health.ok ? 'text-emerald-400' : 'text-red-400'}`}
                  >
                    {downloadClientHealthText(client.health)}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-500">Not checked yet</p>
                )}
                {probeOutcome !== null && probeOutcome.id === client.id && (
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
                    testMutation.mutate(client.id, {
                      // The probe result is persisted server-side; refetch so
                      // the health line is the single source of truth.
                      onSuccess: (result) => {
                        setProbeOutcome({
                          id: client.id,
                          text: downloadClientTestResultText(result),
                          ok: result.ok,
                        });
                        queryClient.invalidateQueries({ queryKey: ['download-clients'] });
                      },
                      onError: (error) => setActionError(downloadClientErrorText(error)),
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
                    setEditing(client);
                  }}
                >
                  Edit
                </button>
                <ConfirmDeleteButton
                  itemName={client.name}
                  consequence="Its grab history will also be removed."
                  disabled={deleteMutation.isPending}
                  onConfirm={() => {
                    setActionError(null);
                    deleteMutation.mutate(client.id, {
                      onSuccess: () => {
                        queryClient.invalidateQueries({ queryKey: ['download-clients'] });
                        // The deleted client may have been a module default.
                        queryClient.invalidateQueries({
                          queryKey: ['download-client-defaults'],
                        });
                      },
                      onError: (error) => setActionError(downloadClientErrorText(error)),
                    });
                  }}
                />
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        // Keyed by the edited row: the form seeds its state from `initial`
        // once, so switching Edit targets must remount it (#279).
        <ClientForm
          key={editing?.id ?? 'new'}
          initial={editing}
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
          Add download client
        </button>
      )}

      <div className="border-t border-zinc-800 pt-4">
        <h3 className="mb-1 text-sm font-semibold text-zinc-200">Module defaults</h3>
        <p className="mb-3 text-xs text-zinc-500">
          Which client grabs use by default for each module, and the category their torrents are
          tagged with. The category must classify to its own module so imported files land in the
          right place.
        </p>
        <DefaultsManager clients={clients.data ?? []} />
      </div>
    </div>
  );
}

/** The server's stored form of a URL, so equal addresses compare equal. */
function normalizeUrl(raw: string): string {
  try {
    return new URL(raw.trim()).href.replace(/\/+$/, '');
  } catch {
    return raw;
  }
}

function ClientForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: DownloadClientDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<DownloadClientType>(initial?.type ?? 'transmission');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [username, setUsername] = useState(initial?.username ?? '');
  const [password, setPassword] = useState('');
  // Seed-limit inputs are pre-filled from the stored row, so an empty field
  // on edit means "no limit" (the server clears on an explicit null).
  const [seedRatio, setSeedRatio] = useState(
    initial !== null && initial.seedRatioLimit !== null ? String(initial.seedRatioLimit) : '',
  );
  const [seedMinutes, setSeedMinutes] = useState(
    initial !== null && initial.seedLimitMinutes !== null ? String(initial.seedLimitMinutes) : '',
  );
  // Remote path mappings (#336): the stored list seeds the rows, and the
  // form always sends the full replacement list on save.
  const [mappings, setMappings] = useState<RemotePathMapping[]>(
    initial?.remotePathMappings ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<DownloadClientTestResult | null>(null);

  const saveMutation = useMutation({
    mutationKey: ['save-download-client'],
    mutationFn: (body: DownloadClientRequest) =>
      initial ? api.updateDownloadClient(initial.id, body) : api.createDownloadClient(body),
  });
  const testMutation = useMutation({
    mutationFn: (body: DownloadClientRequest) => api.testDownloadClientConfig(body),
  });
  const testSavedMutation = useMutation({
    mutationFn: (id: string) => api.testDownloadClient(id),
    // The probe result is persisted server-side; refetch so the row's health
    // line follows it. Set here, not on mutate(), so it still runs when the
    // form closes before the probe ends.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['download-clients'] });
    },
  });

  const passwordBlank = password === '';
  const hasStoredPassword = initial !== null && initial.username !== null;
  const keepingStoredPassword =
    hasStoredPassword && username === initial.username && passwordBlank;
  const targetUnchanged =
    initial !== null && initial.type === type && initial.url === normalizeUrl(url);

  /**
   * Builds the request, applying the field rules client-side: the credential
   * pair is all-or-nothing unless editing with the stored username unchanged
   * and password left blank (keeping the stored password). The stored password
   * only stays valid for the stored type and URL, so it is never sent to a
   * different host (#295) — the server enforces the same rule. Seed limits are
   * positive numbers (minutes whole); on edit an empty seed field sends an
   * explicit null — that is how a stored limit gets cleared.
   */
  function buildRequest(): { ok: true; request: DownloadClientRequest } | { ok: false; error: string } {
    if (hasStoredPassword && passwordBlank && !targetUnchanged) {
      return {
        ok: false,
        error: 'Changing the URL or type requires entering the username and password again.',
      };
    }
    if (!keepingStoredPassword && (username === '') !== (password === '')) {
      return { ok: false, error: 'A username and password are both required — or neither.' };
    }
    const request: DownloadClientRequest = { name, type, url };
    if (username !== '' && !keepingStoredPassword) request.username = username;
    // eslint-disable-next-line security/detect-possible-timing-attacks -- empty-string check on a user-typed field, not a secret comparison (same pattern as IndexersManager)
    if (password !== '') request.password = password;
    const ratio = seedRatio.trim();
    if (ratio !== '') {
      const parsed = Number(ratio);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { ok: false, error: 'The seed ratio limit must be a number greater than 0.' };
      }
      request.seedRatioLimit = parsed;
    } else if (initial !== null) {
      request.seedRatioLimit = null;
    }
    const minutes = seedMinutes.trim();
    if (minutes !== '') {
      const parsed = Number(minutes);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return { ok: false, error: 'The idle-seeding limit must be a whole number of minutes greater than 0.' };
      }
      request.seedLimitMinutes = parsed;
    } else if (initial !== null) {
      request.seedLimitMinutes = null;
    }
    // Remote path mappings (#336): fully empty rows are dropped (an
    // abandoned "Add mapping" click), half-filled rows are a form error;
    // the server enforces the remaining semantics (absolute paths,
    // unambiguous prefixes).
    const filled = mappings
      .map((mapping) => ({
        clientPath: mapping.clientPath.trim(),
        serverPath: mapping.serverPath.trim(),
      }))
      .filter((mapping) => mapping.clientPath !== '' || mapping.serverPath !== '');
    const seenClientPaths = new Set<string>();
    for (const mapping of filled) {
      if (mapping.clientPath === '' || mapping.serverPath === '') {
        return {
          ok: false,
          error: 'Every remote path mapping needs both a client path and a server path.',
        };
      }
      if (!mapping.clientPath.startsWith('/') || !mapping.serverPath.startsWith('/')) {
        return {
          ok: false,
          error: 'Remote path mappings must be absolute paths — both starting with /.',
        };
      }
      if (seenClientPaths.has(mapping.clientPath)) {
        return {
          ok: false,
          error: 'Two remote path mappings share the same client path.',
        };
      }
      seenClientPaths.add(mapping.clientPath);
    }
    request.remotePathMappings = filled;
    return { ok: true, request };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const built = buildRequest();
    if (!built.ok) {
      setError(built.error);
      return;
    }
    saveMutation.mutate(built.request, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['download-clients'] });
        onSaved();
      },
      onError: (err) => setError(downloadClientErrorText(err)),
    });
  }

  function handleTest() {
    setError(null);
    if (keepingStoredPassword && targetUnchanged) {
      testSavedMutation.mutate(initial.id, {
        onSuccess: (result) => setTestResult(result),
        onError: (err) => {
          setTestResult(null);
          setError(downloadClientErrorText(err));
        },
      });
      return;
    }
    const built = buildRequest();
    if (!built.ok) {
      setTestResult(null);
      setError(built.error);
      return;
    }
    testMutation.mutate(built.request, {
      onSuccess: (result) => setTestResult(result),
      onError: (err) => {
        setTestResult(null);
        setError(downloadClientErrorText(err));
      },
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add download client'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="download-client-name" className={labelClass}>
            Name
          </label>
          <input
            id="download-client-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="download-client-type" className={labelClass}>
            Type
          </label>
          <select
            id="download-client-type"
            value={type}
            onChange={(event) => setType(event.target.value as DownloadClientType)}
            className={inputClass}
          >
            <option value="transmission">Transmission</option>
            <option value="qbittorrent">qBittorrent</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="download-client-url" className={labelClass}>
          URL
        </label>
        <input
          id="download-client-url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          required
          type="url"
          placeholder={
            type === 'transmission' ? 'http://transmission.local:9091' : 'http://qbittorrent.local:8080'
          }
          className={inputClass}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="download-client-username" className={labelClass}>
            Username
          </label>
          <input
            id="download-client-username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="off"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="download-client-password" className={labelClass}>
            Password {initial !== null ? '(leave blank to keep the stored one)' : ''}
          </label>
          <input
            id="download-client-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            type="password"
            autoComplete="off"
            className={inputClass}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="download-client-seed-ratio" className={labelClass}>
            Seed ratio limit
          </label>
          <input
            id="download-client-seed-ratio"
            value={seedRatio}
            onChange={(event) => setSeedRatio(event.target.value)}
            type="number"
            min={0}
            step="any"
            placeholder="e.g. 2"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="download-client-seed-minutes" className={labelClass}>
            Idle-seeding limit (minutes)
          </label>
          <input
            id="download-client-seed-minutes"
            value={seedMinutes}
            onChange={(event) => setSeedMinutes(event.target.value)}
            type="number"
            min={1}
            step={1}
            placeholder="e.g. 300"
            className={inputClass}
          />
        </div>
      </div>
      <p className="text-xs text-zinc-500">
        Optional seeding limits for torrents grabbed to this client — leave empty for no limit.
        The idle limit stops a torrent once nobody has downloaded from it for that long; qBittorrent
        before 4.6 counts its total seeding time instead.
      </p>

      <div>
        <div className="flex items-center justify-between gap-2">
          <span className={labelClass}>Remote path mappings</span>
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() =>
              setMappings((current) => [...current, { clientPath: '', serverPath: '' }])
            }
          >
            Add mapping
          </button>
        </div>
        <p className="mb-2 text-xs text-zinc-500">
          Translate the paths this download client reports into the paths the Mediarr server sees —
          for clients whose container mounts your downloads elsewhere. The longest matching client
          path wins. Leave empty when both see the same files at the same paths.
        </p>
        {mappings.map((mapping, index) => (
          <div key={index} className="mb-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input
              aria-label={`Client path ${index + 1}`}
              value={mapping.clientPath}
              onChange={(event) =>
                setMappings((current) =>
                  current.map((entry, entryIndex) =>
                    entryIndex === index ? { ...entry, clientPath: event.target.value } : entry,
                  ),
                )
              }
              placeholder="/downloads/complete"
              maxLength={4096}
              className={inputClass}
            />
            <input
              aria-label={`Server path ${index + 1}`}
              value={mapping.serverPath}
              onChange={(event) =>
                setMappings((current) =>
                  current.map((entry, entryIndex) =>
                    entryIndex === index ? { ...entry, serverPath: event.target.value } : entry,
                  ),
                )
              }
              placeholder="/data/downloads/complete"
              maxLength={4096}
              className={inputClass}
            />
            <button
              type="button"
              aria-label={`Remove mapping ${index + 1}`}
              className={secondaryButtonClass}
              onClick={() =>
                setMappings((current) => current.filter((_, rowIndex) => rowIndex !== index))
              }
            >
              Remove
            </button>
          </div>
        ))}
      </div>

      {testResult && (
        <p className={`text-sm ${testResult.ok ? 'text-emerald-400' : 'text-red-400'}`}>
          {downloadClientTestResultText(testResult)}
        </p>
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={testMutation.isPending || testSavedMutation.isPending}
          onClick={handleTest}
        >
          Test connection
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function DefaultsManager({ clients }: { clients: DownloadClientDto[] }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['download-client-defaults'],
    queryFn: api.downloadClientDefaults,
  });
  const [draft, setDraft] = useState<DownloadAcquisitionDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (body: DownloadAcquisitionDefaultsRequest) => api.setDownloadClientDefaults(body),
  });

  // null until the query lands (or an error shows) — the render gate below
  // keeps the form off undefined data.
  const current = draft ?? query.data ?? null;

  function setDefaultClient(moduleId: RootFolderModule, value: string | null) {
    if (current === null) return;
    setDraft({
      ...current,
      defaultClients: { ...current.defaultClients, [moduleId]: value },
    });
    setSaved(false);
  }

  function setCategory(moduleId: RootFolderModule, value: string) {
    if (current === null) return;
    setDraft({
      ...current,
      categories: { ...current.categories, [moduleId]: value },
    });
    setSaved(false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (current === null) return;
    setError(null);
    const body: DownloadAcquisitionDefaultsRequest = {
      defaultClients: { ...current.defaultClients },
      categories: { ...current.categories },
    };
    for (const moduleId of ROOT_FOLDER_MODULE.options) {
      // An empty category input restores the module-id default (null clears).
      // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
      const category = body.categories?.[moduleId]?.trim() ?? '';
      // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
      body.categories![moduleId] = category === '' ? null : category;
    }
    saveMutation.mutate(body, {
      onSuccess: () => {
        setDraft(null);
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['download-client-defaults'] });
      },
      onError: (err) => setError(downloadDefaultsErrorText(err)),
    });
  }

  if (current === null) {
    return query.isError ? (
      <p className="text-sm text-red-400">{downloadDefaultsErrorText(query.error)}</p>
    ) : (
      <p className="text-sm text-zinc-400">Loading defaults…</p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {ROOT_FOLDER_MODULE.options.map((moduleId) => {
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
          const clientValue = current.defaultClients[moduleId] ?? '';
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
          const categoryValue = current.categories[moduleId];
          return (
            <div key={moduleId} className="rounded-lg border border-zinc-800 bg-zinc-900 p-3">
              {/* eslint-disable-next-line security/detect-object-injection -- fixed module-label record keyed by ROOT_FOLDER_MODULE options */}
              <p className="mb-2 text-sm font-medium text-zinc-200">{MODULE_LABEL[moduleId]}</p>
              <div className="space-y-2">
                <div>
                  <label
                    htmlFor={`defaults-client-${moduleId}`}
                    className={labelClass}
                  >
                    Default client
                  </label>
                  <select
                    id={`defaults-client-${moduleId}`}
                    value={clientValue}
                    onChange={(event) =>
                      setDefaultClient(moduleId, event.target.value === '' ? null : event.target.value)
                    }
                    className={inputClass}
                  >
                    <option value="">No default</option>
                    {clients.map((client) => (
                      <option key={client.id} value={client.id}>
                        {client.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor={`defaults-category-${moduleId}`}
                    className={labelClass}
                  >
                    Category
                  </label>
                  <input
                    id={`defaults-category-${moduleId}`}
                    value={categoryValue}
                    onChange={(event) => setCategory(moduleId, event.target.value)}
                    placeholder={`default: ${moduleId}`}
                    maxLength={100}
                    className={inputClass}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm text-emerald-400">
          Defaults saved.
        </p>
      )}

      <button
        type="submit"
        disabled={saveMutation.isPending}
        className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
      >
        Save defaults
      </button>
    </form>
  );
}