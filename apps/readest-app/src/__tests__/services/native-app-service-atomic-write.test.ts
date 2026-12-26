// @vitest-environment node
import { describe, test, expect, vi, beforeEach } from 'vitest';

const invokeMock = vi.fn().mockResolvedValue(undefined);
const writeTextFileMock = vi.fn().mockResolvedValue(undefined);

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'android' }));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn().mockResolvedValue(true),
  mkdir: vi.fn().mockResolvedValue(undefined),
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

  test('keeps the plain write without it', async () => {
    await nativeFileSystem.writeFile('hash/nav.json', 'Books', '{}');

    expect(writeTextFileMock).toHaveBeenCalledWith('Readest/Books/hash/nav.json', '{}', {
      baseDir: 14,
    });
    expect(invokeMock).not.toHaveBeenCalledWith('write_file_atomic', expect.anything());
  });
});
