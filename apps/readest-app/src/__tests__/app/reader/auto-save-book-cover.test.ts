// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

const h = vi.hoisted(() => {
  const fallbackBytes = new ArrayBuffer(8);
  // The hash of the cover.png on this device.
  const cover = { stored: 'original' };
  const appService = {
    resolveFilePath: vi.fn(async (path: string, base: string) => `/${base}/${path}`),
    exists: vi.fn(async (_path: string, _base: string) => false),
    computeCoverHash: vi.fn(async (_book: unknown) =>
      (await appService.exists('abc123/cover.png', 'Books')) ? cover.stored : null,
    ),
    copyFile: vi.fn(async (..._args: unknown[]) => {}),
    writeFile: vi.fn(async (..._args: unknown[]) => {}),
  };
  const settings = {
    savedBookCoverForLockScreen: 'default',
    savedBookCoverForLockScreenPath: '',
  };
  const book = {
    hash: 'abc123',
    format: 'TXT',
    title: 'A Book Without Cover',
    author: 'Jane Doe',
    coverHash: 'original' as string | undefined,
    coverUpdatedAt: undefined as number | undefined,
    coverDownloadedAt: undefined as number | null | undefined,
  };
  return {
    fallbackBytes,
    appService,
    settings,
    book,
    cover,
    isTauri: false,
    renderFallbackCover: vi.fn(async (_book: unknown) => fallbackBytes),
    invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
    svg2png: vi.fn(async (_svg: Blob) => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])])),
  };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: h.appService }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => h.isTauri }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('@/utils/svg', () => ({ svg2png: h.svg2png }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({ settings: h.settings, setSettings: vi.fn(), saveSettings: vi.fn() }),
  },
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: { getState: () => ({ getBookData: () => ({ book: h.book }) }) },
}));
vi.mock('@/utils/cover', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  renderFallbackCover: h.renderFallbackCover,
}));

import { useBookCoverAutoSave } from '@/app/reader/hooks/useAutoSaveBookCover';

const runAutoSave = async () => {
  renderHook(() => useBookCoverAutoSave('abc123-key'));
  await vi.advanceTimersByTimeAsync(5000);
};

