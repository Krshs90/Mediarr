import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import BookDetail from './BookDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type { BookBookDetailDto, BookEditionDto, BookGrabDto, UserDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      bookDetail: vi.fn(),
      bookAuthorDetail: vi.fn(),
      bookReleasesSearch: vi.fn(),
      bookGrabRelease: vi.fn(),
      bookGrabs: vi.fn(),
      setBookMonitored: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

const VIEWER: UserDto = {
  id: 'u2',
  username: 'viewer',
  role: 'user',
  createdAt: '2026-12-09T00:00:00.000Z',
};

function editionDto(overrides: Partial<BookEditionDto> = {}): BookEditionDto {
  return {
    id: 'edition-1',
    bookId: 'book-1',
    editionKey: 'OL12345W',
    isbn10: '034541826X',
    isbn13: '9780345418265',
    format: 'epub',
    mediaItemId: null,
    filePath: '/data/media/books/rick-riordan/the-lightning-thief.epub',
    quality: { format: 'epub', gradedFrom: 'filename' },
    ...overrides,
  };
}

function detailFixture(
  overrides: Partial<BookBookDetailDto> = {},
): BookBookDetailDto {
  return {
    book: {
      id: 'book-1',
      authorId: 'author-1',
      title: 'The Lightning Thief',
      workKey: 'OL26321W',
      year: 2005,
      monitored: true,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    editions: [editionDto()],
    ...overrides,
  };
}

const GRAB_RELEASE_TITLE = 'Rick Riordan - The Lightning Thief (2005) [EPUB]';
const GRAB_MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

function grabDto(overrides: Partial<BookGrabDto> = {}): BookGrabDto {
  return {
    id: 'grab-1',
    bookId: 'book-1',
    title: GRAB_RELEASE_TITLE,
    downloadUrl: GRAB_MAGNET,
    guid: 'guid-1',
    size: 2048,
    seeders: 4,
    category: 7020,
    clientId: 'client-1',
    clientName: 'Home Transmission',
    torrentId: 'torrent-1',
    status: 'sent',
    reason: null,
    rootFolderId: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function renderDetail(user: UserDto = ADMIN) {
  vi.mocked(api.me).mockResolvedValue({ user });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/books/books/book-1']}>
          <Routes>
            <Route path="/books/books/:id" element={<BookDetail />} />
            <Route path="/books/authors/:id" element={<p>Author detail</p>} />
            <Route path="/books" element={<p>Books grid</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.bookDetail).mockReset();
  vi.mocked(api.bookAuthorDetail).mockReset();
  vi.mocked(api.bookReleasesSearch).mockReset();
  vi.mocked(api.bookGrabRelease).mockReset();
  vi.mocked(api.bookGrabs).mockReset();
  vi.mocked(api.setBookMonitored).mockReset();
  // Defaults: a loaded detail, the author row resolved, empty search results.
  vi.mocked(api.bookDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.bookAuthorDetail).mockResolvedValue({
    author: {
      id: 'author-1',
      authorKey: 'OL26320A',
      name: 'Rick Riordan',
      sortName: 'Riordan, Rick',
      monitored: true,
      path: null,
      qualityProfileId: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    books: [],
  });
  vi.mocked(api.bookReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.bookGrabRelease).mockResolvedValue(grabDto());
  vi.mocked(api.bookGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.setBookMonitored).mockResolvedValue({ bookId: 'book-1', monitored: false });
});

describe('book detail page (issue #46)', () => {
  it('renders the book header with author link, year and file state', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'The Lightning Thief' })).toBeInTheDocument();
    const authorLink = screen.getByRole('link', { name: 'Rick Riordan' });
    expect(authorLink).toHaveAttribute('href', '/books/authors/author-1');
    expect(screen.getByText(/2005/)).toBeInTheDocument();
    expect(screen.getByText('1 edition · All files present')).toBeInTheDocument();
    expect(screen.getByText('OpenLibrary OL26321W')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Back to the author' })).toHaveAttribute(
      'href',
      '/books/authors/author-1',
    );
  });

  it('counts missing files across editions', async () => {
    vi.mocked(api.bookDetail).mockResolvedValue(
      detailFixture({
        editions: [
          editionDto(),
          editionDto({ id: 'edition-2', isbn13: null, isbn10: null, format: null, filePath: null, quality: null }),
        ],
      }),
    );
    renderDetail();

    expect(await screen.findByText('2 editions · 1/2 files present')).toBeInTheDocument();
  });

  it('renders the edition list with ISBNs, paths and format badges', async () => {
    vi.mocked(api.bookDetail).mockResolvedValue(
      detailFixture({
        editions: [
          editionDto(),
          editionDto({
            id: 'edition-2',
            isbn13: null,
            format: 'fb2',
            filePath: '/data/media/books/rick-riordan/the-lightning-thief.fb2',
            quality: null,
          }),
          editionDto({
            id: 'edition-3',
            isbn10: null,
            isbn13: null,
            format: null,
            filePath: null,
            quality: null,
          }),
        ],
      }),
    );
    renderDetail();

    expect(await screen.findByText('9780345418265')).toBeInTheDocument();
    expect(screen.getByText('/data/media/books/rick-riordan/the-lightning-thief.epub')).toBeInTheDocument();
    expect(screen.getByText('EPUB')).toBeInTheDocument();
    // ISBN-10 shows when the ISBN-13 is absent; a file outside the graded
    // vocabulary grades "Ungraded" — never a guess.
    expect(screen.getByText('034541826X')).toBeInTheDocument();
    expect(screen.getByText('Ungraded')).toBeInTheDocument();
    // A file-less edition stays honest: em dashes and a "No file" pill.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('No file')).toBeInTheDocument();
  });

  it('answers 404 with a specific sentence', async () => {
    vi.mocked(api.bookDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    renderDetail();

    expect(await screen.findByText('Book not found.')).toBeInTheDocument();
  });
});

