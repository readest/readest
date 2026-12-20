// @vitest-environment node
/**
 * Android hands picked files over as `content://` URIs. Opening one copies it
 * into the app cache first (unless it sits in Internal storage), and the import
 * then copied the cached file again. A 3 GB MDD needed twice its size in free
 * space, or the import fell back to a ~1 MB/s copy and failed.
 */
import { describe, it, expect, vi } from 'vitest';
import { importDictionaries } from '@/services/dictionaries/dictionaryService';
import type { FileSystem } from '@/types/system';

const uriOf = (name: string) =>
  `content://com.android.providers.downloads.documents/document/raw%3A${name}`;
const picked = (name: string) => ({ path: uriOf(name), name });

const createFs = (overrides: Partial<FileSystem> = {}) =>
  ({
    openFile: vi.fn(async (path: string) => new File([`bytes of ${path}`], path)),
    copyFile: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    createDir: vi.fn().mockResolvedValue(undefined),
    removeDir: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as unknown as FileSystem;

describe('importDictionaries — files picked on Android', () => {
  it('copies each picked file once, straight into the bundle', async () => {
    const fs = createFs();

    const { imported } = await importDictionaries(fs, [picked('big.mdx'), picked('big.mdd')]);

    const dir = imported[0]!.bundleDir;
    expect(vi.mocked(fs.copyFile).mock.calls).toEqual([
      [uriOf('big.mdx'), 'None', `${dir}/big.mdx`, 'Dictionaries'],
      [uriOf('big.mdd'), 'None', `${dir}/big.mdd`, 'Dictionaries'],
    ]);
    const opened = vi.mocked(fs.openFile).mock.calls.map(([path]) => path);
    expect(opened.filter((path) => path.startsWith('content://'))).toEqual([]);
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

  it('removes the partial bundle when a copy fails', async () => {
    const fs = createFs({
      copyFile: vi.fn(async (src: string) => {
        if (src.endsWith('.mdd')) throw new Error('No space left on device');
      }),
    });

    await expect(importDictionaries(fs, [picked('big.mdx'), picked('big.mdd')])).rejects.toThrow(
      'No space left on device',
    );

    const [dir] = vi.mocked(fs.createDir).mock.calls[0]!;
    expect(fs.removeDir).toHaveBeenCalledWith(dir, 'Dictionaries', true);
  });
});
