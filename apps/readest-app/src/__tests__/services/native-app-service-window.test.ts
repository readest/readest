import { afterEach, describe, test, expect, vi } from 'vitest';
import { getCoverThumbnailHash } from '@/services/coverThumbnailService';
import type { Book } from '@/types/book';

const osTypeMock = vi.fn().mockReturnValue('macos');
const selectDirectoryMock = vi.fn<() => Promise<{ path?: string; cancelled: boolean }>>();
const openDialogMock = vi.fn().mockResolvedValue(null);
const invokeMock = vi.fn<(command: string, args?: unknown) => Promise<unknown>>();
invokeMock.mockResolvedValue(undefined);
type CoverEventCallback = (event: {
  payload: { bookHash: string; coverHash: string | null; thumbnailPath: string };
}) => void;
const listenMock = vi.fn<(event: string, callback: CoverEventCallback) => Promise<() => void>>();
listenMock.mockResolvedValue(() => undefined);
const setBookCoverThumbnailMock = vi.fn();
const loadLibraryBooksMock = vi.fn(
  async (
    _fs: unknown,
    generateCoverImageUrl: (book: Record<string, unknown>) => Promise<string>,
  ): Promise<Record<string, unknown>[]> => {
    const book = {
      hash: '0123456789abcdef0123456789abcdef',
      format: 'EPUB',
      title: 'Legacy cover',
      author: 'Author',
      createdAt: 1,
      updatedAt: 2,
      coverHash: null,
      coverImageUrl: 'asset://full-size-cover.png',
    };
    book.coverImageUrl = await generateCoverImageUrl(book);
    return [book];
  },
);

vi.mock('@tauri-apps/plugin-os', () => ({
  type: () => osTypeMock(),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn().mockResolvedValue(false),
  mkdir: vi.fn().mockResolvedValue(undefined),
  readTextFile: vi.fn().mockResolvedValue(''),
  readFile: vi.fn().mockResolvedValue(new Uint8Array()),
  writeTextFile: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readDir: vi.fn().mockResolvedValue([]),
  remove: vi.fn().mockResolvedValue(undefined),
  copyFile: vi.fn().mockResolvedValue(undefined),
  stat: vi.fn().mockResolvedValue({ size: 0 }),
  BaseDirectory: {},
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (command: string, args?: unknown) => invokeMock(command, args),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (event: string, callback: CoverEventCallback) => listenMock(event, callback),
}));

vi.mock('@/services/libraryService', () => ({
  loadLibraryBooks: (
    fs: unknown,
    generateCoverImageUrl: (book: Record<string, unknown>) => Promise<string>,
  ) => loadLibraryBooksMock(fs, generateCoverImageUrl),
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: {
    getState: () => ({
      setBookCoverThumbnail: setBookCoverThumbnailMock,
    }),
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...args: unknown[]) => openDialogMock(...args),
  save: vi.fn().mockResolvedValue(null),
  ask: vi.fn().mockResolvedValue(true),
}));

vi.mock('@tauri-apps/api/path', () => ({
  join: (...parts: string[]) => Promise.resolve(parts.join('/')),
  basename: (p: string) => Promise.resolve(p.split('/').pop() ?? p),
  appDataDir: () => Promise.resolve('/tmp/app-data'),
  appConfigDir: () => Promise.resolve('/tmp/app-config'),
  appCacheDir: () => Promise.resolve('/tmp/app-cache'),
  appLogDir: () => Promise.resolve('/tmp/app-log'),
  tempDir: () => Promise.resolve('/tmp'),
}));

vi.mock('@/utils/bridge', () => ({
  selectDirectory: () => selectDirectoryMock(),
  copyURIToPath: vi.fn().mockResolvedValue({ path: '' }),
  getStorefrontRegionCode: vi.fn().mockResolvedValue({ regionCode: null }),
  hasAmbientLightSensor: vi.fn().mockResolvedValue({ available: false }),
}));

vi.mock('@/utils/file', () => ({
  NativeFile: class {},
  RemoteFile: class {},
}));

vi.mock('@/utils/files', () => ({
  copyFiles: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/settingsService', () => ({
  getDefaultViewSettings: vi.fn().mockReturnValue({}),
  loadSettings: vi.fn().mockResolvedValue({ migrationVersion: 99999999 }),
  saveSettings: vi.fn().mockResolvedValue(undefined),
}));

// The first import loads the whole module graph, which can take longer than a
// test may (#9877).
await import('@/services/nativeAppService');

async function loadServiceWithOS(os: 'macos' | 'windows' | 'linux' | 'ios' | 'android') {
  osTypeMock.mockReturnValue(os);
  vi.resetModules();
  const mod = await import('@/services/nativeAppService');
  return new mod.NativeAppService();
}

