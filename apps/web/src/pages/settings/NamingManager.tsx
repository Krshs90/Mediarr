// Shared naming-format manager (issue #206) — one parameterized component
// replacing the four near-copies (episode #111/#112, movie #38, music #42,
// books #46). The debounce, format-override and dirty-state mechanics are
// identical across modules (#112); only the vocabulary, the API surface and
// the preview-entity resolution differ, and those live in module-config.ts.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NamingConfig, NamingPreview } from './module-config';
import { inputClass, labelClass, secondaryButtonClass } from './helpers';

/** Naming-preview debounce (ms) — renders the in-progress format live (#112). */
const NAMING_PREVIEW_DEBOUNCE_MS = 300;

export function NamingManager<TLibrary>({ config }: { config: NamingConfig<TLibrary> }) {
  const queryClient = useQueryClient();
  const naming = useQuery({ queryKey: config.queryKey, queryFn: config.load });
  // The preview needs a tracked entity to render against; the module page's
  // library/missing query is the smallest stable source and shares its
  // cache, so this read is free.
  const library = useQuery({
    queryKey: config.previewSource.libraryQueryKey,
    queryFn: config.previewSource.loadLibrary,
  });
  const firstEntityId =
    library.data !== undefined ? config.previewSource.firstEntityId(library.data) : null;
  // Music/books walk a detail chain (artist→album→track, author→book→
  // edition) because their grids only carry the top level; TV/movies
  // preview the first library item directly.
  const resolve = config.previewSource.resolveEntity;
  const tracked = useQuery({
    queryKey: resolve !== undefined ? resolve.queryKey(firstEntityId) : ['naming-preview-entity'],
    queryFn: async () =>
      resolve !== undefined && firstEntityId !== null ? resolve.load(firstEntityId) : null,
    enabled: resolve !== undefined && firstEntityId !== null,
  });
  const previewEntityId = resolve !== undefined ? (tracked.data ?? null) : firstEntityId;
  const previewLoading =
    resolve !== undefined ? library.isLoading || tracked.isPending : library.isLoading;
  const [editedFormat, setEditedFormat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<NamingPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const storedFormat = naming.data?.format ?? '';
  // null until the first edit: the editor shows the stored (or default)
  // format and diverges only when the user types.
  const effectiveFormat = editedFormat ?? storedFormat;
  const parsed = config.parseFormat(effectiveFormat);
  const previewFormat = parsed.ok ? parsed.format : null;

  const saveMutation = useMutation({ mutationFn: config.save });

  // Live preview: a debounced server-side render of the in-progress format
  // through the format override, so the client never re-implements the
  // renderer. Invalid formats skip the call — the inline validation below
  // already explains why.
  useEffect(() => {
    if (previewEntityId === null || previewFormat === null) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      config.preview(previewEntityId, previewFormat).then(
        (result) => {
          if (active) {
            setPreview(result);
            setPreviewError(null);
          }
        },
        (err: unknown) => {
          if (active) {
            setPreview(null);
            setPreviewError(config.errorText(err));
          }
        },
      );
    }, NAMING_PREVIEW_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [previewEntityId, previewFormat, config]);

  function updateFormat(next: string) {
    setEditedFormat(next);
    setSaved(false);
  }

  function handleSave() {
    if (!parsed.ok) {
      return;
    }
    setError(null);
    setSaved(false);
    saveMutation.mutate(parsed.format, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: config.queryKey });
      },
      onError: (err) => setError(config.errorText(err)),
    });
  }

  const dirty = parsed.ok && parsed.format !== storedFormat;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">{config.description}</p>
      {naming.isError && (
        <p className="text-sm text-red-400">{config.errorText(naming.error)}</p>
      )}

      <div>
        <label htmlFor={config.inputId} className={labelClass}>
          Format
        </label>
        <input
          id={config.inputId}
          value={effectiveFormat}
          onChange={(event) => updateFormat(event.target.value)}
          maxLength={config.maxLength}
          spellCheck={false}
          className={`${inputClass} font-mono`}
        />
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {config.placeholders.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 font-mono text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => updateFormat(`${effectiveFormat}${token}`)}
            >
              {token}
            </button>
          ))}
        </div>
        {editedFormat !== null && !parsed.ok && (
          <p className="mt-1.5 text-sm text-amber-400">
            {config.formatIssueText(parsed) ?? 'That format is not valid.'}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
          Live preview
        </p>
        {previewEntityId === null ? (
          <p className="text-sm text-zinc-500">
            {previewLoading
              ? config.previewSource.loadingText
              : config.previewSource.emptyText}
          </p>
        ) : preview !== null ? (
          <div className="space-y-1">
            <p className="break-all font-mono text-sm text-zinc-200">
              {preview.path ?? preview.fileName}
            </p>
            {preview.path === null && (
              <p className="text-xs text-zinc-500">{config.previewSource.noFolderText}</p>
            )}
          </div>
        ) : previewError !== null ? (
          <p className="text-sm text-red-400">{previewError}</p>
        ) : (
          <p className="text-sm text-zinc-500">Rendering…</p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm text-emerald-400">
          Format saved.
        </p>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={!dirty || saveMutation.isPending}
          onClick={handleSave}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save format
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => updateFormat(config.defaultFormat)}
        >
          Reset to default
        </button>
      </div>
    </div>
  );
}