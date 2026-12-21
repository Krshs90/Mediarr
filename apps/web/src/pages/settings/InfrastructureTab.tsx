// Infrastructure tab (issue #206): the global media-server plumbing —
// media servers, libraries, root folders, indexers, download clients (#33)
// and download-import settings (#32/#33).
import { useAuth } from '../../lib/auth';
import { DownloadClientsManager } from './DownloadClientsManager';
import { DownloadImportManager } from './DownloadImportManager';
import { FlareSolverrSettings } from './FlareSolverrSettings';
import { IndexersManager } from './IndexersManager';
import { LibrariesManager } from './LibrariesManager';
import { MediaServersManager } from './MediaServersManager';
import { RootFoldersManager } from './RootFoldersManager';

export default function InfrastructureTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Media servers</h2>
        {isAdmin ? (
          <MediaServersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage media servers.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Libraries</h2>
        {isAdmin ? (
          <LibrariesManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can view libraries.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Root folders</h2>
        {isAdmin ? (
          <RootFoldersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage root folders.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Indexers</h2>
        {isAdmin ? (
          <IndexersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage indexers.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Cloudflare solver</h2>
        {isAdmin ? (
          <FlareSolverrSettings />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage the solver.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Download clients</h2>
        {isAdmin ? (
          <DownloadClientsManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage download clients.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Download import</h2>
        {isAdmin ? (
          <DownloadImportManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage import settings.</p>
        )}
      </section>
    </div>
  );
}