import { DOWNLOAD_IMPORT_REASON } from '@mediarr/shared';
import { describe, expect, it } from 'vitest';
import { LOCAL_FAILURE_REASONS } from './failures.js';

describe('LOCAL_FAILURE_REASONS', () => {
  it('sends auto-search after another release only when the download was at fault', () => {
    const searchesAgain = DOWNLOAD_IMPORT_REASON.options.filter(
      (reason) => !LOCAL_FAILURE_REASONS.includes(reason),
    );
    expect(searchesAgain).toEqual(['no_files', 'unparseable']);
  });
});