describe('NativeAppService canvas filter capability', () => {
  test('the Chromium platforms support canvas filters', async () => {
    for (const os of ['linux', 'windows', 'android'] as const) {
      expect((await loadServiceWithOS(os)).supportsCanvasContext2DFilter).toBe(true);
    }
  });

  test('the Apple platforms do not, because WKWebView ignores the filter', async () => {
    for (const os of ['macos', 'ios'] as const) {
      expect((await loadServiceWithOS(os)).supportsCanvasContext2DFilter).toBe(false);
    }
  });
});

describe('NativeAppService view transition capabilities', () => {
  test('follow the engine probe on every platform, Linux included', async () => {
    const startViewTransition = vi.fn();
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startViewTransition,
    });
    try {
      for (const os of ['linux', 'windows', 'macos'] as const) {
        expect((await loadServiceWithOS(os)).supportsViewTransitionsAPI).toBe(true);
      }
    } finally {
      // @ts-expect-error - removing the property the probe looks for
      delete document.startViewTransition;
    }
  });
});

describe('NativeAppService on a single-window runtime', () => {
  // Readest Lite draws one window and cannot open another: books open in it and closing
  // the last one returns to the library, as on mobile, while its window bar stays.
  test('opens no windows when the runtime says it has only one', async () => {
    expect((await loadServiceWithOS('linux')).hasWindow).toBe(true);
    window.__READEST_SINGLE_WINDOW = true;
    try {
      const service = await loadServiceWithOS('linux');
      expect(service.hasWindow).toBe(false);
      expect(service.hasWindowBar).toBe(true);
    } finally {
      delete window.__READEST_SINGLE_WINDOW;
    }
  });
});

describe('NativeAppService on a runtime without a browser', () => {
  // Readest Lite on a Kindle has no browser to open a link or a provider's sign-in page in.
  test('says no browser when the runtime has none', async () => {
    expect((await loadServiceWithOS('linux')).isBrowserSupported).toBe(true);
    window.__READEST_NO_BROWSER = true;
    try {
      expect((await loadServiceWithOS('linux')).isBrowserSupported).toBe(false);
    } finally {
      delete window.__READEST_NO_BROWSER;
    }
  });
});

