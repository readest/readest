// @vitest-environment happy-dom
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
let mockIsWebAppPlatform = false;
let mockHasCli = false;

vi.mock('@/services/environment', () => ({
  isWebAppPlatform: () => mockIsWebAppPlatform,
  hasCli: () => mockHasCli,
}));

const mockGetCurrent = vi.fn<() => Promise<string[] | null>>();
vi.mock('@tauri-apps/plugin-deep-link', () => ({
  getCurrent: () => mockGetCurrent(),
}));

const mockGetMatches = vi.fn();
vi.mock('@tauri-apps/plugin-cli', () => ({
  getMatches: () => mockGetMatches(),
}));

import { isOpenWithFileTarget, parseOpenWithFiles, shouldOpenTransient } from '@/helpers/openWith';

// Helper type matching the AppService subset used in openWith
interface MockAppService {
  isIOSApp: boolean;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Suppress expected console noise from parseIntentOpenWithFiles.
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  mockIsWebAppPlatform = false;
  mockHasCli = false;
  // Reset window globals
  delete window.OPEN_WITH_FILES;
  // Reset location.search
  Object.defineProperty(window, 'location', {
    value: { ...window.location, search: '' },
    writable: true,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseOpenWithFiles', () => {
  // ── Web platform ───────────────────────────────────────────────
  describe('web platform', () => {
    test('returns empty array on web platform', async () => {
      mockIsWebAppPlatform = true;

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual([]);
    });
  });

  // ── Window URL params ──────────────────────────────────────────
  describe('window URL params', () => {
    test('parses file params from URL search', async () => {
      Object.defineProperty(window, 'location', {
        value: { ...window.location, search: '?file=book1.epub&file=book2.epub' },
        writable: true,
      });
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['book1.epub', 'book2.epub']);
    });

    test('uses window.OPEN_WITH_FILES when no URL params', async () => {
      window.OPEN_WITH_FILES = ['/path/to/book.epub'];
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/path/to/book.epub']);
    });

    test('prefers URL params over OPEN_WITH_FILES', async () => {
      Object.defineProperty(window, 'location', {
        value: { ...window.location, search: '?file=url-book.epub' },
        writable: true,
      });
      window.OPEN_WITH_FILES = ['/path/to/window-book.epub'];
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['url-book.epub']);
    });
  });

