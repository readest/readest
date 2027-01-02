// @vitest-environment node
import { describe, it, expect } from 'vitest';

import { getWatchedFolderExtensions, selectNewImportableFiles } from '@/services/bookService';

/**
 * A folder imported with only EPUB ticked and "Auto-import new books from this
 * folder" on still got every PDF in it moments later: the watched-folder
 * rescan looked for every supported format instead of the ones ticked when the
 * folder was imported. These tests run the rescan's filter with the formats
 * the folder was watched with.
 */
const WATCHED = '/home/me/Books';
const SCANNED = [
  { fullPath: '/home/me/Books/dune.epub', size: 40960 },
  { fullPath: '/home/me/Books/manual.pdf', size: 40960 },
  { fullPath: '/home/me/Books/Comics/issue1.cbz', size: 40960 },
];

const rescan = (formatsByFolder?: Record<string, string[]>) =>
  selectNewImportableFiles(SCANNED, {
    extensions: getWatchedFolderExtensions(WATCHED, formatsByFolder),
    minSizeBytes: 20 * 1024,
    existingPaths: new Set<string>(),
    osPlatform: 'linux',
  }).map((entry) => entry.fullPath);

describe('auto-import: formats of newly-found books', () => {
  it('picks up only the formats ticked for the folder', () => {
    expect(rescan({ [WATCHED]: ['epub'] })).toEqual(['/home/me/Books/dune.epub']);
    expect(rescan({ [WATCHED]: ['epub', 'cbz', 'zip'] })).toEqual([
      '/home/me/Books/dune.epub',
      '/home/me/Books/Comics/issue1.cbz',
    ]);
  });

  it("does not apply another folder's formats", () => {
    expect(rescan({ '/home/me/Comics': ['cbz'], [WATCHED]: ['pdf'] })).toEqual([
      '/home/me/Books/manual.pdf',
    ]);
  });

  // #10219: an MP3 or M4A is an audiobook only when picked by hand; a folder of
  // them is more often music.
  it('leaves MP3 and M4A files out of a folder by default', () => {
    expect(getWatchedFolderExtensions(WATCHED, undefined)).not.toContain('mp3');
    expect(getWatchedFolderExtensions(WATCHED, undefined)).not.toContain('m4a');
  });

  it('picks up every supported format for a folder watched before formats were recorded', () => {
    const all = SCANNED.map((entry) => entry.fullPath);
    expect(rescan(undefined)).toEqual(all);
    expect(rescan({ '/home/me/Comics': ['cbz'] })).toEqual(all);
  });
});
