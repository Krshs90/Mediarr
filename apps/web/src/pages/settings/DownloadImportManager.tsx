// Download-import settings (issue #32; UI in #33) — the Infrastructure
// tab's download-import section: placement mode + file permissions. The
// report surface (recent import outcomes) stays empty until the grab slices
// (#29/#145/#161/#176) exist, so it lands with them, not here.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import {
  DOWNLOAD_IMPORT_FILE_MODE_PATTERN,
  type DownloadImportMode,
} from '@mediarr/shared';
import {
  downloadImportSettingsErrorText,
  inputClass,
  labelClass,
} from './helpers';

export function DownloadImportManager() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['download-import-settings'],
    queryFn: api.downloadImportSettings,
  });
  const [draft, setDraft] = useState<{ mode: DownloadImportMode; fileMode: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (body: { mode: DownloadImportMode; fileMode: string | null }) =>
      api.setDownloadImportSettings(body),
  });

  const settings = query.data;
  const current = draft ?? {
    mode: settings?.mode ?? ('hardlink' as DownloadImportMode),
    fileMode: settings?.fileMode ?? '',
  };

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const fileMode = current.fileMode.trim();
    if (fileMode !== '' && !DOWNLOAD_IMPORT_FILE_MODE_PATTERN.test(fileMode)) {
      setError('The file mode must be a 3-4 digit octal permission like 0644.');
      return;
    }
    saveMutation.mutate(
      { mode: current.mode, fileMode: fileMode === '' ? null : fileMode },
      {
        onSuccess: () => {
          setDraft(null);
          setSaved(true);
          queryClient.invalidateQueries({ queryKey: ['download-import-settings'] });
        },
        onError: (err) => setError(downloadImportSettingsErrorText(err)),
      },
    );
  }

  if (query.isError) {
    return <p className="text-sm text-red-400">{downloadImportSettingsErrorText(query.error)}</p>;
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <p className="text-sm text-zinc-400">
        How the import pipeline places files from completed downloads into the library root
        folders. Changes apply to the next sweep.
      </p>

      <div>
        <label htmlFor="download-import-mode" className={labelClass}>
          Placement mode
        </label>
        <select
          id="download-import-mode"
          value={current.mode}
          onChange={(event) => {
            setDraft({ ...current, mode: event.target.value as DownloadImportMode });
            setSaved(false);
          }}
          className={inputClass}
        >
          <option value="hardlink">Hardlink — keep the download in the client (default)</option>
          <option value="move">Move — transfer the files out of the client</option>
        </select>
        <p className="mt-1 text-xs text-zinc-500">
          Hardlinking keeps seeding going. If downloads and library are on different
          filesystems, files are copied instead and take up space in both places.
        </p>
      </div>

      <div>
        <label htmlFor="download-import-file-mode" className={labelClass}>
          File permissions
        </label>
        <input
          id="download-import-file-mode"
          value={current.fileMode}
          onChange={(event) => {
            setDraft({ ...current, fileMode: event.target.value });
            setSaved(false);
          }}
          placeholder="e.g. 0644 — empty leaves files untouched"
          maxLength={4}
          className={inputClass}
        />
        <p className="mt-1 text-xs text-zinc-500">
          Octal permissions applied to imported files. Leave empty to leave them untouched.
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