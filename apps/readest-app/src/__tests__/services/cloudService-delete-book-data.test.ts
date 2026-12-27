// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

const listFilesMock = vi.fn();
const purgeFilesMock = vi.fn();
const deleteCloudFileMock = vi.fn();
vi.mock('@/libs/storage', () => ({
  listAllFiles: async (...a: unknown[]) => (await listFilesMock(...a)).files,
  purgeFiles: (...a: unknown[]) => purgeFilesMock(...a),
  deleteFile: (...a: unknown[]) => deleteCloudFileMock(...a),
  downloadFile: vi.fn(),
  uploadFile: vi.fn(),
  uploadReplicaFile: vi.fn(),
  createProgressHandler: vi.fn(),
  batchGetDownloadUrls: vi.fn(),
}));

import { deleteBook, deleteReplicaBundleFromCloud } from '@/services/cloudService';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';

const fs = {} as FileSystem;
const makeBook = (): Book =>
  ({ hash: 'h', title: 'Title', format: 'EPUB', uploadedAt: 1 }) as unknown as Book;

beforeEach(() => {
  listFilesMock.mockReset();
  purgeFilesMock.mockReset().mockResolvedValue({});
  deleteCloudFileMock.mockReset();
});

describe('deleteBook from Readest Cloud', () => {
  test("purges the book's synced data files", async () => {
    listFilesMock.mockResolvedValue({
      files: [
        { file_key: 'u1/Readest/Books/h/tts/a.mp3' },
        { file_key: 'u1/Readest/Books/h/tts/a.json' },
        { file_key: 'u1/Readest/Books/h/Title.epub' },
        { file_key: 'u1/Readest/Books/h/cover.png' },
      ],
    });
    const book = makeBook();
    await deleteBook(fs, book, 'cloud');
    await vi.waitFor(() =>
      expect(purgeFilesMock).toHaveBeenCalledWith(
        ['u1/Readest/Books/h/tts/a.mp3', 'u1/Readest/Books/h/tts/a.json'],
        true,
      ),
    );
    expect(listFilesMock).toHaveBeenCalledWith({ bookHash: 'h', search: '/h/' });
    expect(deleteCloudFileMock).toHaveBeenCalledTimes(2);
    expect(book.uploadedAt).toBeNull();
  });

  test('purges at most 100 files per request, as the purge route allows', async () => {
    // Over 100 keys, the route answers 400 and deletes nothing.
    const keys = Array.from({ length: 150 }, (_, i) => `u1/Readest/Books/h/tts/${i}-a.mp3`);
    listFilesMock.mockResolvedValue({ files: keys.map((file_key) => ({ file_key })) });
    await deleteBook(fs, makeBook(), 'cloud');
    await vi.waitFor(() => expect(purgeFilesMock).toHaveBeenCalledTimes(2));
    expect(purgeFilesMock.mock.calls.map(([batch]) => (batch as string[]).length)).toEqual([
      100, 50,
    ]);
    expect(purgeFilesMock.mock.calls.flatMap(([batch]) => batch as string[])).toEqual(keys);
  });

  test('warns when some files could not be purged', async () => {
    listFilesMock.mockResolvedValue({ files: [{ file_key: 'u1/Readest/Books/h/tts/a.mp3' }] });
    purgeFilesMock.mockResolvedValue({ failedCount: 1, failed: [{ fileKey: 'k', error: 'x' }] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await deleteBook(fs, makeBook(), 'cloud');
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('1')));
    warn.mockRestore();
  });

  test('a book with no synced data purges nothing', async () => {
    listFilesMock.mockResolvedValue({ files: [{ file_key: 'u1/Readest/Books/h/Title.epub' }] });
    await deleteBook(fs, makeBook(), 'cloud');
    await vi.waitFor(() => expect(listFilesMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(purgeFilesMock).not.toHaveBeenCalled();
  });

  // A feed has no book file, so uploadedAt stays null even with a cover in storage.
  test.each([
    ['custom', 100, ['Readest/Books/h/cover.png']],
    [undefined, undefined, []],
    // A purge clears the hash before the cloud delete runs (#9348).
    [null, 200, ['Readest/Books/h/cover.png']],
  ])('removes a feed cover it uploaded (coverHash %s, #9096)', async (coverHash, stamp, deleted) => {
    const url = buildFeedBookUrl('https://librivox.org/rss/latest_releases');
    const feed = { ...makeBook(), url, uploadedAt: null, coverHash, coverUpdatedAt: stamp };
    await deleteBook(fs, feed, 'cloud');
    expect(deleteCloudFileMock.mock.calls.map(([key]) => key)).toEqual(deleted);
  });

  test('removes the articles a feed synced (#9348)', async () => {
    listFilesMock.mockResolvedValue({
      files: [{ file_key: 'u1/Readest/Books/h/articles/a.json' }],
    });
    const url = buildFeedBookUrl('https://librivox.org/rss/latest_releases');
    await deleteBook(fs, { ...makeBook(), url, uploadedAt: null }, 'cloud');
    await vi.waitFor(() =>
      expect(purgeFilesMock).toHaveBeenCalledWith(['u1/Readest/Books/h/articles/a.json'], true),
    );
  });

  test('fails when a feed cover cannot be deleted', async () => {
    deleteCloudFileMock.mockRejectedValue(new Error('network error'));
    const url = buildFeedBookUrl('https://librivox.org/rss/latest_releases');
    const feed = { ...makeBook(), url, uploadedAt: null, coverHash: 'custom' };
    await expect(deleteBook(fs, feed, 'cloud')).rejects.toThrow('network error');
  });

  test('fails when a font, image or dictionary file cannot be deleted', async () => {
    deleteCloudFileMock.mockRejectedValue(new Error('network error'));
    await expect(deleteReplicaBundleFromCloud('font', 'r1', ['a.ttf'])).rejects.toThrow(
      'network error',
    );
  });

  test('a failed listing still clears uploadedAt', async () => {
    listFilesMock.mockRejectedValue(new Error('List files failed'));
    const book = makeBook();
    await expect(deleteBook(fs, book, 'cloud')).resolves.toBeUndefined();
    expect(book.uploadedAt).toBeNull();
  });
});
