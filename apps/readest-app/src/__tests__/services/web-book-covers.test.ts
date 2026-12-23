// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const openFile = vi.fn(async () => new File(['cover'], 'cover.png'));
vi.mock('@/services/environment', () => ({
  getInitializedAppService: () => ({
    appPlatform: 'web',
    // No scaled cover is saved yet.
    openFile: (_: string, base: string) =>
      base === 'Cache' ? Promise.reject(new Error('File not found')) : openFile(),
  }),
}));

import { readWebCover } from '@/services/webBookCovers';

beforeEach(() => {
  openFile.mockClear();
});

afterEach(() => vi.unstubAllGlobals());

describe('readWebCover', () => {
  test('a replaced Book with the same cover reuses the file read', async () => {
    await readWebCover({ hash: 'a1', coverHash: 'c1' });
    // A progress or status save replaces the library's Book object.
    await readWebCover({ hash: 'a1', coverHash: 'c1' });

    expect(openFile).toHaveBeenCalledTimes(1);
  });

  test('a new cover hash reads the file again', async () => {
    await readWebCover({ hash: 'b1', coverHash: 'c1' });
    await readWebCover({ hash: 'b1', coverHash: 'c2' });

    expect(openFile).toHaveBeenCalledTimes(2);
  });

  test('a missing cover is looked for again on the next read', async () => {
    openFile.mockRejectedValueOnce(new Error('NotFound'));
    expect(await readWebCover({ hash: 'd1', coverHash: 'c1' })).toBeNull();
    expect(await readWebCover({ hash: 'd1', coverHash: 'c1' })).toBeInstanceOf(File);

    expect(openFile).toHaveBeenCalledTimes(2);
  });

  test('an edited cover is scaled again before its hash is saved', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }));
    await readWebCover({ hash: 'f1', coverHash: 'c1', coverImageUrl: 'blob:old' }, true);
    await readWebCover({ hash: 'f1', coverHash: 'c1', coverImageUrl: 'blob:new' }, true);

    expect(openFile).toHaveBeenCalledTimes(2);
  });

  test('Firefox and a cover that cannot be decoded keep the original', async () => {
    const original = new File(['cover'], 'cover.png');
    openFile.mockResolvedValue(original);
    const decode = vi.fn(async () => Promise.reject(new Error('not an image')));
    vi.stubGlobal('createImageBitmap', decode);
    expect(await readWebCover({ hash: 'g1' }, true)).toBe(original);
    expect(decode).toHaveBeenCalledTimes(1);

    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/150.0' });
    expect(await readWebCover({ hash: 'g2' }, true)).toBe(original);
    expect(decode).toHaveBeenCalledTimes(1);
  });
});