describe('book detail admin flows (issue #46)', () => {
  it('toggles book monitoring', async () => {
    const user = userEvent.setup();
    renderDetail();

    const toggle = await screen.findByRole('button', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(api.setBookMonitored).toHaveBeenCalledWith('book-1', false);
  });

  it('shows a management failure as inline text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setBookMonitored).mockRejectedValue(
      new ApiError(404, { error: 'book_not_found' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Monitored' }));
    expect(await screen.findByText('Book not found.')).toBeInTheDocument();
  });

  it('hides the monitored toggle from non-admin users', async () => {
    renderDetail(VIEWER);

    expect(await screen.findByRole('heading', { name: 'The Lightning Thief' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Monitored' })).not.toBeInTheDocument();
  });
});

describe('book release search (issue #46)', () => {
  it('searches with the author-and-title prefill', async () => {
    const user = userEvent.setup();
    renderDetail();

    // The prefill only switches to "author title" once the author row
    // resolves — wait for the render that proves it landed.
    expect(await screen.findByRole('link', { name: 'Rick Riordan' })).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('Rick Riordan The Lightning Thief');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.bookReleasesSearch).toHaveBeenCalledWith('Rick Riordan The Lightning Thief');
  });

  it('falls back to the book title alone while the author row is unresolved', async () => {
    // A promise that never settles keeps the author query pending — the
    // prefill must stay the book title alone. (A rejected promise would
    // fire an unhandled rejection before react-query attaches.)
    vi.mocked(api.bookAuthorDetail).mockReturnValue(
      new Promise<never>(() => undefined),
    );
    renderDetail();

    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('The Lightning Thief');
  });
});

describe('book grab capability (#176)', () => {
  /** One search result the panel renders — the grab target. */
  function searchWithOneRelease() {
    vi.mocked(api.bookReleasesSearch).mockResolvedValue({
      results: [
        {
          title: GRAB_RELEASE_TITLE,
          size: 2048,
          seeders: 4,
          leechers: 0,
          downloadUrl: GRAB_MAGNET,
          guid: 'guid-1',
          category: 7020,
        },
      ],
      errors: [],
    });
  }

  it('grabs a searched release with the book scope and refreshes the history', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    renderDetail();

    // Wait for the author row first: the panel remounts on the resolved
    // author name, which would wipe an earlier search's results.
    expect(await screen.findByRole('link', { name: 'Rick Riordan' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(await screen.findByRole('button', { name: 'Grab' }));

    expect(api.bookGrabRelease).toHaveBeenCalledWith({
      title: GRAB_RELEASE_TITLE,
      downloadUrl: GRAB_MAGNET,
      guid: 'guid-1',
      size: 2048,
      seeders: 4,
      category: 7020,
      bookId: 'book-1',
    });
    // The button confirms the grab, and the history query is scoped to
    // this book (the invalidation refires it).
    expect(await screen.findByRole('button', { name: 'Grabbed' })).toBeInTheDocument();
    expect(api.bookGrabs).toHaveBeenCalledWith('book-1');
  });

  it('renders the book grab history', async () => {
    vi.mocked(api.bookGrabs).mockResolvedValue({ grabs: [grabDto()] });
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Grabs' })).toBeInTheDocument();
    expect(screen.getByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.getByText('Sent')).toBeInTheDocument();
  });

  it('shows a failed import reason on the history row', async () => {
    vi.mocked(api.bookGrabs).mockResolvedValue({
      grabs: [grabDto({ status: 'failed', reason: 'no_root_folder' })],
    });
    renderDetail();

    expect(await screen.findByText('Import failed: no_root_folder')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows a grab failure under the release row', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    vi.mocked(api.bookGrabRelease).mockRejectedValue(
      new ApiError(400, { error: 'not_grabbable' }),
    );
    renderDetail();

    // Wait for the author row before searching (the panel remount wipes
    // an earlier search's results).
    expect(await screen.findByRole('link', { name: 'Rick Riordan' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(screen.getByRole('button', { name: 'Grab' }));

    expect(await screen.findByText(/pushed to a download client/)).toBeInTheDocument();
  });

  it('hides the grab button and history from non-admin users', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    renderDetail(VIEWER);

    // The search itself stays user-scoped; only the acquisition surface
    // is admin-only. Wait for the author row before searching (the panel
    // remount wipes an earlier search's results).
    expect(await screen.findByRole('link', { name: 'Rick Riordan' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    expect(await screen.findByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Grab' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Grabs' })).not.toBeInTheDocument();
    expect(api.bookGrabs).not.toHaveBeenCalled();
    expect(api.bookGrabRelease).not.toHaveBeenCalled();
  });
});