// @vitest-environment node
import { describe, test, expect, vi, beforeEach } from 'vitest';

vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => 'https://api.test',
  isWebAppPlatform: () => true,
}));
vi.mock('@/utils/access', () => ({ getUserID: vi.fn() }));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: vi.fn() }));
vi.mock('@/utils/transfer', () => ({
  tauriUpload: vi.fn(),
  tauriDownload: vi.fn(),
  webUpload: vi.fn(),
  webDownload: vi.fn(),
}));

import { downloadFile } from '@/libs/storage';
import { webDownload } from '@/utils/transfer';
import type { AppService } from '@/types/system';

// A web download is staged in a temporary file (#8128). Once the bytes are
// written into the app's storage the temporary file has to go, written or not.
describe('downloadFile on the web', () => {
  const dispose = vi.fn(async () => {});
  const writeFile = vi.fn();
  const appService = { writeFile } as unknown as AppService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(webDownload).mockResolvedValue({
      headers: { etag: '"v1"' },
      blob: new Blob([new Uint8Array([1, 2, 3])]),
      dispose,
    });
  });

  test('removes the temporary download after writing it', async () => {
    const headers = await downloadFile({ appService, dst: 'Cache/a.epub', cfp: '', url: 'u' });

    // Handed over as a File, not copied into memory first (#8367).
    expect(writeFile).toHaveBeenCalledWith('Cache/a.epub', 'None', expect.any(File));
    const written = writeFile.mock.calls[0]![2] as File;
    expect(written.name).toBe('a.epub');
    expect(new Uint8Array(await written.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(headers).toEqual({ etag: '"v1"' });
  });

  test('removes the temporary download when writing it fails', async () => {
    writeFile.mockRejectedValueOnce(new Error('quota exceeded'));

    await expect(
      downloadFile({ appService, dst: 'Cache/a.epub', cfp: '', url: 'u' }),
    ).rejects.toThrow('quota exceeded');
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
