import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const src = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

const alias = {
  '@mediarr/shared': src('./packages/shared/src/index.ts'),
  '@mediarr/db': src('./packages/db/src/index.ts'),
  '@mediarr/module-api': src('./packages/module-api/src/index.ts'),
  '@mediarr/queue': src('./packages/queue/src/index.ts'),
  '@mediarr/module-tv': src('./modules/tv/src/index.ts'),
  '@mediarr/module-movies': src('./modules/movies/src/index.ts'),
  '@mediarr/module-music': src('./modules/music/src/index.ts'),
  '@mediarr/module-books': src('./modules/books/src/index.ts'),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          include: [
            'apps/server/src/**/*.test.ts',
            'packages/*/src/**/*.test.ts',
            'modules/*/src/**/*.test.ts',
          ],
          environment: 'node',
        },
      },
      {
        resolve: { alias },
        test: {
          include: ['apps/web/src/**/*.test.ts', 'apps/web/src/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: [src('./apps/web/src/test/setup.ts')],
        },
      },
    ],
  },
});