import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Books from './Books';
import { api } from '../lib/api';
import type {
  BookAuthorDto,
  BookLibraryListResponse,
  BookWantedEditionDto,
  BookWantedResponse,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { booksLibrary: vi.fn(), bookWanted: vi.fn() },
  };
});

function authorDto(overrides: Partial<BookAuthorDto> = {}): BookAuthorDto {
  return {
    id: 'author-1',
    authorKey: 'OL26320A',
    name: 'Rick Riordan',
    sortName: 'Riordan, Rick',
    monitored: true,
    path: '/data/media/books/rick-riordan',
    qualityProfileId: null,
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function wantedEdition(overrides: Partial<BookWantedEditionDto> = {}): BookWantedEditionDto {
  return {
    id: 'edition-1',
    bookId: 'book-1',
    editionKey: 'OL12345W',
    isbn10: '034541826X',
    isbn13: '9780345418265',
    format: 'mobi',
    mediaItemId: null,
    filePath: '/data/media/books/rick-riordan/the-lightning-thief.mobi',
    quality: { format: 'mobi', gradedFrom: 'filename' },
    authorName: 'Rick Riordan',
    bookTitle: 'The Lightning Thief',
    ...overrides,
  };
}

// One monitored author and one unmonitored author — the two grid states.
const LIBRARY: BookLibraryListResponse = {
  authors: [authorDto(), authorDto({ id: 'author-2', name: 'Andy Weir', monitored: false })],
};

const WANTED: BookWantedResponse = {
  upgradeCandidates: [
    wantedEdition(),
    wantedEdition({
      id: 'edition-2',
      bookId: 'book-2',
      editionKey: null,
      isbn10: null,
      isbn13: null,
      format: null,
      filePath: null,
      quality: null,
      authorName: 'Andy Weir',
      bookTitle: 'The Martian',
    }),
  ],
};

function renderBooks() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Books />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The grid is the default view; the wanted list lives behind the toggle. */
async function openWantedView(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Wanted' }));
}

beforeEach(() => {
  vi.mocked(api.booksLibrary).mockReset();
  vi.mocked(api.bookWanted).mockReset();
  // Sensible defaults so tests that do not exercise a view stay quiet.
  vi.mocked(api.booksLibrary).mockResolvedValue({ authors: [] });
  vi.mocked(api.bookWanted).mockResolvedValue({ upgradeCandidates: [] });
});

describe('books author grid (issue #46)', () => {
  it('renders the author grid by default with OpenLibrary author photos (#192)', async () => {
    vi.mocked(api.booksLibrary).mockResolvedValue(LIBRARY);
    renderBooks();

    expect(await screen.findByText('Rick Riordan')).toBeInTheDocument();
    expect(screen.getByText('Andy Weir')).toBeInTheDocument();
    // Matched authors carry the URL derived from their author key; the
    // 1×1 placeholder downgrade lives in ArtworkImage (#192).
    const images = document.querySelectorAll('img');
    expect(images).toHaveLength(2);
    expect(images[0]).toHaveAttribute(
      'src',
      'https://covers.openlibrary.org/a/olid/OL26320A-M.jpg',
    );
  });

  it('keeps the initial tile for unmatched authors (#192)', async () => {
    vi.mocked(api.booksLibrary).mockResolvedValue({
      authors: [authorDto({ id: 'author-3', authorKey: null, name: 'Unknown Author' })],
    });
    renderBooks();

    expect(await screen.findByText('Unknown Author')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('U')).toBeInTheDocument();
  });

  it('links every card to its author detail route', async () => {
    vi.mocked(api.booksLibrary).mockResolvedValue(LIBRARY);
    renderBooks();

    await screen.findByText('Rick Riordan');
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/books/authors/author-1',
      '/books/authors/author-2',
    ]);
  });

  it('shows the empty-library state', async () => {
    renderBooks();

    expect(await screen.findByText('No authors tracked yet.')).toBeInTheDocument();
  });

  it('reports a library load failure', async () => {
    vi.mocked(api.booksLibrary).mockRejectedValue(new Error('network down'));
    renderBooks();

    expect(await screen.findByText('Could not load your book library.')).toBeInTheDocument();
  });
});

describe('books wanted view (issue #46)', () => {
  it('renders the upgrade candidates behind the toggle', async () => {
    const user = userEvent.setup();
    vi.mocked(api.booksLibrary).mockResolvedValue(LIBRARY);
    vi.mocked(api.bookWanted).mockResolvedValue(WANTED);
    renderBooks();

    expect(await screen.findByText('Rick Riordan')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wanted' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await openWantedView(user);
    expect(await screen.findByText('Rick Riordan — The Lightning Thief')).toBeInTheDocument();
    expect(screen.getByText('Andy Weir — The Martian')).toBeInTheDocument();
    // The row carries the stored format grade and the edition's best id.
    expect(screen.getByText('9780345418265')).toBeInTheDocument();
    expect(screen.getByText('MOBI')).toBeInTheDocument();
    // An edition without any identifier still names its book context.
    expect(screen.getByText('Unknown edition')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wanted' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'Library' }));
    expect(await screen.findByText('Rick Riordan')).toBeInTheDocument();
  });

  it('links wanted rows to the book detail route', async () => {
    const user = userEvent.setup();
    vi.mocked(api.bookWanted).mockResolvedValue(WANTED);
    renderBooks();
    await openWantedView(user);

    const rowLinks = await screen.findAllByRole('link');
    expect(rowLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/books/books/book-1',
      '/books/books/book-2',
    ]);
  });

  it('shows the empty state when nothing is wanted', async () => {
    const user = userEvent.setup();
    renderBooks();
    await openWantedView(user);

    expect(
      await screen.findByText(
        "No upgrade candidates — every graded edition meets its author's profile cutoff.",
      ),
    ).toBeInTheDocument();
  });

  it('reports a wanted load failure', async () => {
    const user = userEvent.setup();
    vi.mocked(api.bookWanted).mockRejectedValue(new Error('network down'));
    renderBooks();
    await openWantedView(user);

    expect(await screen.findByText('Could not load your wanted list.')).toBeInTheDocument();
  });
});