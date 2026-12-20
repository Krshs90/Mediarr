// General tab (issue #206): account self-service + module visibility
// (#166) + About.
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ChangePasswordForm } from './ChangePasswordForm';
import { ModuleVisibilityManager } from './ModuleVisibilityManager';

export default function GeneralTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Account</h2>
        <ChangePasswordForm />
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Modules</h2>
        {isAdmin ? (
          <ModuleVisibilityManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage module visibility.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">About</h2>
        <dl className="space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="text-zinc-500">Version:</dt>
            <dd className="text-zinc-200">{health.data?.version ?? '—'}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-zinc-500">API:</dt>
            <dd className="text-zinc-200">/api/v1</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}