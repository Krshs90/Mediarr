import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AuthorDetail from './AuthorDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type {
  BookDto,
  BookLibraryDetailDto,
  BookQualityProfileDto,
  UserDto,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      bookAuthorDetail: vi.fn(),
      bookReleasesSearch: vi.fn(),
      setAuthorMonitored: vi.fn(),
      setAuthorQualityProfile: vi.fn(),
      bookQualityProfiles: vi.fn(),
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

const PROFILE: BookQualityProfileDto = {
  id: 'qp-1',
  name: 'Ebooks',
  isDefault: false,
  qualities: [{ format: 'epub' }],
  upgradeAllowed: true,
  createdAt: '2026-12-15T00:00:00.000Z',
};

function bookDto(overrides: Partial<BookDto> = {}): BookDto {
  return {
    id: 'book-1',
    authorId: 'author-1',
    title: 'The Lightning Thief',
    workKey: 'OL26321W',
    year: 2005,
    monitored: true,
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function detailFixture(
  overrides: Partial<BookLibraryDetailDto> = {},
): BookLibraryDetailDto {
  return {
    author: {
      id: 'author-1',
      authorKey: 'OL26320A',
      name: 'Rick Riordan',
      sortName: 'Riordan, Rick',
      monitored: true,
      path: '/data/media/books/rick-riordan',
      qualityProfileId: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    books: [bookDto()],
    ...overrides,
  };
}

function renderDetail(user: UserDto = ADMIN) {
  vi.mocked(api.me).mockResolvedValue({ user });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/books/authors/author-1']}>
          <Routes>
            <Route path="/books/authors/:id" element={<AuthorDetail />} />
            <Route path="/books" element={<p>Books grid</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.bookAuthorDetail).mockReset();
  vi.mocked(api.bookReleasesSearch).mockReset();
  vi.mocked(api.setAuthorMonitored).mockReset();
  vi.mocked(api.setAuthorQualityProfile).mockReset();
  vi.mocked(api.bookQualityProfiles).mockReset();
  // Defaults: a loaded detail, empty profile list and search results.
  vi.mocked(api.bookAuthorDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.bookReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.bookQualityProfiles).mockResolvedValue([]);
  vi.mocked(api.setAuthorMonitored).mockResolvedValue({ authorId: 'author-1', monitored: false });
  vi.mocked(api.setAuthorQualityProfile).mockResolvedValue({
    authorId: 'author-1',
    profileId: null,
  });
});

describe('author detail page (issue #46)', () => {
  it('renders the author header with OpenLibrary key, path and book count', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Rick Riordan' })).toBeInTheDocument();
    expect(screen.getByText('1 book')).toBeInTheDocument();
    expect(screen.getByText('OpenLibrary OL26320A')).toBeInTheDocument();
    expect(screen.getByText('/data/media/books/rick-riordan')).toBeInTheDocument();
  });

  it('links books to the book detail route and back to the grid', async () => {
    renderDetail();

    const bookLink = await screen.findByRole('link', { name: 'The Lightning Thief' });
    expect(bookLink).toHaveAttribute('href', '/books/books/book-1');
    expect(screen.getByRole('link', { name: '← Back to books' })).toHaveAttribute(
      'href',
      '/books',
    );
  });

  it('shows the empty-books state', async () => {
    vi.mocked(api.bookAuthorDetail).mockResolvedValue(detailFixture({ books: [] }));
    renderDetail();

    expect(
      await screen.findByText(
        'No books tracked yet — import the book library to fill this author in.',
      ),
    ).toBeInTheDocument();
  });

  it('answers 404 with a specific sentence', async () => {
    vi.mocked(api.bookAuthorDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    renderDetail();

    expect(await screen.findByText('Author not found.')).toBeInTheDocument();
  });
});

describe('author detail admin flows (issue #46)', () => {
  it('toggles author monitoring', async () => {
    const user = userEvent.setup();
    renderDetail();

    const toggle = await screen.findByRole('button', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(api.setAuthorMonitored).toHaveBeenCalledWith('author-1', false);
  });

  it('assigns a quality profile and resets to the default', async () => {
    const user = userEvent.setup();
    vi.mocked(api.bookQualityProfiles).mockResolvedValue([PROFILE]);
    renderDetail();

    const select = await screen.findByRole('combobox', { name: 'Quality profile' });
    // The select stays disabled until the profile list lands — wait for an
    // option before interacting.
    await screen.findByRole('option', { name: 'Ebooks' });
    await user.selectOptions(select, 'qp-1');
    expect(api.setAuthorQualityProfile).toHaveBeenCalledWith('author-1', 'qp-1');

    await user.selectOptions(select, '');
    expect(api.setAuthorQualityProfile).toHaveBeenCalledWith('author-1', null);
  });

  it('shows a management failure as inline text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setAuthorMonitored).mockRejectedValue(
      new ApiError(404, { error: 'author_not_found' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('button', { name: 'Monitored' }));
    expect(await screen.findByText('Author not found.')).toBeInTheDocument();
  });

  it('hides the management controls from non-admin users', async () => {
    renderDetail(VIEWER);

    expect(await screen.findByRole('heading', { name: 'Rick Riordan' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Monitored' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Quality profile' })).not.toBeInTheDocument();
  });
});

describe('author release search (issue #46)', () => {
  it('searches with the author name prefilled', async () => {
    const user = userEvent.setup();
    vi.mocked(api.bookReleasesSearch).mockResolvedValue({
      results: [
        {
          guid: 'r1',
          title: 'Rick Riordan - The Lightning Thief (2005) [EPUB]',
          size: 3_145_728,
          seeders: 7,
          leechers: null,
          category: 7020,
          downloadUrl: 'https://example.invalid/nzb',
        },
      ],
      errors: [],
    });
    renderDetail();

    const input = await screen.findByRole('textbox', { name: 'Release search query' });
    expect(input).toHaveValue('Rick Riordan');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.bookReleasesSearch).toHaveBeenCalledWith('Rick Riordan');
    expect(
      await screen.findByText('Rick Riordan - The Lightning Thief (2005) [EPUB]'),
    ).toBeInTheDocument();
  });
});