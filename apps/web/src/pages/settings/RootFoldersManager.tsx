// Root-folder mapping (M2 issue #22) — moved verbatim from the old
// monolithic Settings.tsx into the Infrastructure tab (issue #206).
import { useState, type FormEvent } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { ROOT_FOLDER_MODULE } from '@mediarr/shared';
import type { RootFolderDto, RootFolderModule, RootFolderRequest } from '@mediarr/shared';
import {
  inputClass,
  labelClass,
  MODULE_LABEL,
  rootFolderErrorText,
  secondaryButtonClass,
} from './helpers';

export function RootFoldersManager() {
  const queryClient = useQueryClient();
  const rootFolders = useQuery({ queryKey: ['root-folders'], queryFn: api.rootFolders });
  // Shares the libraries cache with LibrariesManager; only used to surface
  // modules that have synced libraries but no root folder yet.
  const libraries = useQuery({ queryKey: ['libraries'], queryFn: api.libraries });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<RootFolderDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Switching rows remounts the form, which would drop the pending save's
  // error and list refetch — so Edit waits for the save to settle.
  const savePending = useIsMutating({ mutationKey: ['save-root-folder'] }) > 0;

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteRootFolder(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  const libraryCountByModule = new Map<string, number>();
  for (const library of libraries.data ?? []) {
    if (library.moduleId !== null) {
      libraryCountByModule.set(
        library.moduleId,
        (libraryCountByModule.get(library.moduleId) ?? 0) + 1,
      );
    }
  }

  const folders = rootFolders.data ?? [];
  const unmappedModules = ROOT_FOLDER_MODULE.options.filter(
    (moduleId) =>
      (libraryCountByModule.get(moduleId) ?? 0) > 0 &&
      !folders.some((folder) => folder.moduleId === moduleId),
  );

  return (
    <div className="space-y-4">
      {rootFolders.isError && (
        <p className="text-sm text-red-400">{rootFolderErrorText(rootFolders.error)}</p>
      )}

      {unmappedModules.length > 0 && (
        <div className="rounded-lg border border-amber-900 bg-amber-950/40 px-4 py-3 text-sm text-amber-300">
          {unmappedModules.length === 1
            ? `${MODULE_LABEL[unmappedModules[0] ?? ''] ?? unmappedModules[0]} has synced libraries but no root folder.`
            : `${unmappedModules.length} modules have synced libraries but no root folder.`}{' '}
          Imported content would have nowhere to go until one is defined.
        </div>
      )}

      {folders.length === 0 && !showForm && !editing && (
        <p className="text-sm text-zinc-400">
          No root folders defined yet. A root folder says where a module&apos;s content
          lives — e.g. /media/tv for TV shows.
        </p>
      )}

      <ul className="space-y-2">
        {ROOT_FOLDER_MODULE.options.map((moduleId) => {
          const moduleFolders = folders.filter((folder) => folder.moduleId === moduleId);
          const libraryCount = libraryCountByModule.get(moduleId) ?? 0;
          if (moduleFolders.length === 0 && libraryCount === 0) {
            return null;
          }
          return (
            <li
              key={moduleId}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium text-zinc-100">
                  {
                    // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the ROOT_FOLDER_MODULE enum, not user input
                    MODULE_LABEL[moduleId] ?? moduleId
                  }
                </span>
                <span className="text-xs text-zinc-500">
                  {libraryCount === 0
                    ? 'No libraries synced'
                    : `${libraryCount} synced ${libraryCount === 1 ? 'library' : 'libraries'}`}
                </span>
              </div>
              {moduleFolders.length === 0 ? (
                <p className="mt-1 text-xs text-amber-400">No root folder defined.</p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {moduleFolders.map((folder) => (
                    <li
                      key={folder.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-zinc-800/60 px-3 py-2"
                    >
                      <code className="truncate text-xs text-zinc-200">{folder.path}</code>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className={secondaryButtonClass}
                          disabled={savePending}
                          onClick={() => {
                            setActionError(null);
                            setShowForm(false);
                            setEditing(folder);
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                          disabled={deleteMutation.isPending}
                          onClick={() => {
                            setActionError(null);
                            deleteMutation.mutate(folder.id, {
                              onSuccess: () =>
                                queryClient.invalidateQueries({ queryKey: ['root-folders'] }),
                              onError: (error) => setActionError(rootFolderErrorText(error)),
                            });
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        // Keyed by the edited row: the form seeds its state from `initial`
        // once, so switching Edit targets must remount it (#279).
        <RootFolderForm
          key={editing?.id ?? 'new'}
          initial={editing}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add root folder
        </button>
      )}
    </div>
  );
}

function RootFolderForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: RootFolderDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [moduleId, setModuleId] = useState<RootFolderModule>(initial?.moduleId ?? 'tv');
  const [path, setPath] = useState(initial?.path ?? '');
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationKey: ['save-root-folder'],
    mutationFn: (body: RootFolderRequest) =>
      initial ? api.updateRootFolder(initial.id, body) : api.createRootFolder(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ moduleId, path }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['root-folders'] });
        onSaved();
      },
      onError: (err) => setError(rootFolderErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? 'Edit root folder' : 'Add root folder'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="root-folder-module" className={labelClass}>
            Module
          </label>
          <select
            id="root-folder-module"
            value={moduleId}
            onChange={(event) => setModuleId(event.target.value as RootFolderModule)}
            className={inputClass}
          >
            {ROOT_FOLDER_MODULE.options.map((option) => (
              <option key={option} value={option}>
                {
                  // eslint-disable-next-line security/detect-object-injection -- option comes from the ROOT_FOLDER_MODULE enum, not user input
                  MODULE_LABEL[option] ?? option
                }
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="root-folder-path" className={labelClass}>
            Path
          </label>
          <input
            id="root-folder-path"
            value={path}
            onChange={(event) => setPath(event.target.value)}
            required
            placeholder="/media/tv"
            className={inputClass}
          />
        </div>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

