// FlareSolverr solver settings (M17 slice E, #245) — the Infrastructure
// tab's optional challenge-solver section: the one setting that lets
// Cloudflare-protected indexers route their requests through a solver
// container. Blank URL = disabled; every request then stays direct.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { inputClass, labelClass, solverSettingsErrorText } from './helpers';

export function FlareSolverrSettings() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['indexer-solver'], queryFn: api.indexerSolver });
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (url: string | null) => api.updateIndexerSolver(url),
  });

  // The draft wins while editing; otherwise the field mirrors the stored
  // setting (the DownloadImportManager's seeding posture).
  const current = draft ?? query.data?.url ?? '';

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const url = current.trim();
    saveMutation.mutate(url === '' ? null : url, {
      onSuccess: () => {
        setDraft(null);
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['indexer-solver'] });
      },
      onError: (err) => setError(solverSettingsErrorText(err)),
    });
  }

  if (query.isError) {
    return <p className="text-sm text-red-400">{solverSettingsErrorText(query.error)}</p>;
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <p className="text-sm text-zinc-400">
        Optional. A{' '}
        <a
          href="https://github.com/FlareSolverr/FlareSolverr"
          className="text-indigo-400 transition hover:text-indigo-300"
          target="_blank"
          rel="noreferrer"
        >
          FlareSolverr
        </a>{' '}
        container that solves Cloudflare challenges for protected indexers.
        When configured, challenged searches and health checks retry through
        the solver; everything else stays direct. Leave the URL blank to
        disable the solver.
      </p>

      <div>
        <label htmlFor="indexer-solver-url" className={labelClass}>
          Solver URL
        </label>
        <input
          id="indexer-solver-url"
          value={current}
          onChange={(event) => {
            setDraft(event.target.value);
            setSaved(false);
          }}
          placeholder="e.g. http://flaresolverr:8191"
          className={inputClass}
        />
        <p className="mt-1 text-xs text-zinc-500">
          {query.data?.url !== undefined && query.data?.url !== null
            ? `Currently configured: ${query.data.url}`
            : 'Currently disabled — every indexer request goes direct.'}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm text-emerald-400">
          Settings saved.
        </p>
      )}

      <button
        type="submit"
        disabled={saveMutation.isPending || query.isLoading}
        className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
      >
        Save settings
      </button>
    </form>
  );
}