  // ── CLI arguments ──────────────────────────────────────────────
  describe('CLI arguments', () => {
    test('parses files from CLI matches', async () => {
      mockHasCli = true;
      mockGetMatches.mockResolvedValue({
        args: {
          file1: { value: '/path/file1.epub', occurrences: 1 },
          file2: { value: '/path/file2.epub', occurrences: 1 },
          file3: { value: '', occurrences: 0 },
          file4: { value: '', occurrences: 0 },
        },
      });
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/path/file1.epub', '/path/file2.epub']);
    });

    test('returns empty array when CLI has no file args', async () => {
      mockHasCli = true;
      mockGetMatches.mockResolvedValue({
        args: {
          file1: { value: '', occurrences: 0 },
          file2: { value: '', occurrences: 0 },
          file3: { value: '', occurrences: 0 },
          file4: { value: '', occurrences: 0 },
        },
      });
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      // Falls through to intent, which returns null
      expect(result).toBeNull();
    });

    test('skips CLI parsing when hasCli is false', async () => {
      mockHasCli = false;
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(mockGetMatches).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    test('handles null args from CLI', async () => {
      mockHasCli = true;
      mockGetMatches.mockResolvedValue({ args: null });
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(result).toBeNull();
    });

    test('degrades to intent when CLI arg parsing rejects (READEST-Y)', async () => {
      // sentry-minidump relaunches the app with `--crash-reporter-server`, which
      // the file-only CLI schema rejects. A rejected getMatches() must not leak
      // an unhandled rejection; fall through to the intent path instead.
      mockHasCli = true;
      mockGetMatches.mockRejectedValue(
        new Error(
          "failed to parse arguments: error: unexpected argument '--crash-reporter-server' found",
        ),
      );
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(result).toBeNull();
    });
  });

  // ── Intent / Deep Link ────────────────────────────────────────
  describe('intent open with files', () => {
    test('parses file:// URLs', async () => {
      mockGetCurrent.mockResolvedValue(['file:///path/to/book.epub']);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/path/to/book.epub']);
    });

    test.each([
      'A%23B.epub',
      '100%25.epub',
      'Report%2520Final.epub',
      '%E4%B8%89%E4%BD%93%20book.epub',
    ])('preserves the raw iOS file URL for %s', async (basename) => {
      const url = `file:///path/to/${basename}`;
      mockGetCurrent.mockResolvedValue([url]);
      const result = await parseOpenWithFiles({ isIOSApp: true } as never);
      expect(result).toEqual([url]);
    });

    test('preserves file:// prefix for iOS', async () => {
      const mockAppService = { isIOSApp: true } as MockAppService;
      mockGetCurrent.mockResolvedValue(['file:///path/to/book.epub']);

      const result = await parseOpenWithFiles(mockAppService as never);

      expect(result).toEqual(['file:///path/to/book.epub']);
    });

    test('handles content:// URLs (Android)', async () => {
      mockGetCurrent.mockResolvedValue(['content://com.example/book.epub']);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['content://com.example/book.epub']);
    });

    test('filters out non-file, non-content URLs', async () => {
      mockGetCurrent.mockResolvedValue([
        'file:///path/book.epub',
        'https://example.com/book.epub',
        'content://com.example/book2.epub',
      ]);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/path/book.epub', 'content://com.example/book2.epub']);
    });

    test('decodes URI-encoded file paths', async () => {
      mockGetCurrent.mockResolvedValue(['file:///path/to/my%20book.epub']);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/path/to/my book.epub']);
    });

    // #7553: a `;` (or `#`, `?`, `&`) in the filename arrives percent-encoded
    // in the file:// URL macOS hands the app; decodeURI() leaves those
    // reserved-character escapes untouched, so the path kept a literal `%3B`
    // and named no real file.
    test.each([
      ['file:///path/to/Anne_Carson%3B.epub', '/path/to/Anne_Carson;.epub'],
      ['file:///path/to/A%23B.epub', '/path/to/A#B.epub'],
      ['file:///path/to/What%3F.epub', '/path/to/What?.epub'],
      ['file:///path/to/A%26B.epub', '/path/to/A&B.epub'],
    ])('decodes percent-encoded reserved characters in file paths: %s', async (url, expected) => {
      mockGetCurrent.mockResolvedValue([url]);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual([expected]);
    });

    test('falls back to the raw path when the URL has a malformed escape', async () => {
      mockGetCurrent.mockResolvedValue(['file:///path/to/100%zz.epub']);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/path/to/100%zz.epub']);
    });

    test('returns null when no deep link URLs', async () => {
      mockGetCurrent.mockResolvedValue(null);

      const result = await parseOpenWithFiles(null);

      expect(result).toBeNull();
    });

    test('returns null when deep link returns empty array', async () => {
      mockGetCurrent.mockResolvedValue([]);

      const result = await parseOpenWithFiles(null);

      expect(result).toBeNull();
    });

    test('returns null when the deep-link plugin rejects', async () => {
      // A runtime without the deep-link plugin (Readest Lite) rejects getCurrent();
      // the library init that awaits this must still load the library.
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockGetCurrent.mockRejectedValue('Command plugin:deep-link|get_current not allowed by ACL');

      await expect(parseOpenWithFiles(null)).resolves.toBeNull();
    });
  });

  // ── Priority / fallthrough ─────────────────────────────────────
  describe('fallthrough logic', () => {
    test('uses window params first, skips CLI and intent', async () => {
      Object.defineProperty(window, 'location', {
        value: { ...window.location, search: '?file=from-url.epub' },
        writable: true,
      });
      mockHasCli = true;

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['from-url.epub']);
      expect(mockGetMatches).not.toHaveBeenCalled();
      expect(mockGetCurrent).not.toHaveBeenCalled();
    });

    test('falls through from empty window params to CLI', async () => {
      mockHasCli = true;
      mockGetMatches.mockResolvedValue({
        args: {
          file1: { value: '/cli-file.epub', occurrences: 1 },
          file2: { value: '', occurrences: 0 },
          file3: { value: '', occurrences: 0 },
          file4: { value: '', occurrences: 0 },
        },
      });

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/cli-file.epub']);
      expect(mockGetCurrent).not.toHaveBeenCalled();
    });

    test('falls through from empty window params and no CLI to intent', async () => {
      mockHasCli = false;
      mockGetCurrent.mockResolvedValue(['file:///intent-file.epub']);

      const result = await parseOpenWithFiles(null);

      expect(result).toEqual(['/intent-file.epub']);
    });
  });
});

