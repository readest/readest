// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import type { AppService } from '@/types/system';

vi.mock('@/services/environment', () => ({
  isWebAppPlatform: vi.fn(() => false),
  isTauriAppPlatform: vi.fn(() => true),
  getAPIBaseUrl: () => '/api',
  getNodeAPIBaseUrl: () => '/node-api',
}));

vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/app/opds/utils/opdsReq', () => ({
  probeAuth: vi.fn().mockResolvedValue('Basic dXNlcjpwYXNz'),
  needsProxy: vi.fn(() => false),
  getProxiedURL: vi.fn((url: string) => url),
  probeFilename: vi.fn().mockResolvedValue(''),
}));

vi.mock('@/services/opds/sourceMap', () => ({
  findBookByOPDSSources: vi.fn().mockResolvedValue(null),
  upsertOPDSSourceMapping: vi.fn().mockResolvedValue(undefined),
  upsertOPDSEntryMapping: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/opds/cover', () => ({
  applyOPDSCover: vi.fn().mockResolvedValue(true),
}));

import {
  downloadOPDSItem,
  sanitizeDownloadFilename,
  type DownloadOPDSItemInput,
} from '@/services/opds/download';
import { downloadFile } from '@/libs/storage';
import { probeAuth, probeFilename } from '@/app/opds/utils/opdsReq';
import {
  findBookByOPDSSources,
  upsertOPDSEntryMapping,
  upsertOPDSSourceMapping,
} from '@/services/opds/sourceMap';

const makeCatalog = (overrides: Partial<OPDSCatalog> = {}): OPDSCatalog => ({
  id: 'cat-local-1',
  contentId: 'cat-content-1',
  name: 'My Calibre',
  url: 'https://books.example.com/opds',
  username: 'alice',
  password: 'secret',
  customHeaders: { 'X-Api-Key': 'tok-123' },
  ...overrides,
});

const makeItem = (overrides: Partial<DownloadOPDSItemInput> = {}): DownloadOPDSItemInput => ({
  entryId: 'urn:book:1',
  title: 'Dune',
  acquisitionHref: '/dl/dune.epub',
  baseURL: 'https://books.example.com/opds',
  mimeType: 'application/epub+zip',
  ...overrides,
});

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'hash-dune',
  format: 'EPUB',
  title: 'Dune',
  author: 'Frank Herbert',
  createdAt: 1000,
  updatedAt: 1000,
  downloadedAt: 1000,
  ...overrides,
});

const createMockAppService = (importedBook: Book | null = makeBook()) =>
  ({
    resolveFilePath: vi.fn(async (name: string) => `/cache/${name}`),
    createDir: vi.fn(async () => {}),
    deleteDir: vi.fn(async () => {}),
    importBook: vi.fn(async () => importedBook),
    copyFile: vi.fn(async () => {}),
    deleteFile: vi.fn(async () => {}),
    isBookAvailable: vi.fn(async () => true),
  }) as unknown as AppService;