describe('useBookCoverAutoSave', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    h.settings.savedBookCoverForLockScreen = 'default';
    h.settings.savedBookCoverForLockScreenPath = '';
    h.isTauri = false;
    h.book.format = 'TXT';
    h.book.coverHash = 'original';
    h.book.coverUpdatedAt = undefined;
    h.book.coverDownloadedAt = undefined;
    h.cover.stored = 'original';
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('a book without a cover saves a title and author image', async () => {
    h.appService.exists.mockResolvedValue(false);

    await runAutoSave();

    expect(h.renderFallbackCover).toHaveBeenCalledWith(h.book);
    expect(h.appService.writeFile).toHaveBeenCalledWith(
      'last-book-cover.png',
      'Images',
      h.fallbackBytes,
    );
    expect(h.appService.copyFile).not.toHaveBeenCalled();
    expect(h.settings.savedBookCoverForLockScreen).toBe('abc123');
  });

  test('the fallback image goes to the folder the user picked', async () => {
    h.appService.exists.mockResolvedValue(false);
    h.settings.savedBookCoverForLockScreenPath = '/storage/emulated/0/Screensaver';

    await runAutoSave();

    expect(h.appService.writeFile).toHaveBeenCalledWith(
      '/storage/emulated/0/Screensaver/last-book-cover.png',
      'None',
      h.fallbackBytes,
    );
  });

  test('a book with a cover still copies its cover', async () => {
    h.appService.exists.mockResolvedValue(true);

    await runAutoSave();

    expect(h.renderFallbackCover).not.toHaveBeenCalled();
    expect(h.appService.copyFile).toHaveBeenCalledWith(
      '/Books/abc123/cover.png',
      'None',
      'last-book-cover.png',
      'Images',
    );
  });

  test('an SVG cover is saved as a PNG the screensaver can read', async () => {
    h.isTauri = true;
    h.book.format = 'EPUB';
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    h.invoke.mockResolvedValue({ bytes: Array.from(svg), mime: 'image/svg+xml' });

    await runAutoSave();

    expect(h.invoke).toHaveBeenCalledWith('extract_epub_cover_full', expect.anything());
    const [filename, base, data] = h.appService.writeFile.mock.calls[0]!;
    expect([filename, base]).toEqual(['last-book-cover.png', 'Images']);
    expect(Array.from(new Uint8Array(data as ArrayBuffer))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(await (h.svg2png.mock.calls[0]![0] as Blob).text()).toBe(new TextDecoder().decode(svg));
  });

  // #9772: the file of the book still holds its original cover.
  test('a cover the user picked is saved instead of the one in the file', async () => {
    h.isTauri = true;
    h.book.format = 'EPUB';
    h.book.coverUpdatedAt = 1000;
    h.appService.exists.mockResolvedValue(true);
    h.invoke.mockResolvedValue({ bytes: [1, 2, 3], mime: 'image/png' });

    await runAutoSave();

    expect(h.appService.copyFile).toHaveBeenCalledWith(
      '/Books/abc123/cover.png',
      'None',
      'last-book-cover.png',
      'Images',
    );
    expect(h.appService.writeFile).not.toHaveBeenCalled();
  });

  test('a new cover of the last book is saved the next time it opens, once', async () => {
    h.settings.savedBookCoverForLockScreen = 'abc123';
    h.book.coverUpdatedAt = 1000;
    h.appService.exists.mockResolvedValue(true);

    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(1);
    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(1);
  });

  // Sync names the new cover also when its download failed, and tries again later.
  test('a cover that arrives after its download failed is saved too', async () => {
    h.book.coverHash = 'picked';
    h.book.coverUpdatedAt = 1000;
    h.book.coverDownloadedAt = null;
    h.appService.exists.mockResolvedValue(true);

    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(1);
    h.cover.stored = 'picked';
    h.book.coverDownloadedAt = 2000;
    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(2);
  });

  // An edit is only stamped once its cover is uploaded: offline, neither
  // `coverHash` nor `coverUpdatedAt` changes.
  test('a picked cover that failed to upload is saved, once', async () => {
    h.isTauri = true;
    h.book.format = 'EPUB';
    h.settings.savedBookCoverForLockScreen = 'abc123';
    h.cover.stored = 'picked';
    h.appService.exists.mockResolvedValue(true);
    h.invoke.mockResolvedValue({ bytes: [1, 2, 3], mime: 'image/png' });

    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(1);
    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(1);
    expect(h.appService.writeFile).not.toHaveBeenCalled();
  });

  test('a second picked cover that failed to upload is saved too', async () => {
    h.book.coverHash = 'picked';
    h.book.coverUpdatedAt = 1000;
    h.cover.stored = 'picked';
    h.appService.exists.mockResolvedValue(true);

    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(1);
    h.cover.stored = 'picked again';
    await runAutoSave();
    expect(h.appService.copyFile).toHaveBeenCalledTimes(2);
  });

  test.each([
    'original',
    undefined,
  ])('an original cover is still saved at full size from the file (coverHash %s)', async (coverHash) => {
    h.isTauri = true;
    h.book.format = 'EPUB';
    h.book.coverHash = coverHash;
    h.appService.exists.mockResolvedValue(true);
    h.invoke.mockResolvedValue({ bytes: [1, 2, 3], mime: 'image/png' });

    await runAutoSave();

    expect(h.appService.writeFile).toHaveBeenCalledTimes(1);
    expect(h.appService.copyFile).not.toHaveBeenCalled();
    expect(h.settings.savedBookCoverForLockScreen).toBe('abc123');
  });
});