describe('shouldOpenTransient', () => {
  // Android "Open with" (VIEW) is the only intent that can open a file as a
  // transient book, and only when the user has turned auto-import off.
  test('VIEW with auto-import off opens transiently', () => {
    expect(shouldOpenTransient('VIEW', false)).toBe(true);
  });

  test('VIEW with auto-import on imports into the library', () => {
    expect(shouldOpenTransient('VIEW', true)).toBe(false);
  });

  // Share-sheet SEND captures always import to the library regardless.
  test('SEND always imports into the library', () => {
    expect(shouldOpenTransient('SEND', false)).toBe(false);
    expect(shouldOpenTransient('SEND', true)).toBe(false);
  });

  test('undefined action always imports into the library', () => {
    expect(shouldOpenTransient(undefined, false)).toBe(false);
    expect(shouldOpenTransient(undefined, true)).toBe(false);
  });
});

test('a sign-in answer never reaches the log, which crash reports carry', async () => {
  mockGetCurrent.mockResolvedValue(['readest://anilist-auth#access_token=secret&state=s']);
  await parseOpenWithFiles(null);
  const logged = [...vi.mocked(console.log).mock.calls, ...vi.mocked(console.info).mock.calls];
  expect(JSON.stringify(logged)).not.toContain('secret');
});

test.each([
  'readest://anilist-auth#access_token=secret&state=s',
  'readest://grimmory-auth?code=secret&state=s',
])('a sign-in answer that starts the app is not a file to open: %s', async (answer) => {
  window.OPEN_WITH_FILES = [answer];
  expect(await parseOpenWithFiles(null)).toEqual([]);
  window.OPEN_WITH_FILES = ['/path/to/book.epub', answer];
  expect(await parseOpenWithFiles(null)).toEqual(['/path/to/book.epub']);
});

describe('isOpenWithFileTarget', () => {
  test('keeps annotation deep links out of file import', () => {
    expect(isOpenWithFileTarget('readest://book/hash/annotation/id?cfi=encoded')).toBe(false);
    expect(isOpenWithFileTarget('READEST://book/hash')).toBe(false);
    expect(isOpenWithFileTarget('https://web.readest.com/o/book/hash')).toBe(false);
  });

  test('preserves actual desktop and Android file inputs', () => {
    expect(isOpenWithFileTarget('C:\\Books\\sample.epub')).toBe(true);
    expect(isOpenWithFileTarget('file:///book.epub')).toBe(true);
    expect(isOpenWithFileTarget('content://catalog/book.epub')).toBe(true);
    expect(isOpenWithFileTarget('/books/sample.epub')).toBe(true);
  });

  test('cold-start argv files exclude a readest deep link', async () => {
    window.OPEN_WITH_FILES = [
      'readest://book/hash/annotation/id?cfi=encoded',
      '/books/sample.epub',
    ];
    mockGetCurrent.mockResolvedValue(null);
    expect(await parseOpenWithFiles(null)).toEqual(['/books/sample.epub']);
  });
});
