import { useQuery } from '@tanstack/react-query';
import type { HealthResponse } from '@mediarr/shared';
import { ApiError, api } from '../lib/api';
import { formatUptime } from '../lib/uptime';

// The milestone each registered module shipped in; games joins with M15.
const MODULE_MILESTONES: Record<string, string> = {
  tv: 'M3',
  movies: 'M5',
  music: 'M6',
  books: 'M7',
};

function StatusPill({ label, state }: { label: string; state: 'up' | 'down' | 'unknown' }) {
  const color =
    state === 'up'
      ? 'bg-emerald-500/15 text-emerald-400'
      : state === 'down'
        ? 'bg-red-500/15 text-red-400'
        : 'bg-zinc-700/40 text-zinc-400';
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${color}`}>
      <span className="size-1.5 rounded-full bg-current" />
      {label}: {state}
    </span>
  );
}

export default function Home() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const modules = useQuery({ queryKey: ['modules'], queryFn: api.modules });
  // Hidden modules drop out of the dashboard (#166); until the visibility
  // list loads every card shows.
  const visibility = useQuery({ queryKey: ['module-visibility'], queryFn: api.moduleVisibility });
  const visibleModules = (modules.data ?? []).filter(
    (mod) => !visibility.data?.hidden.includes(mod.id),
  );

  const degradedHealth =
    health.error instanceof ApiError &&
    typeof health.error.body === 'object' &&
    health.error.body !== null &&
    'checks' in health.error.body
      ? (health.error.body as HealthResponse)
      : undefined;
  // A failed refetch keeps the last good response in `data`, so once the
  // check errors only the error's own payload describes the current state.
  const healthData = health.isError ? degradedHealth : health.data;
  const downServices = healthData
    ? (['database', 'redis'] as const)
        .filter((key) => healthData.checks[key] === 'down')
        .map((key) => (key === 'database' ? 'Database' : 'Redis'))
    : [];

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
        <p className="text-sm text-zinc-400">System status and module overview</p>
      </header>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">System health</h2>
          {healthData && (
            <span className="text-xs text-zinc-500">
              v{healthData.version} · uptime {formatUptime(healthData.uptimeSeconds)}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <StatusPill
            label="API"
            state={health.isLoading ? 'unknown' : healthData ? 'up' : 'down'}
          />
          <StatusPill label="Database" state={healthData?.checks.database ?? 'unknown'} />
          <StatusPill label="Redis" state={healthData?.checks.redis ?? 'unknown'} />
        </div>
        {downServices.length > 0 ? (
          <p className="mt-3 text-sm text-red-400">
            {downServices.join(' and ')} {downServices.length === 1 ? 'is' : 'are'} down.
          </p>
        ) : health.isError ? (
          <p className="mt-3 text-sm text-red-400">Could not reach the API.</p>
        ) : null}
      </section>

      <section>
        <h2 className="mb-4 text-lg font-semibold">Modules</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {visibleModules.map((mod) => (
            <div key={mod.id} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <div className="mb-1 flex items-center justify-between">
                <h3 className="font-semibold">{mod.name}</h3>
                <span className="rounded-full bg-indigo-600/20 px-2 py-0.5 text-xs font-medium text-indigo-300">
                  {MODULE_MILESTONES[mod.id] ?? 'soon'}
                </span>
              </div>
              <p className="text-sm text-zinc-400">{mod.description}</p>
            </div>
          ))}
          {modules.isLoading && <p className="text-sm text-zinc-500">Loading modules…</p>}
        </div>
      </section>
    </div>
  );
}