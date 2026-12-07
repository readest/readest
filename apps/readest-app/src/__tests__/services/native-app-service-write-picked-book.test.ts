// @vitest-environment node
import { describe, test, expect, vi, beforeEach } from 'vitest';

const fsCopyFileMock = vi.fn();
const fsWriteFileMock = vi.fn().mockResolvedValue(undefined);
const copyURIToPathMock = vi.fn().mockResolvedValue({ success: true });

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'android' }));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn().mockResolvedValue(true),
  mkdir: vi.fn().mockResolvedValue(undefined),
  copyFile: (...args: unknown[]) => fsCopyFileMock(...args),
  writeFile: (...args: unknown[]) => fsWriteFileMock(...args),
  BaseDirectory: { AppData: 14, AppCache: 16, Temp: 12 },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock('@tauri-apps/api/path', () => ({
  join: (...parts: string[]) => Promise.resolve(parts.join('/')),
  basename: (p: string) => Promise.resolve(p.split('/').pop() ?? p),
  appDataDir: () => Promise.resolve('/data/user/0/com.bilingify.readest'),
  appConfigDir: () => Promise.resolve('/tmp/app-config'),
  appCacheDir: () => Promise.resolve('/data/user/0/com.bilingify.readest/cache'),
  appLogDir: () => Promise.resolve('/tmp/app-log'),
  tempDir: () => Promise.resolve('/tmp'),
}));

vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  copyURIToPath: (...args: unknown[]) => copyURIToPathMock(...args),
}));

vi.mock('@/utils/file', () => ({
  NativeFile: class extends File {
    constructor(private fp: string) {
      super(['0123456789'], 'HP1.epub');
    }
    getNativeLocation() {
      return { path: this.fp, baseDir: null };
    }
  },
  RemoteFile: class {},
}));

import { nativeFileSystem } from '@/services/nativeAppService';
import { NativeFile } from '@/utils/file';

// Picking a book through Android's Internal storage root opens it in place as a
// content:// URI. The Rust copy rejects that ("URL is not a valid path"), so the
// write fell back to streaming it 1 MB per IPC round trip: about 7 minutes for a
// 500 MB book on the emulator, long enough to be interrupted (#8307).
describe('nativeFileSystem.writeFile with a picked NativeFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fsCopyFileMock.mockImplementation(async (from: string) => {
      if (from.startsWith('content://')) throw new Error('URL is not a valid path');
    });
  });

  test('copies a content:// source natively instead of streaming it', async () => {
    const uri = 'content://com.android.externalstorage.documents/document/primary%3AHP1.epub';

    await nativeFileSystem.writeFile('hash-8307/HP1.epub', 'Books', new NativeFile(uri));

    expect(copyURIToPathMock).toHaveBeenCalledWith({
      uri,
      dst: '/data/user/0/com.bilingify.readest/Readest/Books/hash-8307/HP1.epub',
    });
    expect(fsWriteFileMock).not.toHaveBeenCalled();
  });

  test('still copies a file path with the Rust copy', async () => {
    const cached = '/data/user/0/com.bilingify.readest/cache/0b1e.epub';

    await nativeFileSystem.writeFile('hash-8307/HP1.epub', 'Books', new NativeFile(cached));

    expect(fsCopyFileMock).toHaveBeenCalledWith(
      cached,
      'Readest/Books/hash-8307/HP1.epub',
      expect.objectContaining({ toPathBaseDir: 14 }),
    );
    expect(copyURIToPathMock).not.toHaveBeenCalled();
    expect(fsWriteFileMock).not.toHaveBeenCalled();
  });
});
