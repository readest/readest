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

import { deleteFile, downloadFile } from '@/libs/storage';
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
