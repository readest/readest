// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ClosableFile } from '@/utils/file';

const CACHE = '/data/user/0/com.bilingify.readest/cache';
const openMock = vi.fn();
const removeMock = vi.fn().mockResolvedValue(undefined);
const copyURIToPathMock = vi.fn().mockResolvedValue({ success: true });

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'android' }));

vi.mock('@tauri-apps/plugin-fs', () => ({
  open: (...args: unknown[]) => openMock(...args),
  remove: (...args: unknown[]) => removeMock(...args),
  BaseDirectory: { AppData: 14, AppCache: 16, Temp: 12 },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock('@tauri-apps/api/path', () => ({
  join: (...parts: string[]) => Promise.resolve(parts.join('/')),
  basename: (p: string) => Promise.resolve(decodeURIComponent(p).split('/').pop() ?? p),
  appCacheDir: () => Promise.resolve('/data/user/0/com.bilingify.readest/cache'),
}));

vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  copyURIToPath: (...args: unknown[]) => copyURIToPathMock(...args),
}));

import { nativeFileSystem } from '@/services/nativeAppService';

const openPicked = (uri: string) => nativeFileSystem.openFile(uri, 'None') as Promise<ClosableFile>;

// Recents and most providers can't be read in place, so openFile copies the
// pick into the cache, and nothing removed the copy (#9836).
describe('nativeFileSystem.openFile with a file picked on Android', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openMock.mockResolvedValue({
      stat: async () => ({ size: 10, mtime: new Date(0) }),
      close: async () => {},
    });
  });

  test.each([
    'epub',
    'pdf',
    'PDF',
    'mobi',
    'cbz',
    'txt',
    'm4b',
  ])('discards the cache copy of a .%s, never the picked file', async (ext) => {
    const file = await openPicked(`content://com.example.documents/document/Alice.${ext}`);
    expect(removeMock).not.toHaveBeenCalled();

    await file.discardTemporaryCopy?.();

    const { dst } = copyURIToPathMock.mock.calls[0]![0] as { dst: string };
    expect(dst.startsWith(`${CACHE}/`)).toBe(true);
    expect(removeMock.mock.calls).toEqual([[dst]]);
  });

  test('has nothing to discard for a file opened in place', async () => {
    const file = await openPicked(
      'content://com.android.externalstorage.documents/document/primary%3AAlice.epub',
    );

    expect(copyURIToPathMock).not.toHaveBeenCalled();
    expect(file.discardTemporaryCopy).toBeUndefined();
  });

  test('removes the copy when it cannot be opened, and reports the open error', async () => {
    openMock.mockRejectedValue(new Error('open failed'));
    removeMock.mockRejectedValueOnce(new Error('remove failed'));

    await expect(openPicked('content://com.example.documents/document/Alice.epub')).rejects.toThrow(
      'open failed',
    );

    const { dst } = copyURIToPathMock.mock.calls[0]![0] as { dst: string };
    expect(removeMock.mock.calls).toEqual([[dst]]);
  });
});
