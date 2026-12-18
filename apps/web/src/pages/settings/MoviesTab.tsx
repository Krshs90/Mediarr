// Movies settings tab (issue #206): quality profiles + naming over the
// shared managers (#37/#38 surface).
import { useAuth } from '../../lib/auth';
import { MOVIES_NAMING, MOVIES_QUALITY_PROFILES } from './module-config';
import { NamingManager } from './NamingManager';
import { QualityProfilesManager } from './QualityProfilesManager';

export default function MoviesTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Movie quality profiles</h2>
        {isAdmin ? (
          <QualityProfilesManager config={MOVIES_QUALITY_PROFILES} />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage movie quality profiles.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Movie naming</h2>
        {isAdmin ? (
          <NamingManager config={MOVIES_NAMING} />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure movie naming.</p>
        )}
      </section>
    </div>
  );
}