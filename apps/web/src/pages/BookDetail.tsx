import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BookBookDetailDto } from '@mediarr/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArtworkImage } from '../components/ArtworkImage';
import { formatReleaseSize, seedersLabel } from '../lib/media-helpers';
import {
  grabErrorText,
  grabStatusBadgeClass,
  grabStatusText,
  type GrabErrorLabels,
} from '../lib/grab-helpers';
import { bookManagementErrorText, bookQualityBadgeText } from './book-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40';

const monitoredButtonClass =
  'rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-3 py-1.5 text-sm text-emerald-300 transition hover:bg-emerald-900/40 disabled:opacity-40';

const grabErrorLabels: GrabErrorLabels = { module: 'Books', scope: 'book' };

/**
 * Book detail page (issue #46): the edition list and the book-level
 * monitored toggle for admins (Readarr monitors books too, #45). The
 * release search prefills "author title" — the shape book indexers answer
 * best. Editions carry their stored format badge (#45) or a "No file"
 * pill; the grade is never guessed. The acquisition half (#176) wires the
 * grab button for admins and renders the book's grab history beneath it.
 */
export default function BookDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['books', 'books', id],
    queryFn: () => api.bookDetail(id ?? ''),
    enabled: id !== undefined,
  });

  // The author name for the back link and the search prefill — shares the
  // author-detail cache with the author page, so navigating from there is
  // free and a direct visit refetches once.
  const authorId = detail.data?.book.authorId;
  const author = useQuery({
    queryKey: ['books', 'library', authorId],
    queryFn: () => api.bookAuthorDetail(authorId ?? ''),
    enabled: authorId !== undefined,
  });

  return (
    <div className="space-y-8">
      {authorId !== undefined ? (
        <Link
          to={`/books/authors/${authorId}`}
          className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200"
        >
          ← Back to the author
        </Link>
      ) : (
        <Link to="/books" className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200">
          ← Back to books
        </Link>
      )}

      {detail.isError && (
        <p className="text-sm text-red-400">
          {detail.error instanceof ApiError && detail.error.status === 404
            ? 'Book not found.'
            : 'Could not load the book.'}
        </p>
      )}
      {detail.isLoading && <p className="text-sm text-zinc-500">Loading book…</p>}

      {detail.data && (
        <BookDetailBody
          detail={detail.data}
          authorName={author.data?.author.name ?? null}
          isAdmin={user?.role === 'admin'}
        />
      )}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — the same posture as the
 * author and album detail bodies (#42/#46).
 */
function BookDetailBody({
  detail,
  authorName,
  isAdmin,
}: {
  detail: BookBookDetailDto;
  authorName: string | null;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const monitoredMutation = useMutation({
    mutationFn: (monitored: boolean) => api.setBookMonitored(detail.book.id, monitored),
    onSuccess: () => {
      // The whole ['books'] prefix: this page, the author's book rows and
      // the grid all render the book's monitored state.
      void queryClient.invalidateQueries({ queryKey: ['books'] });
    },
    onError: (err) => setActionError(bookManagementErrorText(err)),
  });

  // The book's grab history (#176) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['books', 'grabs', detail.book.id],
    queryFn: () => api.bookGrabs(detail.book.id),
    enabled: isAdmin,
  });

  const trackedFiles = detail.editions.filter((edition) => edition.filePath !== null).length;

  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex flex-col gap-6 sm:flex-row">
          <div
            className={`w-40 shrink-0 overflow-hidden rounded-lg border border-zinc-800 ${
              detail.book.monitored ? '' : 'opacity-60'
            }`}
          >
            {/* Book rows carry no media-server artwork — #172 is music-only. */}
            <ArtworkImage
              src={null}
              name={detail.book.title}
              fallbackClassName="flex aspect-square items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
              imageClassName="aspect-square w-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{detail.book.title}</h1>
              <span
                className={`size-2 rounded-full ${
                  detail.book.monitored ? 'bg-emerald-500' : 'bg-zinc-600'
                }`}
                title={detail.book.monitored ? 'Monitored' : 'Not monitored'}
              />
            </div>

            <p className="text-sm text-zinc-400">
              {authorName !== null ? (
                <Link
                  to={`/books/authors/${detail.book.authorId}`}
                  className="transition hover:text-zinc-200"
                >
                  {authorName}
                </Link>
              ) : (
                'Unknown author'
              )}
              {detail.book.year !== null ? ` · ${detail.book.year}` : ''}
            </p>
            <p className="text-sm text-zinc-500">
              {detail.editions.length} edition{detail.editions.length === 1 ? '' : 's'} ·{' '}
              {trackedFiles === detail.editions.length
                ? 'All files present'
                : `${trackedFiles}/${detail.editions.length} files present`}
            </p>
            {detail.book.workKey !== null && (
              <p className="font-mono text-xs text-zinc-600">OpenLibrary {detail.book.workKey}</p>
            )}

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  aria-pressed={detail.book.monitored}
                  disabled={monitoredMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    monitoredMutation.mutate(!detail.book.monitored);
                  }}
                  className={detail.book.monitored ? monitoredButtonClass : secondaryButtonClass}
                >
                  {detail.book.monitored ? 'Monitored' : 'Unmonitored'}
                </button>
              </div>
            )}

            {actionError !== null && <p className="text-sm text-red-400">{actionError}</p>}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-4 text-lg font-semibold">Editions</h2>
        {detail.editions.length === 0 ? (
          <p className="text-sm text-zinc-500">No editions tracked yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {detail.editions.map((edition) => {
              const badge = bookQualityBadgeText(edition.quality);
              return (
                <li key={edition.id} className="flex items-baseline gap-3 py-2.5 text-sm">
                  <span className="w-32 shrink-0 font-mono text-xs text-zinc-500">
                    {edition.isbn13 ?? edition.isbn10 ?? '—'}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate text-zinc-400"
                    title={edition.filePath ?? undefined}
                  >
                    {edition.filePath ?? '—'}
                  </span>
                  {badge !== null ? (
                    <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      {badge}
                    </span>
                  ) : (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                        edition.filePath === null
                          ? 'bg-amber-500/15 text-amber-400'
                          : 'bg-zinc-800 text-zinc-500'
                      }`}
                    >
                      {edition.filePath === null ? 'No file' : 'Ungraded'}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Keyed remount: the panel captures its query on first mount, and
          the author-and-title prefill only exists once the author row
          resolves — the key re-seeds it instead of leaving the stale
          title-only query behind. */}
      <ReleaseSearchPanel
        key={authorName ?? 'author-pending'}
        initialQuery={
          authorName === null ? detail.book.title : `${authorName} ${detail.book.title}`
        }
        placeholder="Author and title…"
        guidance={`Searches your configured indexers for book releases — e.g. “${
          authorName === null ? detail.book.title : `${authorName} ${detail.book.title}`
        } epub”.`}
        search={(q) => api.bookReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.bookGrabRelease({
                    title: release.title,
                    downloadUrl: release.downloadUrl,
                    guid: release.guid,
                    size: release.size,
                    seeders: release.seeders,
                    category: release.category,
                    bookId: detail.book.id,
                  }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['books', 'grabs', detail.book.id],
                  });
                },
              }
            : undefined
        }
      />

      {isAdmin && grabs.data !== undefined && grabs.data.grabs.length > 0 && (
        <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
          <div>
            <h2 className="text-lg font-semibold">Grabs</h2>
            <p className="text-sm text-zinc-500">
              Releases pushed to download clients — manual grabs and the
              wanted-book sweep alike. The import pipeline stamps each one
              once it places the files.
            </p>
          </div>
          <ul className="divide-y divide-zinc-800">
            {grabs.data.grabs.map((grab) => (
              <li key={grab.id} className="flex items-center gap-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-zinc-200">{grab.title}</p>
                  <p className="text-xs text-zinc-500">
                    {grab.clientName} · {formatReleaseSize(grab.size)} ·{' '}
                    {seedersLabel(grab.seeders)} · {grab.createdAt.slice(0, 16).replace('T', ' ')}
                  </p>
                  {grab.status === 'failed' && grab.reason !== null && (
                    <p className="text-xs text-red-400">Import failed: {grab.reason}</p>
                  )}
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${grabStatusBadgeClass(grab.status)}`}
                >
                  {grabStatusText(grab.status)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}