describe('sanitizeDownloadFilename', () => {
  it('strips path separators, control chars, Windows-illegal chars, trailing dots/spaces, and preserves fallbackExt', () => {
    expect(sanitizeDownloadFilename('../../etc/passwd\x00.epub', 'epub')).toBe('passwd.epub');
    expect(sanitizeDownloadFilename('Book: A <Test>? | "Great" *', 'epub')).toBe(
      'Book_ A _Test__ _ _Great_ _.epub',
    );
    expect(sanitizeDownloadFilename('trailing...   ', 'epub')).toBe('trailing.epub');
    expect(sanitizeDownloadFilename('NoExtensionTitle', 'epub')).toBe('NoExtensionTitle.epub');
    expect(sanitizeDownloadFilename('already.pdf', 'epub')).toBe('already.pdf');
    expect(sanitizeDownloadFilename('.', 'epub')).toBe('');
    expect(sanitizeDownloadFilename('..', 'epub')).toBe('');
    expect(sanitizeDownloadFilename('../..', 'epub')).toBe('');
    expect(sanitizeDownloadFilename(null, 'epub')).toBe('');
  });

  it('neutralizes Windows reserved device names with and without extensions', () => {
    expect(sanitizeDownloadFilename('CON', 'epub')).toBe('CON_.epub');
    expect(sanitizeDownloadFilename('con.epub')).toBe('con_.epub');
    expect(sanitizeDownloadFilename('NUL.foo.epub')).toBe('NUL_.foo.epub');
    expect(sanitizeDownloadFilename('AUX.pdf')).toBe('AUX_.pdf');
    expect(sanitizeDownloadFilename('PRN')).toBe('PRN_');
    expect(sanitizeDownloadFilename('COM1.cbz')).toBe('COM1_.cbz');
    expect(sanitizeDownloadFilename('LPT9.mobi')).toBe('LPT9_.mobi');
  });

  it('caps UTF-8 byte length to <= 255 while keeping the extension intact', () => {
    const encoder = new TextEncoder();
    const ascii = sanitizeDownloadFilename(`${'a'.repeat(300)}.epub`);
    expect(ascii.endsWith('.epub')).toBe(true);
    expect(encoder.encode(ascii).length).toBeLessThanOrEqual(255);

    const cjk = sanitizeDownloadFilename('あ'.repeat(120), 'epub');
    expect(cjk.endsWith('.epub')).toBe(true);
    expect(encoder.encode(cjk).length).toBeLessThanOrEqual(255);
  });
});

