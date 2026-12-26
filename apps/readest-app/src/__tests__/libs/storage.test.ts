// @vitest-environment node
import { describe, test, expect, vi, beforeEach } from 'vitest';

vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => 'https://api.test',
  isWebAppPlatform: () => false,
}));
vi.mock('@/utils/access', () => ({ getUserID: vi.fn() }));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: vi.fn() }));
vi.mock('@/utils/transfer', () => ({
  tauriUpload: vi.fn(),
  tauriDownload: vi.fn(),
  webUpload: vi.fn(),
  webDownload: vi.fn(),
}));

import { deleteFile, downloadFile, purgeFiles } from '@/libs/storage';
import { getUserID } from '@/utils/access';
import { fetchWithAuth } from '@/utils/fetch';
import { tauriDownload } from '@/utils/transfer';
import type { AppService } from '@/types/system';

describe('deleteFile (cloud)', () => {
  beforeEach(() => vi.clearAllMocks());

  test('rejects when the delete request fails', async () => {
    vi.mocked(getUserID).mockResolvedValue('user-1');
    vi.mocked(fetchWithAuth).mockRejectedValue(new Error('network down'));

    await expect(deleteFile('books/x.epub')).rejects.toThrow('network down');
  });

  test('rejects when the user is not authenticated', async () => {
    vi.mocked(getUserID).mockResolvedValue(null);

    await expect(deleteFile('books/x.epub')).rejects.toThrow('Not authenticated');
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  // A book without a cover, or a retry after half of the files were deleted.
  test('a file that is already gone counts as deleted', async () => {
    vi.mocked(getUserID).mockResolvedValue('user-1');
    vi.mocked(fetchWithAuth).mockRejectedValue(new Error('File not found'));

    await expect(deleteFile('books/x.epub')).resolves.toBeUndefined();
  });
});

// #9484
test('downloadFile lets its caller cancel the download', async () => {
  const { signal } = new AbortController();
  const appService = {} as AppService;
  await downloadFile({ appService, dst: '/cache/1.m4b', cfp: '', url: 'http://x/1.m4b', signal });
  expect(vi.mocked(tauriDownload).mock.lastCall![7]).toBe(signal);
});

describe('purgeFiles', () => {
  beforeEach(() => vi.clearAllMocks());

  // A delete whose reply never came can have removed the files. Trying again
  // must finish it, so that their books stop being marked as uploaded.
  test('files that are already gone count as deleted', async () => {
    vi.mocked(fetchWithAuth).mockRejectedValue(new Error('No matching files found'));

    await expect(purgeFiles(['user-1/a', 'user-1/b'], true)).resolves.toEqual({
      success: ['user-1/a', 'user-1/b'],
      failed: [],
      deletedCount: 2,
      failedCount: 0,
    });
  });

  test('only the files still there can fail when some are already gone', async () => {
    const failed = [
      { fileKey: 'user-1/b', error: 'File not found or already deleted' },
      { fileKey: 'user-1/c', error: 'storage error' },
    ];
    vi.mocked(fetchWithAuth).mockResolvedValue(
      Response.json({ success: ['user-1/a'], failed, deletedCount: 1, failedCount: 2 }),
    );

    await expect(purgeFiles(['user-1/a', 'user-1/b', 'user-1/c'], true)).resolves.toEqual({
      success: ['user-1/a', 'user-1/b'],
      failed: [{ fileKey: 'user-1/c', error: 'storage error' }],
      deletedCount: 2,
      failedCount: 1,
    });
  });

  test('rejects when the request fails', async () => {
    vi.mocked(fetchWithAuth).mockRejectedValue(new Error('network down'));

    await expect(purgeFiles(['user-1/a'], true)).rejects.toThrow('Purge files failed');
  });
});
