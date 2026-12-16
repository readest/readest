// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

const openFile = vi.fn(async () => new File(['cover'], 'cover.png'));
vi.mock('@/services/environment', () => ({
  getInitializedAppService: () => ({ appPlatform: 'web', openFile }),
}));

import { readWebCover } from '@/services/webBookCovers';

beforeEach(() => {
  openFile.mockClear();
});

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
});
