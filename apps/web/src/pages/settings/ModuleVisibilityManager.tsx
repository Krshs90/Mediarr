// Module visibility (issue #166) — the General tab's Modules section: one
// switch per module that hides it from the navigation, the dashboard cards
// and its settings tab. Hiding is presentational (direct URLs, module APIs
// and background jobs keep working) and the setting is global — stored
// server-side and applied to every user, per the issue's decision.
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ModuleVisibilityRequest } from '@mediarr/shared';
import { api } from '../../lib/api';
import { WEB_ONLY_MODULES } from './module-config';
import { moduleVisibilityErrorText } from './helpers';

export function ModuleVisibilityManager() {
  const queryClient = useQueryClient();
  const modules = useQuery({ queryKey: ['modules'], queryFn: api.modules });
  const visibility = useQuery({
    queryKey: ['module-visibility'],
    queryFn: api.moduleVisibility,
  });
  const [error, setError] = useState<string | null>(null);
  const saveMutation = useMutation({
    // Wrapped so react-query's mutation context never reaches the api
    // client — the codebase's manager pattern.
    mutationFn: (body: ModuleVisibilityRequest) => api.setModuleVisibility(body),
    // Each PUT replaces the whole list, so quick toggles are sent in order.
    scope: { id: 'module-visibility' },
    // Here rather than on mutate(), whose callbacks only run for the latest
    // call: every stored list must reach the cache, even when a newer toggle
    // is already waiting.
    onSuccess: (saved) => {
      queryClient.setQueryData(['module-visibility'], saved);
      // The nav, the dashboard cards and the settings tabs all read
      // this key — one invalidation refreshes every surface.
      void queryClient.invalidateQueries({ queryKey: ['module-visibility'] });
    },
  });

  const hidden = visibility.data?.hidden ?? [];
  // The list being saved, so a second quick toggle builds on the first. Null
  // when no save is pending: the query cache is the source of truth then.
  const pendingHiddenRef = useRef<string[] | null>(null);
  const currentHidden = pendingHiddenRef.current ?? hidden;
  // The registry says which modules exist; any web-only stubs (none since
  // #213 removed the games stub) join the list so the setting can hide
  // them too — an id the registry already knows never appears twice.
  const registryRows = (modules.data ?? []).map((mod) => ({ id: mod.id, name: mod.name }));
  const registryIds = new Set(registryRows.map((row) => row.id));
  const rows = [...registryRows, ...WEB_ONLY_MODULES.filter((mod) => !registryIds.has(mod.id))];

  function handleToggle(moduleId: string) {
    setError(null);
    const base = pendingHiddenRef.current ?? hidden;
    const next = base.includes(moduleId)
      ? base.filter((id) => id !== moduleId)
      : [...base, moduleId];
    pendingHiddenRef.current = next;
    saveMutation.mutate(
      { hidden: next },
      {
        onError: (err) => setError(moduleVisibilityErrorText(err)),
        // Only the latest toggle's callbacks run, so nothing is pending now.
        onSettled: () => {
          pendingHiddenRef.current = null;
        },
      },
    );
  }

  if (visibility.isError || modules.isError) {
    return (
      <p className="text-sm text-red-400">
        {moduleVisibilityErrorText(visibility.error ?? modules.error)}
      </p>
    );
  }

  const loading = visibility.isLoading || modules.isLoading;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        Hide the media types you do not use. Hidden modules disappear from the
        navigation, the dashboard and their settings tab — direct links, module
        APIs and background jobs keep working. The setting is global: it applies
        to every user.
      </p>
      {loading && <p className="text-sm text-zinc-500">Loading modules…</p>}
      <ul className="max-w-md space-y-2">
        {rows.map((row) => {
          const visible = !currentHidden.includes(row.id);
          return (
            <li key={row.id} className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium text-zinc-200">{row.name}</span>
              <button
                type="button"
                role="switch"
                aria-checked={visible}
                aria-label={`${row.name} visible`}
                disabled={loading || saveMutation.isPending}
                onClick={() => handleToggle(row.id)}
                className={`relative h-6 w-11 rounded-full transition disabled:opacity-50 ${
                  visible ? 'bg-indigo-600' : 'bg-zinc-700'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
                    visible ? 'left-[22px]' : 'left-0.5'
                  }`}
                />
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p className="text-sm text-red-400">{error}</p>}
    </div>
  );
}