describe('NativeAppService cover optimization', () => {
  test('keeps original covers and only queues a visible cover on demand', async () => {
    let finishOptimization = () => {};
    invokeMock.mockClear();
    listenMock.mockClear();
    setBookCoverThumbnailMock.mockClear();
    invokeMock.mockImplementation((command: string) => {
      if (command !== 'optimize_cover_thumbnails') return Promise.resolve(undefined);
      return new Promise<void>((resolve) => {
        finishOptimization = resolve;
      });
    });

    try {
      const service = await loadServiceWithOS('ios');
      service.localBooksDir = '/tmp/books';

      const books = await service.loadLibraryBooks();

      expect(books[0]?.coverImageUrl).toBe(
        'asset:///tmp/books/0123456789abcdef0123456789abcdef/cover.png',
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(invokeMock).not.toHaveBeenCalledWith('optimize_cover_thumbnails', expect.anything());

      service.requestCoverThumbnail(books[0]!);
      service.requestCoverThumbnail(books[0]!);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(invokeMock).toHaveBeenCalledWith('optimize_cover_thumbnails', {
        booksDir: '/tmp/books',
        cacheDir: '/tmp/app-cache',
        covers: [
          {
            bookHash: '0123456789abcdef0123456789abcdef',
            coverHash: null,
          },
        ],
      });

      const coverReady = listenMock.mock.calls[0]?.[1];
      expect(coverReady).toBeDefined();
      coverReady?.({
        payload: {
          bookHash: '0123456789abcdef0123456789abcdef',
          coverHash: null,
          thumbnailPath: '',
        },
      });
      expect(setBookCoverThumbnailMock).not.toHaveBeenCalled();

      coverReady?.({
        payload: {
          bookHash: '0123456789abcdef0123456789abcdef',
          coverHash: null,
          thumbnailPath: '/tmp/app-cache/cover-thumbnails/cover.jpg',
        },
      });
      expect(setBookCoverThumbnailMock).toHaveBeenCalledWith(
        '0123456789abcdef0123456789abcdef',
        null,
        'asset:///tmp/app-cache/cover-thumbnails/cover.jpg',
      );
    } finally {
      finishOptimization();
      invokeMock.mockResolvedValue(undefined);
    }
  }, 15_000);

  test("names each cover's cached thumbnail without listing the cache (#8223)", async () => {
    const hash = '0123456789abcdef0123456789abcdef';
    const thumbnailDir = '/tmp/app-cache/cover-thumbnails/v3';
    invokeMock.mockClear();
    const service = await loadServiceWithOS('windows');
    service.localBooksDir = '/tmp/books';

    const [book] = await service.loadLibraryBooks();

    expect(service.getCoverThumbnailUrl(book!)).toBe(`asset://${thumbnailDir}/${hash}-legacy.jpg`);
    expect(service.getCoverThumbnailUrl({ ...book!, coverHash: 'b'.repeat(32) })).toBe(
      `asset://${thumbnailDir}/${hash}-${'b'.repeat(32)}.jpg`,
    );
    expect(service.getCoverThumbnailUrl({ ...book!, coverImageUrl: null })).toBeNull();
    // Startup cost doesn't grow with the library: nothing lists the cache.
    expect(invokeMock).not.toHaveBeenCalledWith('read_dir', expect.anything());
  });

  test.each([
    ['a book without a cover hash', { coverHash: null }],
    ['a custom cover over an older one', { coverHash: 'b'.repeat(32) }],
    ['a feed', { coverHash: 'b'.repeat(32), url: 'feed://example.com/rss' }],
  ])('a removed cover leaves no thumbnail behind: %s (#10260)', async (_name, fields) => {
    const { remove } = await import('@tauri-apps/plugin-fs');
    const service = await loadServiceWithOS('windows');
    const [legacy] = await service.loadLibraryBooks();
    const book = { ...legacy!, ...fields };
    const shown = service.getCoverThumbnailUrl(book)!.split('/').pop()!;
    // A cover removed before this fix has no file left, only its thumbnail.
    for (const missing of [false, true]) {
      vi.mocked(remove).mockReset().mockResolvedValue(undefined);
      if (missing) vi.mocked(remove).mockRejectedValueOnce(new Error('No such file'));
      setBookCoverThumbnailMock.mockClear();
      await service.updateCoverImage(book, '_blank').catch(() => {});
      const removed = vi.mocked(remove).mock.calls.map(([path]) => String(path).split('/').pop());
      expect(new Set(removed)).toEqual(new Set(['cover.png', shown, `${book.hash}-legacy.jpg`]));
      expect(setBookCoverThumbnailMock).toHaveBeenCalledWith(
        book.hash,
        getCoverThumbnailHash(book),
        null,
      );
    }
    expect(service.getCoverThumbnailUrl({ ...book, coverImageUrl: '_blank' })).toBeNull();
  });

  test('microbatches distinct covers and retries after an interrupted IPC submission', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockClear();
    listenMock.mockClear();
    listenMock.mockResolvedValue(() => undefined);
    invokeMock.mockImplementation((command: string) => {
      if (command !== 'optimize_cover_thumbnails') return Promise.resolve(undefined);
      return Promise.reject(new Error('interrupted'));
    });

    try {
      const service = await loadServiceWithOS('ios');
      service.localBooksDir = '/tmp/books';
      const first = {
        hash: '0123456789abcdef0123456789abcdef',
        format: 'EPUB',
        title: 'First',
        author: 'Author',
        createdAt: 1,
        updatedAt: 2,
        coverHash: null,
      } as Book;
      const second = {
        ...first,
        hash: 'fedcba9876543210fedcba9876543210',
        title: 'Second',
        coverHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      };

      service.requestCoverThumbnail(first);
      service.requestCoverThumbnail(second);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const optimizeCalls = invokeMock.mock.calls.filter(
        ([command]) => command === 'optimize_cover_thumbnails',
      );
      expect(optimizeCalls).toHaveLength(1);
      expect(optimizeCalls[0]?.[1]).toEqual({
        booksDir: '/tmp/books',
        cacheDir: '/tmp/app-cache',
        covers: [
          { bookHash: first.hash, coverHash: null },
          { bookHash: second.hash, coverHash: second.coverHash },
        ],
      });

      invokeMock.mockResolvedValue(undefined);
      service.requestCoverThumbnail(first);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(
        invokeMock.mock.calls.filter(([command]) => command === 'optimize_cover_thumbnails'),
      ).toHaveLength(2);
    } finally {
      warn.mockRestore();
      invokeMock.mockResolvedValue(undefined);
    }
  });

  test('retries listener setup after registration is interrupted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockClear();
    listenMock.mockClear();
    listenMock
      .mockRejectedValueOnce(new Error('listener interrupted'))
      .mockResolvedValue(() => undefined);

    try {
      const service = await loadServiceWithOS('ios');
      service.localBooksDir = '/tmp/books';
      const book = {
        hash: '0123456789abcdef0123456789abcdef',
        format: 'EPUB',
        title: 'Retry',
        author: 'Author',
        createdAt: 1,
        updatedAt: 2,
        coverHash: null,
      } as Book;

      service.requestCoverThumbnail(book);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(invokeMock).not.toHaveBeenCalledWith('optimize_cover_thumbnails', expect.anything());

      service.requestCoverThumbnail(book);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(listenMock).toHaveBeenCalledTimes(2);
      expect(invokeMock).toHaveBeenCalledWith('optimize_cover_thumbnails', expect.anything());
    } finally {
      warn.mockRestore();
      listenMock.mockResolvedValue(() => undefined);
    }
  });
});

