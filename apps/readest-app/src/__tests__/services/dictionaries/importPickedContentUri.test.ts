// @vitest-environment node
/**
 * Android hands picked files over as `content://` URIs. Opening one copies it
 * into the app cache first (unless it sits in Internal storage), and the import
 * then copied the cached file again. A 3 GB MDD needed twice its size in free
 * space, or the import fell back to a ~1 MB/s copy and failed.
 */
import { open, readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { describe, it, expect, vi } from 'vitest';
import { importDictionaries } from '@/services/dictionaries/dictionaryService';
import type { FileSystem } from '@/types/system';
import { NativeFile } from '@/utils/file';

const nativeOpen = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-fs', () => ({ open: nativeOpen }));

const uriOf = (name: string) =>
  `content://com.android.providers.downloads.documents/document/raw%3A${name}`;
const picked = (name: string) => ({ path: uriOf(name), name });

const mdxPath = new URL('../../fixtures/data/dicts/mdict-en-en.mdx', import.meta.url);

async function openMdx() {
  const bytes = await readFile(mdxPath);
  return Object.assign(new File([bytes], 'big.mdx'), { close: vi.fn() });
}

const createFs = (overrides: Partial<FileSystem> = {}) =>
  ({
    openFile: vi.fn(async (path: string) => new File([`bytes of ${path}`], path)),
    copyFile: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    createDir: vi.fn().mockResolvedValue(undefined),
    removeDir: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as unknown as FileSystem;

it('closes only the file the importer opened when writing it fails', async () => {
  const mdx = await openMdx();
  const fs = createFs({
    openFile: vi.fn().mockResolvedValue(mdx),
    writeFile: vi.fn().mockRejectedValue(new Error('write failed')),
  });
  await expect(importDictionaries(fs, [{ file: mdx }])).rejects.toThrow('write failed');
  expect(mdx.close).not.toHaveBeenCalled();
  await expect(importDictionaries(fs, [{ path: mdx.name }])).rejects.toThrow('write failed');
  expect(mdx.close).toHaveBeenCalledOnce();
});

describe('importDictionaries — files picked on Android', () => {
  it('keeps the stat error if closing the copied file also fails', async ({ onTestFinished }) => {
    const handle = await open(mdxPath);
    onTestFinished(() => handle.close());
    const error = new Error('stat failed');
    const closeError = new Error('close failed');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    nativeOpen.mockResolvedValueOnce({
      stat: vi.fn().mockRejectedValue(error),
      close: async () => {
        await handle.close();
        throw closeError;
      },
    });
    const fs = createFs({ openFile: (path) => new NativeFile(path).open() });

    await expect(importDictionaries(fs, [picked('big.mdx')])).rejects.toBe(error);
    expect(warn).toHaveBeenCalledWith(closeError);
    expect(warn).toHaveBeenCalledBefore(vi.mocked(fs.removeDir));
  });

  it('copies each picked file once, straight into the bundle', async () => {
    const mdx = await openMdx();
    const fs = createFs({ openFile: vi.fn().mockResolvedValue(mdx) });

    const { imported } = await importDictionaries(fs, [picked('big.mdx'), picked('big.mdd')]);

    const dir = imported[0]!.bundleDir;
    expect(vi.mocked(fs.copyFile).mock.calls).toEqual([
      [uriOf('big.mdx'), 'None', `${dir}/big.mdx`, 'Dictionaries'],
      [uriOf('big.mdd'), 'None', `${dir}/big.mdd`, 'Dictionaries'],
    ]);
    expect(fs.openFile).toHaveBeenCalledExactlyOnceWith(`${dir}/big.mdx`, 'Dictionaries');
    expect(mdx.close).toHaveBeenCalledOnce();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('stores a file inside the bundle whatever name its provider gives', async () => {
    const fs = createFs();

    const { imported } = await importDictionaries(fs, [
      { path: uriOf('1'), name: '../victim/lexicon.mdx' },
    ]);

    expect(vi.mocked(fs.copyFile).mock.calls.map(([, , dst]) => dst)).toEqual([
      `${imported[0]!.bundleDir}/lexicon.mdx`,
    ]);
  });

  it('waits for the dictionary to close before removing a partial bundle', async () => {
    const mdx = await openMdx();
    const closed = vi.fn();
    mdx.close.mockImplementation(() => setImmediate().then(closed));
    const fs = createFs({
      openFile: vi.fn().mockResolvedValue(mdx),
      copyFile: vi.fn(async (src: string) => {
        if (src.endsWith('.mdd')) throw new Error('No space left on device');
      }),
    });

    await expect(importDictionaries(fs, [picked('big.mdx'), picked('big.mdd')])).rejects.toThrow(
      'No space left on device',
    );

    expect(closed).toHaveBeenCalledBefore(vi.mocked(fs.removeDir));
    const [dir] = vi.mocked(fs.createDir).mock.calls[0]!;
    expect(fs.removeDir).toHaveBeenCalledWith(dir, 'Dictionaries', true);
  });
});
