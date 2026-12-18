// Infrastructure tab (issue #206): the global media-server plumbing —
// media servers, libraries, root folders, indexers and the download-client
// placeholder (#30–#33 land the real thing).
import { useAuth } from '../../lib/auth';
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
        <h2 className="mb-2 text-lg font-semibold">Download clients</h2>
        <p className="text-sm text-zinc-400">
          Transmission and qBittorrent integrations arrive with milestone M10.
        </p>
      </section>
    </div>
  );
}