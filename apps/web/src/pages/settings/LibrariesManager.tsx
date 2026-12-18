// Library discovery/sync rows — moved verbatim from the old monolithic
// Settings.tsx into the Infrastructure tab (issue #206).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { MediaLibraryDto } from '@mediarr/shared';
import { apiErrorText, MODULE_LABEL, secondaryButtonClass, syncErrorText } from './helpers';

export function LibrariesManager() {
  const queryClient = useQueryClient();
  // Sync jobs run asynchronously; polling keeps rows and statuses live —
  // faster while anything is mid-flight, slower when idle. Polling pauses
  // when the tab is hidden (react-query default).
  const libraries = useQuery({
    queryKey: ['libraries'],
    queryFn: api.libraries,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((library) => library.syncState === 'syncing') ? 2_000 : 5_000,
  });
  // Shares the media-servers cache with MediaServersManager, so this is free
  // and only used to label which server a library lives on.
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const [actionError, setActionError] = useState<string | null>(null);

  const serverNameById = new Map((servers.data ?? []).map((server) => [server.id, server.name]));

  const syncMutation = useMutation({
    mutationFn: (id: string) => api.triggerLibrarySync(id),
  });

  function syncStatus(library: MediaLibraryDto): { text: string; className: string } {
    if (library.syncState === 'syncing') {
      return { text: 'Syncing…', className: 'animate-pulse text-indigo-400' };
    }
    if (library.syncState === 'error') {
      return { text: `Failed — ${syncErrorText(library.lastError)}`, className: 'text-red-400' };
    }
    if (library.lastSyncAt === null) {
      return { text: 'Never synced', className: 'text-zinc-500' };
    }
    return {
      text: `Synced · ${new Date(library.lastSyncAt).toLocaleString()}`,
      className: 'text-emerald-400',
    };
  }

  return (
    <div className="space-y-4">
      {libraries.isError && (
        <p className="text-sm text-red-400">{apiErrorText(libraries.error)}</p>
      )}

      {libraries.data?.length === 0 && (
        <p className="text-sm text-zinc-400">
          No libraries yet. Connect a media server above and press Sync libraries to discover
          them.
        </p>
      )}

      <ul className="space-y-2">
        {libraries.data?.map((library) => {
          const status = syncStatus(library);
          const serverName = serverNameById.get(library.mediaServerId);
          return (
            <li
              key={library.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{library.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {library.contentType}
                  </span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {library.moduleId === null
                      ? 'No module'
                      : (MODULE_LABEL[library.moduleId] ?? library.moduleId)}
                  </span>
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {library.itemCount} items
                  {serverName === undefined ? '' : ` · on ${serverName}`}
                </p>
                <p className={`text-xs ${status.className}`}>{status.text}</p>
              </div>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={
                  library.syncState === 'syncing' ||
                  (syncMutation.isPending && syncMutation.variables === library.id)
                }
                onClick={() => {
                  setActionError(null);
                  syncMutation.mutate(library.id, {
                    // The trigger only queues the job; refetch so the row shows
                    // the syncing state and the poll picks up the outcome.
                    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['libraries'] }),
                    onError: (error) => setActionError(apiErrorText(error)),
                  });
                }}
              >
                Sync now
              </button>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}
    </div>
  );
}

