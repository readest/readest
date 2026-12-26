// @vitest-environment node
import { describe, it, expect } from 'vitest';

import { getWatchedFolderMinSizeBytes, selectNewImportableFiles } from '@/services/bookService';

/**
 * A folder imported with "File size larger than" set to 0 KB still had its new
 * files under 20 KiB skipped: the watched-folder rescan used a fixed threshold
 * instead of the one chosen when the folder was imported (#9194). These tests
 * run the rescan's filter with the threshold the folder was watched with.
 */
const WATCHED = '/home/me/Notes';
const SCANNED = [
  { fullPath: '/home/me/Notes/short.md', size: 10000 },
  { fullPath: '/home/me/Notes/almost.md', size: 20479 },
  { fullPath: '/home/me/Notes/long.md', size: 20480 },
  { fullPath: '/home/me/Notes/longer.md', size: 102400 },
];

const rescan = (minSizesByFolder?: Record<string, number>) =>
  selectNewImportableFiles(SCANNED, {
    extensions: ['md'],
    minSizeBytes: getWatchedFolderMinSizeBytes(WATCHED, minSizesByFolder),
    existingPaths: new Set<string>(),
    osPlatform: 'linux',
  }).map((entry) => entry.fullPath);

describe('auto-import: minimum size of newly-found books', () => {
  it('picks up files of any size for a folder watched with 0 KB', () => {
    expect(rescan({ [WATCHED]: 0 })).toEqual(SCANNED.map((entry) => entry.fullPath));
  });

  it('skips files under a threshold above the default', () => {
    expect(rescan({ [WATCHED]: 50 })).toEqual(['/home/me/Notes/longer.md']);
  });

  it("falls back to 20 KB without the folder's own threshold", () => {
    const atLeast20KB = ['/home/me/Notes/long.md', '/home/me/Notes/longer.md'];
    expect(rescan(undefined)).toEqual(atLeast20KB);
    expect(rescan({ '/home/me/Books': 0 })).toEqual(atLeast20KB);
  });
});
