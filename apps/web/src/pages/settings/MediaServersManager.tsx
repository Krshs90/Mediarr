// Media-server management + connection testing — moved verbatim from the
// old monolithic Settings.tsx into the Infrastructure tab (issue #206).
import { useState, type FormEvent } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type {
  MediaServerDto,
  MediaServerRequest,
  MediaServerTestResult,
  MediaServerType,
} from '@mediarr/shared';
import {
  apiErrorText,
  healthText,
  inputClass,
  labelClass,
  secondaryButtonClass,
  testResultText,
  TYPE_LABEL,
} from './helpers';

export function MediaServersManager() {
  const queryClient = useQueryClient();
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<MediaServerDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const unhealthy = (servers.data ?? []).filter(
    (server) => server.health !== null && !server.health.ok,
  );

  // Switching rows remounts the form, which would drop the pending save's
  // error and list refetch — so Edit waits for the save to settle.
  const savePending = useIsMutating({ mutationKey: ['save-media-server'] }) > 0;

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteMediaServer(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testMediaServer(id),
  });
  const syncLibrariesMutation = useMutation({
    mutationFn: (id: string) => api.triggerMediaServerSync(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      {servers.isError && (
        <p className="text-sm text-red-400">{apiErrorText(servers.error)}</p>
      )}

      {servers.data?.length === 0 && !showForm && (
        <p className="text-sm text-zinc-400">
          No media servers connected yet. Add a Plex or Jellyfin server to start syncing
          libraries.
        </p>
      )}

      {unhealthy.length > 0 && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {unhealthy.length === 1
            ? `${unhealthy[0]?.name} is unhealthy.`
            : `${unhealthy.length} media servers are unhealthy.`}{' '}
          Results below are from the last health check — run Test to re-check now.
        </div>
      )}

      <ul className="space-y-2">
        {servers.data?.map((server) => {
          return (
            <li
              key={server.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{server.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {TYPE_LABEL[server.type]}
                  </span>
                </div>
                <p className="truncate text-xs text-zinc-500">{server.url}</p>
                {server.health ? (
                  <p
                    className={`text-xs ${server.health.ok ? 'text-emerald-400' : 'text-red-400'}`}
                  >
                    {healthText(server.health)}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-500">Not checked yet</p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={syncLibrariesMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    syncLibrariesMutation.mutate(server.id, {
                      // Discovery runs as a background job; the Libraries
                      // section polls and picks the new rows up on its next
                      // refetch.
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['libraries'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
                    });
                  }}
                >
                  Sync libraries
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={testMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    testMutation.mutate(server.id, {
                      // The test result is persisted server-side; refetch so
                      // the health line is the single source of truth.
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['media-servers'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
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
                    setEditing(server);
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
                    deleteMutation.mutate(server.id, {
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['media-servers'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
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
        <ServerForm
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
          Add media server
        </button>
      )}
    </div>
  );
}

function ServerForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: MediaServerDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<MediaServerType>(initial?.type ?? 'plex');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<MediaServerTestResult | null>(null);

  const saveMutation = useMutation({
    mutationKey: ['save-media-server'],
    mutationFn: (body: MediaServerRequest) =>
      initial
        ? api.updateMediaServer(initial.id, body)
        : api.createMediaServer(body),
  });
  const testMutation = useMutation({
    mutationFn: (body: MediaServerRequest) => api.testMediaServerConfig(body),
  });
  const testSavedMutation = useMutation({
    mutationFn: (id: string) => api.testMediaServer(id),
    // The test result is persisted server-side; refetch so the row's health
    // line follows it. Set here, not on mutate(), so it still runs when the
    // form closes before the probe ends.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['media-servers'] });
    },
  });

  // Empty credential fields are omitted: on create the server rejects with
  // credential_required; on edit the stored credential is kept.
  function buildRequest(): MediaServerRequest {
    const request: MediaServerRequest = { name, type, url };
    if (token) request.token = token;
    if (type === 'jellyfin') {
      if (username) request.username = username;
      if (password) request.password = password;
    }
    return request;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(buildRequest(), {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['media-servers'] });
        onSaved();
      },
      onError: (err) => setError(apiErrorText(err)),
    });
  }

  function handleTest() {
    setError(null);
    const hasNewCredential =
      Boolean(token) || (type === 'jellyfin' && (Boolean(username) || Boolean(password)));
    const unchangedTarget = initial !== null && initial.type === type && initial.url === url;
    // Only reuse the stored credential when URL and type are unchanged so it
    // can never be sent to a different host (#295).
    if (unchangedTarget && !hasNewCredential) {
      testSavedMutation.mutate(initial.id, {
        onSuccess: (result) => setTestResult(result),
        onError: (err) => {
          setTestResult(null);
          setError(apiErrorText(err));
        },
      });
      return;
    }
    testMutation.mutate(buildRequest(), {
      onSuccess: (result) => setTestResult(result),
      onError: (err) => {
        setTestResult(null);
        setError(apiErrorText(err));
      },
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add media server'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="server-name" className={labelClass}>
            Name
          </label>
          <input
            id="server-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="server-type" className={labelClass}>
            Type
          </label>
          <select
            id="server-type"
            value={type}
            onChange={(event) => setType(event.target.value as MediaServerType)}
            className={inputClass}
          >
            <option value="plex">Plex</option>
            <option value="jellyfin">Jellyfin</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="server-url" className={labelClass}>
          URL
        </label>
        <input
          id="server-url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          required
          type="url"
          placeholder={type === 'plex' ? 'http://plex.local:32400' : 'http://jellyfin.local:8096'}
          className={inputClass}
        />
      </div>

      {type === 'plex' ? (
        <div>
          <label htmlFor="server-token" className={labelClass}>
            Plex token {initial ? '(leave blank to keep the stored one)' : ''}
          </label>
          <input
            id="server-token"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            className={inputClass}
          />
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <label htmlFor="server-token" className={labelClass}>
              Jellyfin API key {initial ? '(leave blank to keep the stored one)' : ''}
            </label>
            <input
              id="server-token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              className={inputClass}
            />
          </div>
          <p className="text-xs text-zinc-500">
            Or sign in with a Jellyfin user — Mediarr exchanges the password for an API token
            and stores only the token, encrypted.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="server-username" className={labelClass}>
                Username
              </label>
              <input
                id="server-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="off"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="server-password" className={labelClass}>
                Password
              </label>
              <input
                id="server-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                type="password"
                autoComplete="off"
                className={inputClass}
              />
            </div>
          </div>
        </div>
      )}

      {testResult && (
        <p className={`text-sm ${testResult.ok ? 'text-emerald-400' : 'text-red-400'}`}>
          {testResultText(testResult)}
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