describe('downloadOPDSItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(downloadFile).mockResolvedValue({});
    vi.mocked(probeAuth).mockResolvedValue('Basic dXNlcjpwYXNz');
    vi.mocked(probeFilename).mockResolvedValue('');
    vi.mocked(findBookByOPDSSources).mockResolvedValue(null);
  });

  it('identity gate skips only when existing book has downloadedAt and isBookAvailable is true', async () => {
    const existing = makeBook({ hash: 'existing-1', downloadedAt: 1234 });
    const appService = createMockAppService();
    vi.mocked(findBookByOPDSSources).mockResolvedValueOnce(existing);

    const res = await downloadOPDSItem(makeItem(), makeCatalog(), appService, [existing]);
    expect(res).toEqual({ book: existing, downloaded: false });
    expect(downloadFile).not.toHaveBeenCalled();
    expect(upsertOPDSEntryMapping).toHaveBeenCalledWith(appService, {
      catalogId: 'cat-content-1',
      entryId: 'urn:book:1',
      bookHash: 'existing-1',
    });

    // Identity-gate hit with attachOpdsSource clones existing instead of mutating it in place
    vi.mocked(findBookByOPDSSources).mockResolvedValueOnce(existing);
    const resAttach = await downloadOPDSItem(makeItem(), makeCatalog(), appService, [existing], {
      attachOpdsSource: true,
    });
    expect(resAttach.downloaded).toBe(false);
    expect(resAttach.book).not.toBe(existing);
    expect(existing.opdsSource).toBeUndefined();
    expect(resAttach.book.opdsSource).toMatchObject({
      catalogId: 'cat-content-1',
      entryId: 'urn:book:1',
      virtual: false,
    });

    // When downloadedAt is null (offloaded), identity gate does NOT skip
    const offloaded = makeBook({ hash: 'offloaded-1', downloadedAt: null });
    vi.mocked(findBookByOPDSSources).mockResolvedValueOnce(offloaded);
    const res2 = await downloadOPDSItem(makeItem(), makeCatalog(), appService, [offloaded]);
    expect(res2.downloaded).toBe(true);
    expect(downloadFile).toHaveBeenCalledTimes(1);

    // When isBookAvailable returns false, identity gate does NOT skip
    vi.mocked(findBookByOPDSSources).mockResolvedValueOnce(existing);
    vi.mocked(appService.isBookAvailable).mockResolvedValueOnce(false);
    const res3 = await downloadOPDSItem(makeItem(), makeCatalog(), appService, [existing]);
    expect(res3.downloaded).toBe(true);
    expect(downloadFile).toHaveBeenCalledTimes(2);
  });

  it('bypasses the identity gate when forceDownload is true', async () => {
    const existing = makeBook({ hash: 'existing-1', downloadedAt: 1234 });
    const appService = createMockAppService();
    vi.mocked(findBookByOPDSSources).mockResolvedValue(existing);

    const res = await downloadOPDSItem(makeItem(), makeCatalog(), appService, [existing], {
      forceDownload: true,
    });
    expect(res.downloaded).toBe(true);
    expect(findBookByOPDSSources).not.toHaveBeenCalled();
    expect(downloadFile).toHaveBeenCalledTimes(1);
  });

  it('attaches or refreshes opdsSource on actual downloads for non-cloud books without hijacking cloud-backed books', async () => {
    const catalog = makeCatalog();

    // Plain local book -> attaches opdsSource
    const localBook = makeBook({ hash: 'local-1', uploadedAt: null });
    const app1 = createMockAppService(localBook);
    await downloadOPDSItem(makeItem(), catalog, app1, [], { attachOpdsSource: true });
    expect(localBook.opdsSource).toMatchObject({
      catalogId: 'cat-content-1',
      entryId: 'urn:book:1',
      virtual: false,
    });

    // Cloud-uploaded book -> does NOT hijack with opdsSource
    const cloudBook = makeBook({ hash: 'cloud-1', uploadedAt: 9999 });
    const app2 = createMockAppService(cloudBook);
    await downloadOPDSItem(makeItem(), catalog, app2, [], { attachOpdsSource: true });
    expect(cloudBook.opdsSource).toBeUndefined();

    // Book with existing opdsSource -> refreshes opdsSource on actual download
    const existingSource = {
      catalogId: 'other-cat',
      catalogName: 'Other',
      entryId: 'urn:other',
      acquisitionUrl: 'https://other.example.com/1.epub',
      mimeType: 'application/epub+zip',
      virtual: true,
    };
    const alreadyOpds = makeBook({ hash: 'opds-1', opdsSource: existingSource });
    const app3 = createMockAppService(alreadyOpds);
    await downloadOPDSItem(makeItem(), catalog, app3, [], { attachOpdsSource: true });
    expect(alreadyOpds.opdsSource).toMatchObject({
      catalogId: 'cat-content-1',
      catalogName: 'My Calibre',
      entryId: 'urn:book:1',
      acquisitionUrl: 'https://books.example.com/dl/dune.epub',
      virtual: false,
    });
  });

  it('does not hijack a cloud-backed book when importBook metaHash dedup clears uploadedAt', async () => {
    const catalog = makeCatalog();
    const cloudBook = makeBook({
      hash: 'cloud-hash-1',
      metaHash: 'shared-meta-hash',
      uploadedAt: 9999,
    });
    const appService = createMockAppService();
    vi.mocked(appService.importBook).mockImplementationOnce(async () => {
      // Simulate importBook deduplicating by metaHash and clearing uploadedAt
      cloudBook.uploadedAt = null;
      return {
        ...cloudBook,
        hash: 'reimported-hash',
        metaHash: 'shared-meta-hash',
        uploadedAt: null,
      };
    });

    const result = await downloadOPDSItem(makeItem(), catalog, appService, [cloudBook], {
      attachOpdsSource: true,
    });
    expect(result.downloaded).toBe(true);
    expect(result.book.opdsSource).toBeUndefined();
  });

  it('strips embedded URL credentials from downloadUrl, mappings, opdsSource, and logs while probing auth', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const catalog = makeCatalog({ username: '', password: '' });
      const imported = makeBook({ hash: 'cred-book-1' });
      const appService = createMockAppService(imported);

      const res = await downloadOPDSItem(
        makeItem({
          acquisitionHref: 'https://secretuser:secretpass@books.example.com/dl/dune.epub',
        }),
        catalog,
        appService,
        [],
        { attachOpdsSource: true },
      );

      expect(probeAuth).toHaveBeenCalledWith(
        'https://secretuser:secretpass@books.example.com/dl/dune.epub',
        '',
        '',
        false,
        { 'X-Api-Key': 'tok-123' },
        true,
      );
      expect(downloadFile).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://books.example.com/dl/dune.epub',
          headers: expect.objectContaining({ Authorization: 'Basic dXNlcjpwYXNz' }),
        }),
      );
      expect(upsertOPDSSourceMapping).toHaveBeenCalledWith(appService, {
        catalogId: 'cat-content-1',
        sourceUrl: 'https://books.example.com/dl/dune.epub',
        bookHash: 'cred-book-1',
      });
      expect(res.book.opdsSource?.acquisitionUrl).toBe('https://books.example.com/dl/dune.epub');
      for (const call of logSpy.mock.calls) {
        expect(call.join(' ')).not.toContain('secretuser');
        expect(call.join(' ')).not.toContain('secretpass');
      }
    } finally {
      logSpy.mockRestore();
    }
  });

  it('coalesces concurrent in-flight downloads for the same catalog and URL and merges attachOpdsSource', async () => {
    const catalog = makeCatalog();
    const imported = makeBook({ hash: 'inflight-1' });
    const appService = createMockAppService(imported);

    let resolveDownload!: (headers: Record<string, string>) => void;
    vi.mocked(downloadFile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        }),
    );

    const p1 = downloadOPDSItem(makeItem(), catalog, appService, [], { attachOpdsSource: false });
    const p2 = downloadOPDSItem(makeItem(), catalog, appService, [], { attachOpdsSource: true });

    // Wait a tick for the first call to reach downloadFile
    await new Promise((r) => setTimeout(r, 0));
    resolveDownload({});

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(downloadFile).toHaveBeenCalledTimes(1);
    expect(appService.importBook).toHaveBeenCalledTimes(1);
    expect(r1).toBe(r2);
    expect(r1.downloaded).toBe(true);
    expect(r1.book.opdsSource).toMatchObject({
      catalogId: 'cat-content-1',
      entryId: 'urn:book:1',
      virtual: false,
    });
  });

  it('sanitizes probedFilename against path traversal and control characters inside an isolated temp dir', async () => {
    const appService = createMockAppService();
    vi.mocked(probeFilename).mockResolvedValueOnce('../../etc/passwd\x00.epub');

    await downloadOPDSItem(makeItem(), makeCatalog(), appService, []);
    expect(appService.createDir).toHaveBeenCalledWith(
      expect.stringMatching(/^opds-dl-[a-z0-9]+\/staging$/i),
      'Cache',
      true,
    );
    expect(appService.createDir).toHaveBeenCalledWith(
      expect.stringMatching(/^opds-dl-[a-z0-9]+\/import$/i),
      'Cache',
      true,
    );
    expect(appService.resolveFilePath).toHaveBeenCalledWith(
      expect.stringMatching(/^opds-dl-[a-z0-9]+\/import\/passwd\.epub$/i),
      'Cache',
    );
    expect(appService.copyFile).toHaveBeenCalledWith(
      expect.any(String),
      'None',
      expect.stringMatching(/^\/cache\/opds-dl-[a-z0-9]+\/import\/passwd\.epub$/i),
      'None',
    );
    expect(appService.deleteDir).toHaveBeenCalledWith(
      expect.stringMatching(/^opds-dl-[a-z0-9]+$/i),
      'Cache',
      true,
    );

    // Rejects "." or ".." completely without copying
    vi.clearAllMocks();
    vi.mocked(probeFilename).mockResolvedValueOnce('../..');
    await downloadOPDSItem(makeItem(), makeCatalog(), appService, []);
    expect(appService.copyFile).not.toHaveBeenCalled();
  });

  it('scopes credentials and customHeaders strictly to the catalog origin', async () => {
    const appService = createMockAppService();
    const catalog = makeCatalog();

    // Same origin -> sends auth and customHeaders
    await downloadOPDSItem(makeItem({ acquisitionHref: '/dl/dune.epub' }), catalog, appService, []);
    expect(probeAuth).toHaveBeenCalledTimes(1);
    expect(downloadFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Basic dXNlcjpwYXNz',
          'X-Api-Key': 'tok-123',
        }),
      }),
    );

    // Cross origin -> strips credentials and customHeaders
    vi.clearAllMocks();
    await downloadOPDSItem(
      makeItem({ acquisitionHref: 'https://cdn.other-domain.com/dune.epub' }),
      catalog,
      appService,
      [],
    );
    expect(probeAuth).not.toHaveBeenCalled();
    const lastCall = vi.mocked(downloadFile).mock.calls[0]![0];
    expect(lastCall.headers).not.toHaveProperty('Authorization');
    expect(lastCall.headers).not.toHaveProperty('X-Api-Key');
  });

  it('throws when importBook returns null and records both mappings on a fresh download', async () => {
    const appNull = createMockAppService(null);
    await expect(downloadOPDSItem(makeItem(), makeCatalog(), appNull, [])).rejects.toThrow(
      'importBook returned null',
    );
    expect(upsertOPDSSourceMapping).not.toHaveBeenCalled();
    expect(upsertOPDSEntryMapping).not.toHaveBeenCalled();

    const imported = makeBook({ hash: 'fresh-hash-1' });
    const appOk = createMockAppService(imported);
    const result = await downloadOPDSItem(makeItem(), makeCatalog(), appOk, []);
    expect(result).toEqual({ book: imported, downloaded: true });
    expect(upsertOPDSSourceMapping).toHaveBeenCalledWith(appOk, {
      catalogId: 'cat-content-1',
      sourceUrl: 'https://books.example.com/dl/dune.epub',
      bookHash: 'fresh-hash-1',
    });
    expect(upsertOPDSEntryMapping).toHaveBeenCalledWith(appOk, {
      catalogId: 'cat-content-1',
      entryId: 'urn:book:1',
      bookHash: 'fresh-hash-1',
    });
  });

  it('replaces unsupported URL extensions like .php with the declared fallback book extension', () => {
    expect(sanitizeDownloadFilename('download.php', 'txt')).toBe('download.txt');
    expect(sanitizeDownloadFilename('story.epub', 'txt')).toBe('story.epub');
  });

  it('includes legacy credentialed URL as a read-only lookup candidate while storing cleanUrl', async () => {
    const existing = makeBook({ hash: 'legacy-cred-hash' });
    const appService = createMockAppService();
    vi.mocked(findBookByOPDSSources).mockResolvedValueOnce(existing);

    const res = await downloadOPDSItem(
      makeItem({ acquisitionHref: 'https://alice:secret@books.example.com/dl/dune.epub' }),
      makeCatalog(),
      appService,
      [existing],
    );

    expect(res.downloaded).toBe(false);
    expect(findBookByOPDSSources).toHaveBeenCalledWith(
      appService,
      expect.objectContaining({
        sourceUrls: [
          'https://books.example.com/dl/dune.epub',
          'https://alice:secret@books.example.com/dl/dune.epub',
        ],
      }),
    );
  });

  it('coalesces two restore callers into a single download after joining a lookup-only skip', async () => {
    const offloaded = makeBook({ hash: 'offloaded-race', downloadedAt: null });
    const restored = makeBook({ hash: 'offloaded-race', downloadedAt: 5000 });
    const appService = createMockAppService(restored);
    vi.mocked(appService.isBookAvailable).mockResolvedValue(false);

    let resolveLookup!: (book: Book | null) => void;
    vi.mocked(findBookByOPDSSources).mockImplementationOnce(
      () =>
        new Promise<Book | null>((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const item = makeItem({ acquisitionHref: '/dl/race-restore.epub' });
    const catalog = makeCatalog();
    const subPromise = downloadOPDSItem(item, catalog, appService, [offloaded], {
      requireLocalAvailability: false,
    });
    const restore1 = downloadOPDSItem(item, catalog, appService, [offloaded], {
      forceDownload: true,
      attachOpdsSource: true,
    });
    const restore2 = downloadOPDSItem(item, catalog, appService, [offloaded], {
      forceDownload: true,
      attachOpdsSource: true,
    });

    resolveLookup(offloaded);
    const [subRes, r1, r2] = await Promise.all([subPromise, restore1, restore2]);

    expect(subRes.downloaded).toBe(false);
    expect(r1.downloaded).toBe(true);
    expect(r2.downloaded).toBe(true);
    expect(downloadFile).toHaveBeenCalledTimes(1);
  });
});
