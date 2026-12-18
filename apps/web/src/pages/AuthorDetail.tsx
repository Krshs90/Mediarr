import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BookDto, BookLibraryDetailDto } from '@mediarr/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArtworkImage } from '../components/ArtworkImage';
import { bookManagementErrorText } from './book-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40';

const monitoredButtonClass =
  'rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-1.5 text-sm text-emerald-300 transition hover:bg-emerald-900/40 disabled:opacity-40';

/**
 * Author detail page (issue #46): the header and the management flows the
 * books module needs — the author-level monitored toggle and the
 * quality-profile picker for admins (Readarr assigns profiles per author,
 * #45). Books have no manual-identify flow: OpenLibrary author matching
 * happens during library import (#175), so there is no identify button
 * here. Release search is the shared panel (#140) over the books endpoint.
 */
export default function AuthorDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['books', 'library', id],
    queryFn: () => api.bookAuthorDetail(id ?? ''),
    enabled: id !== undefined,
  });

  return (
    <div className="space-y-8">
      <Link to="/books" className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200">
        ← Back to books
      </Link>

      {detail.isError && (
        <p className="text-sm text-red-400">
          {detail.error instanceof ApiError && detail.error.status === 404
            ? 'Author not found.'
            : 'Could not load the author.'}
        </p>
      )}
      {detail.isLoading && <p className="text-sm text-zinc-500">Loading author…</p>}

      {detail.data && <AuthorDetailBody detail={detail.data} isAdmin={user?.role === 'admin'} />}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — the same posture as the
 * album detail body (#42).
 */
function AuthorDetailBody({
  detail,
  isAdmin,
}: {
  detail: BookLibraryDetailDto;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  // Shares the Settings cache key so both surfaces see one profile list.
  const profiles = useQuery({
    queryKey: ['book-quality-profiles'],
    queryFn: api.bookQualityProfiles,
    enabled: isAdmin,
  });

  function invalidateBooks() {
    // The grid and the detail share the ['books', 'library'] prefix — one
    // invalidation refreshes both (the monitored dot vanishes from the grid).
    void queryClient.invalidateQueries({ queryKey: ['books', 'library'] });
  }

  const monitoredMutation = useMutation({
    mutationFn: (monitored: boolean) => api.setAuthorMonitored(detail.author.id, monitored),
    onSuccess: invalidateBooks,
    onError: (err) => setActionError(bookManagementErrorText(err)),
  });

  const profileMutation = useMutation({
    mutationFn: (profileId: string | null) =>
      api.setAuthorQualityProfile(detail.author.id, profileId),
    onSuccess: invalidateBooks,
    onError: (err) => setActionError(bookManagementErrorText(err)),
  });

  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex flex-col gap-6 sm:flex-row">
          <div
            className={`w-40 shrink-0 overflow-hidden rounded-lg border border-zinc-800 ${
              detail.author.monitored ? '' : 'opacity-60'
            }`}
          >
            {/* Book rows carry no media-server artwork — #172 is music-only. */}
            <ArtworkImage
              src={null}
              name={detail.author.name}
              fallbackClassName="flex aspect-square items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
              imageClassName="aspect-square w-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{detail.author.name}</h1>
              <span
                className={`size-2 rounded-full ${
                  detail.author.monitored ? 'bg-emerald-500' : 'bg-zinc-600'
                }`}
                title={detail.author.monitored ? 'Monitored' : 'Not monitored'}
              />
            </div>

            <p className="text-sm text-zinc-500">
              {detail.books.length} book{detail.books.length === 1 ? '' : 's'}
            </p>
            {detail.author.authorKey !== null && (
              <p className="font-mono text-xs text-zinc-600">
                OpenLibrary {detail.author.authorKey}
              </p>
            )}
            {detail.author.path !== null && (
              <p className="font-mono text-xs text-zinc-600">{detail.author.path}</p>
            )}

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  aria-pressed={detail.author.monitored}
                  disabled={monitoredMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    monitoredMutation.mutate(!detail.author.monitored);
                  }}
                  className={detail.author.monitored ? monitoredButtonClass : secondaryButtonClass}
                >
                  {detail.author.monitored ? 'Monitored' : 'Unmonitored'}
                </button>

                <select
                  aria-label="Quality profile"
                  value={detail.author.qualityProfileId ?? ''}
                  disabled={profileMutation.isPending || profiles.isPending}
                  onChange={(event) => {
                    setActionError(null);
                    profileMutation.mutate(event.target.value === '' ? null : event.target.value);
                  }}
                  className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 outline-none focus:border-indigo-500"
                >
                  <option value="">Default profile</option>
                  {profiles.data?.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {actionError !== null && <p className="text-sm text-red-400">{actionError}</p>}
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Books</h2>
          <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
            {detail.books.length}
          </span>
        </div>
        {detail.books.length === 0 ? (
          <p className="text-sm text-zinc-500">
            No books tracked yet — import the book library to fill this author in.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {detail.books.map((book) => (
              <BookRow key={book.id} book={book} />
            ))}
          </ul>
        )}
      </section>

      <ReleaseSearchPanel
        initialQuery={detail.author.name}
        placeholder="Author name…"
        guidance={`Searches your configured indexers for book releases — e.g. “${detail.author.name} epub”.`}
        search={(q) => api.bookReleasesSearch(q)}
      />
    </>
  );
}

/**
 * One book row (#46): title + year linking to the book detail, plus the
 * monitored dot. Unmonitored books dim like the author card does.
 */
function BookRow({ book }: { book: BookDto }) {
  return (
    <li className={`flex items-baseline gap-3 py-2.5 text-sm ${book.monitored ? '' : 'opacity-60'}`}>
      <Link
        to={`/books/books/${book.id}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {book.title}
      </Link>
      {book.year !== null && <span className="shrink-0 font-mono text-xs text-zinc-500">{book.year}</span>}
      <span
        className={`size-1.5 shrink-0 rounded-full ${book.monitored ? 'bg-emerald-500' : 'bg-zinc-600'}`}
        title={book.monitored ? 'Monitored' : 'Not monitored'}
      />
    </li>
  );
}