// @vitest-environment node
import { test, expect, vi } from 'vitest';

const appDataDir = vi.fn(() => Promise.resolve('/data/user/0/com.bilingify.readest'));
const join = vi.fn((...parts: string[]) => Promise.resolve(parts.join('/')));

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'android' }));
vi.mock('@tauri-apps/plugin-fs', () => ({ BaseDirectory: { AppData: 14 } }));
vi.mock('@tauri-apps/api/path', () => ({
  join: (...parts: string[]) => join(...parts),
  appDataDir: () => appDataDir(),
}));

import { nativeFileSystem } from '@/services/nativeAppService';

// Each lookup is a round trip to the native side, and opening the app or a
// book asks for the Books prefix about a dozen times.
test('resolves a base prefix once', async () => {
  const prefixes = await Promise.all([1, 2, 3].map(() => nativeFileSystem.getPrefix('Books')));

  expect(prefixes).toEqual(Array(3).fill('/data/user/0/com.bilingify.readest/Readest/Books'));
  expect(appDataDir).toHaveBeenCalledTimes(1);
  expect(join).toHaveBeenCalledTimes(1);
});

test('resolves again under a new root', async () => {
  const resolvePath = nativeFileSystem.resolvePath;
  await nativeFileSystem.getPrefix('Books');
  nativeFileSystem.resolvePath = () => ({
    baseDir: 0,
    basePrefix: async () => '/storage/emulated/0/Readest',
    fp: '/storage/emulated/0/Readest/Books',
    base: 'Books',
  });

  expect(await nativeFileSystem.getPrefix('Books')).toBe('/storage/emulated/0/Readest/Books');
  nativeFileSystem.resolvePath = resolvePath;
});

test('looks a prefix up again after a failed lookup', async () => {
  appDataDir.mockRejectedValueOnce(new Error('no data directory'));
  await expect(nativeFileSystem.getPrefix('Fonts')).rejects.toThrow('no data directory');

  expect(await nativeFileSystem.getPrefix('Fonts')).toBe(
    '/data/user/0/com.bilingify.readest/Readest/Fonts',
  );
});
