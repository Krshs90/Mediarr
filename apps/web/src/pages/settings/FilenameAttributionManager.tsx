// TV filename→series attribution opt-in (issues #98/#120) — moved verbatim
// from the old monolithic Settings.tsx into the TV tab (issue #206).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { filenameAttributionErrorText } from './helpers';

/**
 * Filename→series attribution opt-in (issue #98, UI in #120): a single
 * boolean behind a switch. The server owns the semantics — the import
 * worker reads the setting per run, so saving here applies to the next
 * import with no restart.
 */
export function FilenameAttributionManager() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['filename-attribution'],
    queryFn: api.filenameAttribution,
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (enabled: boolean) => api.setFilenameAttribution(enabled),
  });

  const enabled = query.data?.enabled ?? false;

  function handleToggle() {
    setError(null);
    setSaved(false);
    saveMutation.mutate(!enabled, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['filename-attribution'] });
      },
      onError: (err) => setError(filenameAttributionErrorText(err)),
    });
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        Some libraries store episode files without a parent series folder.
        When enabled, TV import recovers the series name from the filename —
        the part before the episode token — for those items only. Your media
        server&apos;s own series data always takes precedence, so a
        well-organized library is unaffected. Changes apply on the next
        import.
      </p>
      {query.isError && (
        <p role="alert" className="text-sm text-red-400">
          {filenameAttributionErrorText(query.error)}
        </p>
      )}
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Use filename as series attribution fallback"
          disabled={query.isLoading || saveMutation.isPending}
          onClick={handleToggle}
          className={`relative h-6 w-11 rounded-full transition disabled:opacity-50 ${
            enabled ? 'bg-indigo-600' : 'bg-zinc-700'
          }`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
              enabled ? 'left-[22px]' : 'left-0.5'
            }`}
          />
        </button>
        <span className="text-sm font-medium text-zinc-200">
          {enabled ? 'Enabled — filenames are used as a fallback' : 'Disabled (default)'}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm text-emerald-400">
          Setting saved.
        </p>
      )}
    </div>
  );
}
