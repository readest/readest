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

import { downloadOPDSItem, type DownloadOPDSItemInput } from '@/services/opds/download';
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

  it('attaches opdsSource only to local non-cloud books without overwriting uploadedAt or existing opdsSource', async () => {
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

    // Book with existing opdsSource -> preserves existing opdsSource
    const existingSource = {
      catalogId: 'other-cat',
      catalogName: 'Other',
      entryId: 'urn:other',
      acquisitionUrl: 'https://other.example.com/1.epub',
      mimeType: 'application/epub+zip',
      virtual: false,
    };
    const alreadyOpds = makeBook({ hash: 'opds-1', opdsSource: existingSource });
    const app3 = createMockAppService(alreadyOpds);
    await downloadOPDSItem(makeItem(), catalog, app3, [], { attachOpdsSource: true });
    expect(alreadyOpds.opdsSource).toEqual(existingSource);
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
});
