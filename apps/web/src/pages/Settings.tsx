// Tabbed settings shell (issue #206, #117 decision): /settings renders this
// shell with nested routes — General, Infrastructure, Users and one tab per
// module. The module tabs derive from the server module registry minus the
// hidden modules (#166); the sidebar keeps its single Settings entry. The
// sections live under pages/settings/.
import { useQuery } from '@tanstack/react-query';
import { NavLink, Outlet } from 'react-router-dom';
import { api } from '../lib/api';
import { hasModuleSettings } from './settings/module-config';

const STATIC_TABS = [
  { path: 'general', label: 'General' },
  { path: 'infrastructure', label: 'Infrastructure' },
  { path: 'users', label: 'Users' },
];

export default function Settings() {
  // Shares the ['modules'] cache with the Home page's module cards.
  const modules = useQuery({ queryKey: ['modules'], queryFn: api.modules });
  // Hidden modules lose their tab (#166); until the visibility list loads
  // every tab shows.
  const visibility = useQuery({ queryKey: ['module-visibility'], queryFn: api.moduleVisibility });
  // Which modules exist comes from the registry; which of them carry web
  // settings is the web's call — a registered module without a settings
  // entry gets no tab (games will need one when M15 registers it).
  const moduleTabs = (modules.data ?? [])
    .filter((mod) => hasModuleSettings(mod.id) && !visibility.data?.hidden.includes(mod.id))
    .map((mod) => ({ path: mod.id, label: mod.name }));

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
        <p className="text-sm text-zinc-400">Server connections and application info</p>
      </header>

      <nav
        aria-label="Settings sections"
        className="flex flex-wrap gap-1 border-b border-zinc-800"
      >
        {[...STATIC_TABS, ...moduleTabs].map((tab) => (
          <NavLink
            key={tab.path}
            to={tab.path}
            className={({ isActive }) =>
              `rounded-t-lg border-b-2 px-3 py-2 text-sm font-medium transition ${
                isActive
                  ? 'border-indigo-500 text-indigo-300'
                  : 'border-transparent text-zinc-400 hover:text-zinc-100'
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>

      <Outlet />
    </div>
  );
}