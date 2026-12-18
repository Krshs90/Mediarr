import type { BookAdminStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class BookManagementError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'BookManagementError';
  }
}

export interface BookManagementServiceDeps {
  store: BookAdminStore;
}

export interface BookManagementService {
  setAuthorMonitored(
    authorId: string,
    monitored: boolean,
  ): Promise<{ authorId: string; monitored: boolean }>;
  setBookMonitored(bookId: string, monitored: boolean): Promise<{ bookId: string; monitored: boolean }>;
}

export function createBookManagementService(
  deps: BookManagementServiceDeps,
): BookManagementService {
  return {
    async setAuthorMonitored(authorId, monitored) {
      if (!(await deps.store.setAuthorMonitored(authorId, monitored))) {
        throw new BookManagementError(404, 'author_not_found');
      }
      return { authorId, monitored };
    },

    async setBookMonitored(bookId, monitored) {
      if (!(await deps.store.setBookMonitored(bookId, monitored))) {
        throw new BookManagementError(404, 'book_not_found');
      }
      return { bookId, monitored };
    },
  };
}