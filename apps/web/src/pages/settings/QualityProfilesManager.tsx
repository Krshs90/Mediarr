// Shared quality-profile manager (issue #206) — one parameterized component
// replacing the four near-copies (TV #109/#112, movies #37/#38, music
// #41/#42, books #45/#46). The per-module API surface, query keys, quality
// vocabulary and wording live in module-config.ts; the wire behavior —
// including the seeded default's delete protection — is unchanged from the
// originals.
import { useState, type FormEvent } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProfileFields, QualityProfilesConfig } from './module-config';
import { inputClass, labelClass, secondaryButtonClass } from './helpers';

export function QualityProfilesManager<
  TProfile extends ProfileFields<TQuality>,
  TQuality,
  TRequest,
>({ config }: { config: QualityProfilesConfig<TProfile, TQuality, TRequest> }) {
  const queryClient = useQueryClient();
  const profiles = useQuery({ queryKey: config.queryKey, queryFn: config.list });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<TProfile | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Switching rows remounts the form, which would drop the pending save's
  // error and list refetch — so Edit waits for the save to settle.
  const savePending = useIsMutating({ mutationKey: ['save', ...config.queryKey] }) > 0;

  const deleteMutation = useMutation({
    mutationFn: (id: string) => config.remove(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">{config.description}</p>
      {profiles.isError && (
        <p className="text-sm text-red-400">{config.errorText(profiles.error)}</p>
      )}

      <ul className="space-y-2">
        {profiles.data?.map((profile) => (
          <li
            key={profile.id}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-100">{profile.name}</span>
                {profile.isDefault && (
                  <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                    default
                  </span>
                )}
                {profile.upgradeAllowed && (
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    upgrades allowed
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={savePending}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(profile);
                  }}
                >
                  Edit
                </button>
                {!profile.isDefault && (
                  <button
                    type="button"
                    className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                    disabled={deleteMutation.isPending}
                    onClick={() => {
                      setActionError(null);
                      deleteMutation.mutate(profile.id, {
                        onSuccess: () =>
                          queryClient.invalidateQueries({ queryKey: config.queryKey }),
                        onError: (error) => setActionError(config.errorText(error)),
                      });
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {profile.qualities.map((quality) => (
                <li
                  key={config.qualityKey(quality)}
                  className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300"
                >
                  {config.qualityLabel(quality)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        // Keyed by the edited row: the form seeds its state from `initial`
        // once, so switching Edit targets must remount it (#279).
        <QualityProfileForm
          key={editing?.id ?? 'new'}
          config={config}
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
          {config.addLabel}
        </button>
      )}
    </div>
  );
}

function QualityProfileForm<
  TProfile extends ProfileFields<TQuality>,
  TQuality,
  TRequest,
>({
  config,
  initial,
  onSaved,
  onCancel,
}: {
  config: QualityProfilesConfig<TProfile, TQuality, TRequest>;
  initial: TProfile | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [qualities, setQualities] = useState<TQuality[]>(initial?.qualities ?? []);
  const [upgradeAllowed, setUpgradeAllowed] = useState(initial?.upgradeAllowed ?? true);
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationKey: ['save', ...config.queryKey],
    mutationFn: (body: TRequest) =>
      initial ? config.update(initial.id, body) : config.create(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(
      config.buildRequest(name, qualities, upgradeAllowed),
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: config.queryKey });
          onSaved();
        },
        onError: (err) => setError(config.errorText(err)),
      },
    );
  }

  const selected = new Set(qualities.map(config.qualityKey));
  const available = config.catalogQualities().filter(
    (quality) => !selected.has(config.qualityKey(quality)),
  );

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : config.addLabel}
      </h3>

      <div>
        <label htmlFor={config.nameInputId} className={labelClass}>
          Name
        </label>
        <input
          id={config.nameInputId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={100}
          className={inputClass}
        />
      </div>

      <div>
        <span className={labelClass}>Allowed {config.itemNoun}s — best first</span>
        {qualities.length === 0 ? (
          <p className="text-sm text-amber-400">
            Add at least one {config.itemNoun} — grading needs a non-empty allow-list.
          </p>
        ) : (
          <ol className="space-y-1">
            {qualities.map((quality, index) => {
              const label = config.qualityLabel(quality) ?? '';
              return (
                <li
                  key={config.qualityKey(quality)}
                  className="flex items-center justify-between gap-2 rounded-md bg-zinc-800/60 px-3 py-1.5"
                >
                  <span className="text-sm text-zinc-200">{label}</span>
                  <span className="flex gap-1">
                    <button
                      type="button"
                      aria-label={`Move ${label} up`}
                      disabled={index === 0}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => config.moveQuality(list, index, -1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label} down`}
                      disabled={index === qualities.length - 1}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => config.moveQuality(list, index, 1))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => config.removeQuality(list, quality))}
                    >
                      ✕
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {available.map((quality) => (
            <button
              key={config.qualityKey(quality)}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => setQualities((list) => config.addQuality(list, quality))}
            >
              + {config.qualityLabel(quality)}
            </button>
          ))}
          {available.length === 0 && (
            <span className="text-xs text-zinc-500">
              Every catalog {config.itemNoun} is allowed.
            </span>
          )}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={upgradeAllowed}
          onChange={(event) => setUpgradeAllowed(event.target.checked)}
          className="size-4 accent-indigo-500"
        />
        Allow automatic upgrades within the list
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending || qualities.length === 0}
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