// Regression (#3682): the Linux window used to be created fully transparent to
// draw rounded corners (#1982). On WebKitGTK a transparent window whose web
// process is busy (e.g. during a library backup) fails to repaint damaged
// regions on interaction, so the whole window composites as transparent — the
// app "turns invisible". The window is now opaque, which means it can no longer
// present a rounded, transparent frame, so `hasRoundedWindow` must be false on
// every desktop platform.
describe('NativeAppService rounded-window capability', () => {
  test('Linux does not use a rounded (transparent) window', async () => {
    const service = await loadServiceWithOS('linux');
    expect(service.isLinuxApp).toBe(true);
    expect(service.hasRoundedWindow).toBe(false);
  });

  test('macOS does not use a rounded (transparent) window', async () => {
    const service = await loadServiceWithOS('macos');
    expect(service.hasRoundedWindow).toBe(false);
  });

  test('Windows does not use a rounded (transparent) window', async () => {
    const service = await loadServiceWithOS('windows');
    expect(service.hasRoundedWindow).toBe(false);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('NativeAppService folder import', () => {
  test.each([
    ['ios', 'appstore', true],
    ['ios', 'readest', true],
    ['macos', 'appstore', false],
    ['macos', 'readest', true],
    ['android', 'playstore', true],
    ['android', 'readest', true],
    ['windows', 'readest', true],
    ['linux', 'readest', true],
  ] as const)('%s / %s: directory import is %s', async (os, channel, enabled) => {
    vi.stubEnv('NEXT_PUBLIC_DIST_CHANNEL', channel);
    const service = await loadServiceWithOS(os);
    expect(service.canReadExternalDir).toBe(enabled);
    if (channel === 'appstore') {
      expect(service.canCustomizeRootDir).toBe(false);
    }
  });

  test('iOS App Store folder selection uses the native picker and grants the selected path', async () => {
    vi.stubEnv('NEXT_PUBLIC_DIST_CHANNEL', 'appstore');
    const service = await loadServiceWithOS('ios');
    const path = '/private/var/mobile/Library/Mobile Documents/example/Books';
    selectDirectoryMock.mockResolvedValueOnce({ path, cancelled: false });
    invokeMock.mockClear();
    openDialogMock.mockClear();

    expect(await service.selectDirectory()).toBe(path);
    expect(selectDirectoryMock).toHaveBeenCalled();
    expect(openDialogMock).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith('allow_paths_in_scopes', {
      paths: [path],
      isDirectory: true,
    });
  });

  test('cancelling the iOS folder picker grants no path', async () => {
    const service = await loadServiceWithOS('ios');
    selectDirectoryMock.mockResolvedValueOnce({ cancelled: true });
    invokeMock.mockClear();

    expect(await service.selectDirectory()).toBe('');
    expect(invokeMock).not.toHaveBeenCalledWith('allow_paths_in_scopes', expect.anything());
  });
});

describe('NativeAppService on a device it puts to sleep itself', () => {
  // Readest Lite on a Kobo.
  test('can show a cover when the runtime says so', async () => {
    expect((await loadServiceWithOS('linux')).hasSleepCover).toBe(false);
    window.__READEST_SLEEP_COVER = true;
    try {
      expect((await loadServiceWithOS('linux')).hasSleepCover).toBe(true);
    } finally {
      delete window.__READEST_SLEEP_COVER;
    }
  });
});

describe('NativeAppService on a device without a keyboard', () => {
  // Readest Lite's Kindle build: Readest shows its own on-screen keyboard there.
  test('says no keyboard when the runtime has none', async () => {
    expect((await loadServiceWithOS('linux')).hasKeyboard).toBe(true);
    window.__READEST_NO_KEYBOARD = true;
    try {
      expect((await loadServiceWithOS('linux')).hasKeyboard).toBe(false);
    } finally {
      delete window.__READEST_NO_KEYBOARD;
    }
  });
});
