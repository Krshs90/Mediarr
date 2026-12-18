// User management (issue #16 follow-ups) — moved verbatim from the old
// monolithic Settings.tsx into the Users tab (issue #206).
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { inputClass, labelClass, secondaryButtonClass, userErrorText } from './helpers';

export function UsersManager() {
  const queryClient = useQueryClient();
  const { user: actingUser } = useAuth();
  const users = useQuery({ queryKey: ['users'], queryFn: api.users });
  const [showForm, setShowForm] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const roleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: 'admin' | 'user' }) =>
      api.changeUserRole(id, { role }),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
  });

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['users'] });
    // A role change on the acting account is re-stamped server-side; refetch
    // the session so the UI can't show a stale role.
    queryClient.invalidateQueries({ queryKey: ['me'] });
  }

  return (
    <div className="space-y-4">
      {users.isError && <p className="text-sm text-red-400">{userErrorText(users.error)}</p>}

      <ul className="space-y-2">
        {users.data?.map((user) => {
          const isSelf = user.id === actingUser?.id;
          return (
            <li
              key={user.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{user.username}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {user.role}
                  </span>
                  {isSelf && (
                    <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                      you
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500">
                  Joined {new Date(user.createdAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label={`Role for ${user.username}`}
                  value={user.role}
                  disabled={roleMutation.isPending}
                  className={secondaryButtonClass}
                  onChange={(event) => {
                    setActionError(null);
                    roleMutation.mutate(
                      { id: user.id, role: event.target.value as 'admin' | 'user' },
                      {
                        onSuccess: refresh,
                        onError: (error) => setActionError(userErrorText(error)),
                      },
                    );
                  }}
                >
                  <option value="admin">admin</option>
                  <option value="user">user</option>
                </select>
                <button
                  type="button"
                  className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                  disabled={deleteMutation.isPending || isSelf}
                  title={isSelf ? 'You cannot delete your own account.' : undefined}
                  onClick={() => {
                    setActionError(null);
                    deleteMutation.mutate(user.id, {
                      onSuccess: refresh,
                      onError: (error) => setActionError(userErrorText(error)),
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm ? (
        <CreateUserForm
          onSaved={() => {
            refresh();
            setShowForm(false);
          }}
          onCancel={() => setShowForm(false)}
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
          Add user
        </button>
      )}
    </div>
  );
}

function CreateUserForm({
  onSaved,
  onCancel,
}: {
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'user'>('user');
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: api.createUser,
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ username, password, role }, {
      onSuccess: onSaved,
      onError: (err) => setError(userErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">Add user</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="new-username" className={labelClass}>
            Username
          </label>
          <input
            id="new-username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
            minLength={3}
            maxLength={64}
            autoComplete="off"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="new-user-role" className={labelClass}>
            Role
          </label>
          <select
            id="new-user-role"
            value={role}
            onChange={(event) => setRole(event.target.value as 'admin' | 'user')}
            className={inputClass}
          >
            <option value="user">user</option>
            <option value="admin">admin</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="new-user-password" className={labelClass}>
          Password
        </label>
        <input
          id="new-user-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          minLength={8}
          autoComplete="new-password"
          className={inputClass}
        />
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Create user
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

