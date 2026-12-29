// @vitest-environment node
import { describe, test, expect, vi, beforeEach } from 'vitest';

const invokeMock = vi.fn().mockResolvedValue(undefined);
const writeTextFileMock = vi.fn().mockResolvedValue(undefined);
const mkdirMock = vi.fn().mockResolvedValue(undefined);

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'android' }));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn().mockResolvedValue(true),
  mkdir: (...args: unknown[]) => mkdirMock(...args),
  writeTextFile: (...args: unknown[]) => writeTextFileMock(...args),
  BaseDirectory: { AppConfig: 13, AppData: 14, AppCache: 16, Temp: 12 },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock('@tauri-apps/api/path', () => ({
  join: (...parts: string[]) => Promise.resolve(parts.join('/')),
  basename: (p: string) => Promise.resolve(p.split('/').pop() ?? p),
  appDataDir: () => Promise.resolve('/data/user/0/com.bilingify.readest'),
  appConfigDir: () => Promise.resolve('/data/user/0/com.bilingify.readest'),
  appCacheDir: () => Promise.resolve('/data/user/0/com.bilingify.readest/cache'),
  appLogDir: () => Promise.resolve('/tmp/app-log'),
  tempDir: () => Promise.resolve('/tmp'),
}));

import { nativeFileSystem } from '@/services/nativeAppService';

// The fs plugin truncates a file and leaves the new bytes in the page cache, so
// a phone that loses power just after a save can come back with library.json
// and its backup both empty (#8714). An atomic write goes to the Rust command
// that syncs a temp file and renames it over the target.
describe('nativeFileSystem.writeFile with atomic', () => {
  beforeEach(() => vi.clearAllMocks());

  test('replaces the file through write_file_atomic', async () => {
    await nativeFileSystem.writeFile('library.json', 'Books', '[]', { atomic: true });

    expect(invokeMock).toHaveBeenCalledWith('write_file_atomic', {
      path: '/data/user/0/com.bilingify.readest/Readest/Books/library.json',
      contents: '[]',
    });
    expect(writeTextFileMock).not.toHaveBeenCalled();
  });

  test('resolves the settings directory too', async () => {
    await nativeFileSystem.writeFile('settings.json', 'Settings', '{}', { atomic: true });

    expect(invokeMock).toHaveBeenCalledWith('write_file_atomic', {
      path: '/data/user/0/com.bilingify.readest/settings.json',
      contents: '{}',
    });
  });

  // Another window can have removed the folder, which this one takes for there.
  test('makes the folder again when asked to, before a later write gets its turn', async () => {
    const options = { atomic: true, remakeDir: true };
    await nativeFileSystem.writeFile('hash/config.json', 'Books', 'first', options);
    invokeMock.mockClear();
    mkdirMock.mockClear();
    invokeMock.mockRejectedValueOnce('No such file or directory');
    await Promise.all([
      nativeFileSystem.writeFile('hash/config.json', 'Books', 'older', options),
      nativeFileSystem.writeFile('hash/config.json', 'Books', 'newer', options),
    ]);

    expect(invokeMock.mock.calls.map(([, args]) => args.contents)).toEqual([
      'older',
      'older',
      'newer',
    ]);
    // Only the folder itself: those above are missing when a drive is unplugged.
    expect(mkdirMock.mock.calls).toEqual([
      ['Readest/Books/hash', { baseDir: 14, recursive: false }],
    ]);
  });

  test('fails with the error of the write when that is not for the folder', async () => {
    mkdirMock.mockRejectedValueOnce('File exists');
    invokeMock.mockRejectedValueOnce('disk full').mockRejectedValueOnce('disk full');

    await expect(
      nativeFileSystem.writeFile('hash/config.json', 'Books', '{}', {
        atomic: true,
        remakeDir: true,
      }),
    ).rejects.toBe('disk full');
  });

  test('leaves a missing folder alone unless asked', async () => {
    invokeMock.mockRejectedValueOnce('No such file or directory');

    await expect(
      nativeFileSystem.writeFile('hash/speakers.json', 'Books', '{}', { atomic: true }),
    ).rejects.toBe('No such file or directory');
    expect(mkdirMock).not.toHaveBeenCalled();
  });

  test('keeps the plain write without it', async () => {
    await nativeFileSystem.writeFile('hash/nav.json', 'Books', '{}');

    expect(writeTextFileMock).toHaveBeenCalledWith('Readest/Books/hash/nav.json', '{}', {
      baseDir: 14,
    });
    expect(invokeMock).not.toHaveBeenCalledWith('write_file_atomic', expect.anything());
  });
});
