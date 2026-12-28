// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest';

const { invoke, readDir, stat } = vi.hoisted(() => ({
  invoke: vi.fn(),
  readDir: vi.fn(),
  stat: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'ios' }));
vi.mock('@tauri-apps/api/core', () => ({ invoke, convertFileSrc: (path: string) => path }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppCache: 16, AppData: 14 },
  readDir,
  stat,
}));
vi.mock('@tauri-apps/api/path', () => ({
  join: async (...parts: string[]) => parts.join('/'),
  appCacheDir: async () => '/app/Library/Caches/com.bilingify.readest',
  appDataDir: async () => '/app/Library/Application Support/com.bilingify.readest',
}));

import { nativeFileSystem } from '@/services/nativeAppService';

const CACHE = '/app/Library/Caches/com.bilingify.readest';

beforeEach(() => {
  vi.clearAllMocks();
});

// Asking for each file on its own held the main thread on iOS for a
// millisecond or more per file (#9862).
test('lists a folder of the app in one call', async () => {
  invoke.mockResolvedValue([
    { path: `${CACHE}/tts-cache/abc/meta.json`, size: 28 },
    { path: `${CACHE}/tts-cache/abc/packs/0-1.mp3`, size: 4096 },
  ]);

  expect(await nativeFileSystem.readDir('tts-cache', 'Cache')).toEqual([
    { path: 'abc/meta.json', size: 28 },
    { path: 'abc/packs/0-1.mp3', size: 4096 },
  ]);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('read_dir', {
    path: `${CACHE}/tts-cache`,
    recursive: true,
    extensions: ['*'],
  });
  expect(readDir).not.toHaveBeenCalled();
  expect(stat).not.toHaveBeenCalled();
});

test('follows links only when asked, and says where they lead', async () => {
  const target = '/nix/store/abc/Sans.ttf';
  invoke.mockResolvedValue([
    { path: '/Fonts/Sans.ttf', size: 7, target },
    { path: '/Fonts/Own.ttf', size: 8 },
  ]);

  expect(await nativeFileSystem.readDir('/Fonts', 'None', ['ttf'], true)).toEqual([
    { path: 'Sans.ttf', size: 7, target },
    { path: 'Own.ttf', size: 8 },
  ]);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('read_dir', {
    path: '/Fonts',
    recursive: true,
    extensions: ['ttf'],
    followLinks: true,
  });
});

test('lists the root of a base directory', async () => {
  invoke.mockResolvedValue([
    {
      path: '/app/Library/Application Support/com.bilingify.readest/Readest/Books/h1/cover.png',
      size: 7,
    },
  ]);

  expect(await nativeFileSystem.readDir('', 'Books')).toEqual([{ path: 'h1/cover.png', size: 7 }]);
});

test('still lists a folder the native walk may not read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  invoke.mockRejectedValue('forbidden');
  readDir.mockResolvedValue([{ name: 'a.txt', isDirectory: false, isFile: true }]);
  stat.mockResolvedValue({ size: 3 });

  expect(await nativeFileSystem.readDir('notes', 'Cache')).toEqual([{ path: 'a.txt', size: 3 }]);
  expect(readDir).toHaveBeenCalledWith('notes', { baseDir: 16 });
});
