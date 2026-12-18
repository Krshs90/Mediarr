// TV settings tab (issue #206): quality profiles + episode naming over the
// shared managers (#109/#111/#112 surface), plus the TV-only series
// attribution opt-in (#98/#120).
import { useAuth } from '../../lib/auth';
import { FilenameAttributionManager } from './FilenameAttributionManager';
import { NamingManager } from './NamingManager';
import { TV_NAMING, TV_QUALITY_PROFILES } from './module-config';
import { QualityProfilesManager } from './QualityProfilesManager';

export default function TvTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Quality profiles</h2>
        {isAdmin ? (
          <QualityProfilesManager config={TV_QUALITY_PROFILES} />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage quality profiles.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Episode naming</h2>
        {isAdmin ? (
          <NamingManager config={TV_NAMING} />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure episode naming.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Series attribution</h2>
        {isAdmin ? (
          <FilenameAttributionManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure series attribution.</p>
        )}
      </section>
    </div>
  );
}