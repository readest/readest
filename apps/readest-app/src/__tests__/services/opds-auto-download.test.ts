// @vitest-environment happy-dom
import { readFlowState } from '@/services/sync/dataFlow/log';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import type { AppService } from '@/types/system';
import type { OPDSSubscriptionState, PendingItem } from '@/services/opds/types';

vi.mock('@/services/environment', () => ({
  isWebAppPlatform: vi.fn(() => false),
  isTauriAppPlatform: vi.fn(() => true),
  getAPIBaseUrl: () => '/api',
  getNodeAPIBaseUrl: () => '/node-api',
}));

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: vi.fn(),
}));

vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn().mockResolvedValue({ 'content-disposition': '' }),
}));

vi.mock('@/app/opds/utils/opdsReq', () => ({
  fetchWithAuth: vi.fn(),
  probeAuth: vi.fn().mockResolvedValue(null),
  needsProxy: vi.fn(() => false),
  getProxiedURL: vi.fn((url: string) => url),
  probeFilename: vi.fn().mockResolvedValue(''),
}));

vi.mock('@/services/opds/feedChecker', () => ({
  checkFeedForNewItems: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/services/opds/sourceMap', () => ({
  upsertOPDSSourceMapping: vi.fn().mockResolvedValue(undefined),
  findBookByOPDSSources: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/services/opds/cover', () => ({
  applyOPDSCover: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/services/bookorbit/autoPair', () => ({
  autoPairBookOrbitFromOPDS: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/services/opds/subscriptionState', () => ({
  // A fresh state per load: the orchestrator mutates the one it loads, and an
  // entry left known by an earlier test would be taken for an update.
  loadSubscriptionState: vi.fn(async (_appService: unknown, catalogId: string) => ({
    catalogId,
    lastCheckedAt: 0,
    knownEntryIds: [],
    failedEntries: [],
  })),
  saveSubscriptionState: vi.fn().mockResolvedValue(undefined),
  pruneKnownEntryIds: vi.fn((ids: string[]) => ids),
  emptyState: vi.fn((id: string) => ({
    catalogId: id,
    lastCheckedAt: 0,
    knownEntryIds: [],
    failedEntries: [],
  })),
}));

import { syncSubscribedCatalogs } from '@/services/opds/autoDownload';
import { findBookByOPDSSources } from '@/services/opds/sourceMap';
import { getConnectorSyncStatus } from '@/services/sync/dataFlow/log';
import { checkFeedForNewItems } from '@/services/opds/feedChecker';
import {
  saveSubscriptionState,
  loadSubscriptionState,
  pruneKnownEntryIds,
} from '@/services/opds/subscriptionState';
import { upsertOPDSSourceMapping } from '@/services/opds/sourceMap';
import { applyOPDSCover } from '@/services/opds/cover';
import { autoPairBookOrbitFromOPDS } from '@/services/bookorbit/autoPair';
import { downloadFile } from '@/libs/storage';
import { probeAuth, probeFilename } from '@/app/opds/utils/opdsReq';
import { MAX_RETRY_ATTEMPTS, PERSIST_BATCH_SIZE } from '@/services/opds/types';

const createMockAppService = () =>
  ({
    resolveFilePath: vi.fn(async (path: string) => `/cache/${path}`),
    importBook: vi.fn(async () => ({
      hash: 'abc123',
      format: 'EPUB',
      title: 'Test Book',
      author: 'Author',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })),
    copyFile: vi.fn(async () => {}),
    deleteFile: vi.fn(async () => {}),
    exists: vi.fn(async () => false),
    readFile: vi.fn(async () => '{}'),
    writeFile: vi.fn(async () => {}),
    createDir: vi.fn(async () => {}),
  }) as unknown as AppService;

describe('OPDS auto-download orchestrator', () => {
  let appService: AppService;

  beforeEach(() => {
    vi.clearAllMocks();
    appService = createMockAppService();
  });

  it('skips catalogs without autoDownload enabled', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Test', url: 'https://example.com/opds' },
    ];
    const result = await syncSubscribedCatalogs(catalogs, appService, []);
    expect(result.totalNewBooks).toBe(0);
    expect(checkFeedForNewItems).not.toHaveBeenCalled();
  });

  it('skips disabled catalogs even with autoDownload', async () => {
    const catalogs: OPDSCatalog[] = [
      {
        id: 'cat-1',
        name: 'Test',
        url: 'https://example.com/opds',
        autoDownload: true,
        disabled: true,
      },
    ];
    const result = await syncSubscribedCatalogs(catalogs, appService, []);
    expect(result.totalNewBooks).toBe(0);
  });

  it('downloads new items and returns them', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];

    const pendingItems: PendingItem[] = [
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue(pendingItems);

    localStorage.clear();
    const result = await syncSubscribedCatalogs(catalogs, appService, []);
    expect(result.totalNewBooks).toBe(1);
    expect(result.newBooks).toHaveLength(1);
    expect(readFlowState().entries[0]).toMatchObject({
      connector: 'opds',
      direction: 'pull',
      kind: 'books',
      count: 1,
    });
    expect(saveSubscriptionState).toHaveBeenCalled();

    const savedState = vi.mocked(saveSubscriptionState).mock.calls[0]![1] as OPDSSubscriptionState;
    expect(savedState.knownEntryIds).toContain('urn:shelf:1');
    expect(savedState.lastCheckedAt).toBeGreaterThan(0);
    expect(upsertOPDSSourceMapping).toHaveBeenCalledWith(appService, {
      catalogId: 'cat-1',
      sourceUrl: 'https://shelf.example.com/dl/1.epub',
      bookHash: 'abc123',
    });
  });

  it('skips TLS verification on the download only when the catalog allows self-signed certs', async () => {
    // The native download_file validates TLS with rustls, which ignores the OS
    // trust store, so a self-signed/private-CA OPDS server needs the catalog's
    // opt-in for downloads too, not just for the feed fetch (#2871, #4988).
    // Catalogs saved before the option existed keep the old behavior.
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);
    const catalog: OPDSCatalog = {
      id: 'cat-1',
      name: 'Shelf',
      url: 'https://shelf.example.com/opds',
      autoDownload: true,
    };

    for (const [allowSelfSignedCert, expected] of [
      [false, false],
      [true, true],
      [undefined, true],
    ] as const) {
      vi.mocked(downloadFile).mockClear();
      await syncSubscribedCatalogs([{ ...catalog, allowSelfSignedCert }], appService, []);
      expect(vi.mocked(downloadFile).mock.calls[0]![0]).toMatchObject({
        skipSslVerification: expected,
      });
    }
  });

  it("verifies a download the feed points at on another origin, whatever the catalog's choice", async () => {
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: 'https://cdn.example.net/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);
    const catalog: OPDSCatalog = {
      id: 'cat-1',
      name: 'Shelf',
      url: 'https://shelf.example.com/opds',
      autoDownload: true,
      allowSelfSignedCert: true,
    };

    await syncSubscribedCatalogs([catalog], appService, []);
    expect(vi.mocked(downloadFile).mock.calls[0]![0]).toMatchObject({
      skipSslVerification: false,
    });
  });

  // #8711: a catalog signed in through its OPDS Authentication Document.
  // Not its saved password, and not to a host the feed links elsewhere.
  it("downloads with the catalog's sign-in token on its own origin only", async () => {
    vi.mocked(checkFeedForNewItems).mockResolvedValue(
      ['https://shelf.example.com/dl/1.epub', 'https://cdn.example.net/dl/2.epub'].map(
        (acquisitionHref, i) => ({
          entryId: `urn:shelf:${i}`,
          title: `Issue ${i}`,
          acquisitionHref,
          mimeType: 'application/epub+zip',
          baseURL: 'https://shelf.example.com/opds',
        }),
      ),
    );
    const catalog: OPDSCatalog = {
      id: 'cat-1',
      name: 'Shelf',
      url: 'https://shelf.example.com/opds',
      username: 'reader',
      password: 'secret',
      autoDownload: true,
      accessToken: 'AT',
    };

    vi.mocked(downloadFile).mockClear();
    vi.mocked(probeAuth).mockClear();
    await syncSubscribedCatalogs([catalog], appService, []);
    const headers = vi.mocked(downloadFile).mock.calls.map(([{ headers }]) => headers);
    expect(headers[0]).toMatchObject({ Authorization: 'Bearer AT' });
    expect(headers[1]).not.toHaveProperty('Authorization');
    expect(probeAuth).not.toHaveBeenCalled();
  });

  it('applies the feed-provided cover to the imported book (issue #5270)', async () => {
    const catalogs: OPDSCatalog[] = [
      {
        id: 'cat-1',
        name: 'Shelf',
        url: 'https://shelf.example.com/opds',
        autoDownload: true,
        username: 'user',
        password: 'pass',
      },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        coverHref: '/cwa/opds/cover/572',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);

    const result = await syncSubscribedCatalogs(catalogs, appService, []);

    expect(applyOPDSCover).toHaveBeenCalledWith(
      expect.objectContaining({
        appService,
        book: result.newBooks[0],
        coverUrl: 'https://shelf.example.com/cwa/opds/cover/572',
        username: 'user',
        password: 'pass',
      }),
    );
  });

  it('skips the cover step for entries without artwork', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);

    const result = await syncSubscribedCatalogs(catalogs, appService, []);
    expect(result.totalNewBooks).toBe(1);
    expect(applyOPDSCover).not.toHaveBeenCalled();
  });

  it('still imports the book when the feed cover cannot be fetched', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        coverHref: '/cwa/opds/cover/572',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);
    vi.mocked(applyOPDSCover).mockRejectedValueOnce(new Error('cover server down'));

    const result = await syncSubscribedCatalogs(catalogs, appService, []);
    expect(result.totalNewBooks).toBe(1);
  });

  it('handles import failure by adding to failedEntries', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Test', url: 'https://example.com/opds', autoDownload: true },
    ];

    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:fail:1',
        title: 'Bad Book',
        acquisitionHref: '/dl/bad.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://example.com',
      },
    ]);
    (appService.importBook as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('corrupt file'),
    );

    const result = await syncSubscribedCatalogs(catalogs, appService, []);
    expect(result.totalNewBooks).toBe(0);

    const savedState = vi.mocked(saveSubscriptionState).mock.calls[0]![1] as OPDSSubscriptionState;
    expect(savedState.failedEntries).toHaveLength(1);
    expect(savedState.failedEntries[0]!.entryId).toBe('urn:fail:1');
    expect(savedState.failedEntries[0]!.attempts).toBe(1);
    expect(savedState.knownEntryIds).not.toContain('urn:fail:1');
  });

  it('does not count a book it already had as downloaded', async () => {
    localStorage.clear();
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);
    vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({ hash: 'h1' } as never);

    await syncSubscribedCatalogs(catalogs, appService, []);

    const total = readFlowState().totals['opds:pull:books'];
    expect(total?.count).toBe(0);
    expect(total?.lastSuccessAt).toBeGreaterThan(0);
  });

  it('downloads anyway when the identity-gate lookup rejects', async () => {
    // The gate's SQLite lives in OPFS on the web app, where connect can fail
    // (corrupt/empty file, single-handle lock races). The lookup is an
    // optimization — a rejection must not abort the download (#7489).
    localStorage.clear();
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);
    vi.mocked(findBookByOPDSSources).mockRejectedValueOnce(
      new Error('failed to connect: I/O error: short read on page 1'),
    );

    const result = await syncSubscribedCatalogs(catalogs, appService, []);

    expect(result.totalNewBooks).toBe(1);
    expect(result.errors).toHaveLength(0);

    const savedState = vi
      .mocked(saveSubscriptionState)
      .mock.calls.at(-1)![1] as OPDSSubscriptionState;
    expect(savedState.knownEntryIds).toContain('urn:shelf:1');
    // Only the test's own entry must be absent from failures — the shared
    // state mock may carry leftover failures from earlier tests in the file.
    expect(savedState.failedEntries.map((fe) => fe.entryId)).not.toContain('urn:shelf:1');

    const total = readFlowState().totals['opds:pull:books'];
    expect(total?.count).toBe(1);
  });

  it('records the error message, without an Error prefix', async () => {
    localStorage.clear();
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);
    (appService.importBook as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('corrupt file'),
    );

    await syncSubscribedCatalogs(catalogs, appService, []);

    expect(readFlowState().entries[0]).toMatchObject({ error: 'corrupt file' });
  });

  it('clears an earlier failure when a later pass finds nothing new', async () => {
    localStorage.clear();
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    const state = { catalogId: 'cat-1', lastCheckedAt: 0, knownEntryIds: [], failedEntries: [] };
    vi.mocked(loadSubscriptionState).mockResolvedValueOnce(state);
    vi.mocked(loadSubscriptionState).mockResolvedValueOnce(state);
    vi.mocked(loadSubscriptionState).mockResolvedValueOnce(state);
    vi.mocked(checkFeedForNewItems).mockRejectedValueOnce(new Error('feed unreachable'));
    await syncSubscribedCatalogs(catalogs, appService, []);
    expect(getConnectorSyncStatus(readFlowState(), 'opds').status).toBe('failed');

    vi.mocked(checkFeedForNewItems).mockResolvedValue([]);
    const realNow = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(realNow + 60000);
    await syncSubscribedCatalogs(catalogs, appService, []);
    now.mockRestore();

    expect(getConnectorSyncStatus(readFlowState(), 'opds').status).toBe('ok');
  });

  it('keeps showing a catalog that failed when a later one succeeds', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Down', url: 'https://down.example.com/opds', autoDownload: true },
      { id: 'cat-2', name: 'Up', url: 'https://up.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems)
      .mockRejectedValueOnce(new Error('feed unreachable'))
      .mockResolvedValue([
        {
          entryId: 'urn:up:1',
          title: 'Good Book',
          acquisitionHref: '/dl/good.epub',
          mimeType: 'application/epub+zip',
          baseURL: 'https://up.example.com',
        },
      ]);
    const realNow = Date.now();
    const now = vi.spyOn(Date, 'now');
    now.mockImplementation(() => realNow + now.mock.calls.length);

    await syncSubscribedCatalogs(catalogs, appService, []);
    now.mockRestore();

    expect(getConnectorSyncStatus(readFlowState(), 'opds')).toMatchObject({
      status: 'failed',
      error: 'feed unreachable',
    });
  });

  it('returns empty result when no catalogs have autoDownload', async () => {
    const result = await syncSubscribedCatalogs([], appService, []);
    expect(result).toEqual({ newBooks: [], totalNewBooks: 0, errors: [] });
  });

  it('does not re-attempt or duplicate an in-backoff failed entry that reappears in the feed', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Test', url: 'https://example.com/opds', autoDownload: true },
    ];

    // Entry X failed once, very recently — well within the backoff window,
    // so isRetryEligible() returns false.
    vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
      catalogId: 'cat-1',
      lastCheckedAt: 0,
      knownEntryIds: [],
      failedEntries: [
        {
          entryId: 'urn:backoff:1',
          href: '/dl/x.epub',
          title: 'Backed-off Book',
          attempts: 1,
          lastAttemptAt: Date.now(), // freshly attempted, still in backoff
        },
      ],
    });

    // The entry is still in the feed (not in knownEntryIds), so discovery
    // returns it again.
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:backoff:1',
        title: 'Backed-off Book',
        acquisitionHref: '/dl/x.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://example.com/opds',
      },
    ]);

    await syncSubscribedCatalogs(catalogs, appService, []);

    // No download should have been attempted while in backoff.
    expect(downloadFile).not.toHaveBeenCalled();

    // And the saved state must not contain duplicate failedEntries for the
    // same entryId.
    const savedState = vi
      .mocked(saveSubscriptionState)
      .mock.calls.at(-1)![1] as OPDSSubscriptionState;
    const ids = savedState.failedEntries.map((fe) => fe.entryId);
    expect(ids).toEqual(Array.from(new Set(ids)));
    expect(savedState.failedEntries.filter((fe) => fe.entryId === 'urn:backoff:1')).toHaveLength(1);
  });

  it('does not download the same entry twice when it is both pending and a retry-eligible failure', async () => {
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Test', url: 'https://example.com/opds', autoDownload: true },
    ];

    vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
      catalogId: 'cat-1',
      lastCheckedAt: 0,
      knownEntryIds: [],
      failedEntries: [
        {
          entryId: 'urn:dup:1',
          href: '/dl/dup.epub',
          title: 'Dup Book',
          attempts: 1,
          lastAttemptAt: 0, // far in the past, retry eligible
        },
      ],
    });

    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:dup:1',
        title: 'Dup Book',
        acquisitionHref: '/dl/dup.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://example.com/opds',
      },
    ]);

    await syncSubscribedCatalogs(catalogs, appService, []);

    expect(downloadFile).toHaveBeenCalledTimes(1);
  });

  it('retries a relative link against the page it was found on, not the catalog root (#7489)', async () => {
    // A link found on a sub-page and relative to it ("download/7/epub/") only
    // resolves correctly against that page. Once the entry drops out of the
    // feed, the retry is rebuilt from the saved failure alone.
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    let saved: OPDSSubscriptionState = {
      catalogId: 'cat-1',
      lastCheckedAt: 0,
      knownEntryIds: [],
      failedEntries: [],
    };
    vi.mocked(loadSubscriptionState).mockImplementation(async () => structuredClone(saved));
    vi.mocked(saveSubscriptionState).mockImplementation(async (_appService, state) => {
      saved = structuredClone(state);
    });
    vi.mocked(checkFeedForNewItems).mockResolvedValueOnce([
      {
        entryId: 'urn:shelf:7',
        title: 'Issue 7',
        acquisitionHref: 'download/7/epub/',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds/new',
      },
    ]);
    vi.mocked(downloadFile).mockRejectedValueOnce(new Error('network down'));

    await syncSubscribedCatalogs(catalogs, appService, []);
    expect(saved.failedEntries.map((fe) => fe.entryId)).toEqual(['urn:shelf:7']);

    saved.failedEntries[0]!.lastAttemptAt = 0; // past the backoff
    vi.mocked(checkFeedForNewItems).mockResolvedValueOnce([]);
    vi.mocked(downloadFile).mockClear();

    await syncSubscribedCatalogs(catalogs, appService, []);

    expect(vi.mocked(downloadFile).mock.calls[0]![0]).toMatchObject({
      url: 'https://shelf.example.com/opds/download/7/epub/',
    });
    expect(saved.knownEntryIds).toContain('urn:shelf:7');
    expect(saved.failedEntries).toHaveLength(0);
  });

  // The module-level loadSubscriptionState mock resolves one SHARED state
  // object that earlier tests' runs mutate (knownEntryIds grows across
  // tests); these tests need a pristine state per call.
  const freshStatePerLoad = () => {
    vi.mocked(loadSubscriptionState).mockImplementation(async (_appService, catalogId) => ({
      catalogId,
      lastCheckedAt: 0,
      knownEntryIds: [],
      failedEntries: [],
    }));
  };

  it('persists imported books before recording their entries as known (#5658)', async () => {
    // Once an entry lands in knownEntryIds it is never downloaded again, so
    // the library rows must be on disk first — a kill between the two writes
    // must lose at most the "already known" marker, never the books.
    freshStatePerLoad();
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);

    const callOrder: string[] = [];
    const onBooksImported = vi.fn(async (books: Book[]) => {
      expect(books).toHaveLength(1);
      callOrder.push('persist-library');
    });
    vi.mocked(saveSubscriptionState).mockImplementation(async () => {
      callOrder.push('save-state');
    });

    const result = await syncSubscribedCatalogs(catalogs, appService, [], onBooksImported);

    expect(result.totalNewBooks).toBe(1);
    expect(onBooksImported).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['persist-library', 'save-state']);
  });

  it('does not record entries as known when persisting the library fails', async () => {
    freshStatePerLoad();
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:shelf:1',
        title: 'Issue 1',
        acquisitionHref: '/dl/1.epub',
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      },
    ]);

    const onBooksImported = vi.fn(async () => {
      throw new Error('disk full');
    });

    const result = await syncSubscribedCatalogs(catalogs, appService, [], onBooksImported);

    // The catalog run fails and is surfaced, and the entry stays unknown so
    // the next sync retries the download (imports are idempotent).
    expect(result.errors).toHaveLength(1);
    for (const call of vi.mocked(saveSubscriptionState).mock.calls) {
      expect((call[1] as OPDSSubscriptionState).knownEntryIds).not.toContain('urn:shelf:1');
    }
  });

  // Regression (large first sync on memory-constrained devices): a catalog with
  // many entries must persist progress WHILE downloading, not only after every
  // item has resolved. Android's low-memory killer terminates the app partway
  // through a several-hundred-book first sync; if state is written only at the
  // end, every completed import is discarded and the next run restarts from
  // zero, so the sync can never converge no matter how often it is retried.
  it('persists progress incrementally during a large sync', async () => {
    freshStatePerLoad();
    const TOTAL = PERSIST_BATCH_SIZE * 3;
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    const pendingItems: PendingItem[] = Array.from({ length: TOTAL }, (_, i) => ({
      entryId: `urn:shelf:${i}`,
      title: `Book ${i}`,
      acquisitionHref: `/dl/${i}.epub`,
      mimeType: 'application/epub+zip',
      baseURL: 'https://shelf.example.com/opds',
    }));
    vi.mocked(checkFeedForNewItems).mockResolvedValue(pendingItems);

    let completed = 0;
    const completedAtSave: number[] = [];
    const knownAtSave: number[] = [];
    vi.mocked(downloadFile).mockImplementation(async () => {
      completed += 1;
      return { 'content-disposition': '' };
    });
    vi.mocked(saveSubscriptionState).mockImplementation(async (_appService, state) => {
      completedAtSave.push(completed);
      knownAtSave.push(state.knownEntryIds.length);
    });

    await syncSubscribedCatalogs(catalogs, appService, []);

    // On the unbatched implementation there is a single save at item TOTAL, so
    // a kill at item N loses all N. Bounding the loss means one save per batch,
    // the first landing as soon as a batch's worth of items has resolved.
    expect(completedAtSave).toEqual([PERSIST_BATCH_SIZE, PERSIST_BATCH_SIZE * 2, TOTAL]);
    // Each save has to carry the entries earned so far, not an empty marker.
    expect(knownAtSave).toEqual([PERSIST_BATCH_SIZE, PERSIST_BATCH_SIZE * 2, TOTAL]);
  });

  it('still reports books from batches committed before a later batch failed', async () => {
    // Once a batch is persisted its entries are in knownEntryIds, so no later
    // sync rediscovers them. Dropping those books with the exception would
    // mean they are never queued for cloud upload — they are already on disk,
    // so they have to reach the caller even though the catalog run failed.
    freshStatePerLoad();
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    vi.mocked(checkFeedForNewItems).mockResolvedValue(
      Array.from({ length: PERSIST_BATCH_SIZE * 2 }, (_, i) => ({
        entryId: `urn:shelf:${i}`,
        title: `Book ${i}`,
        acquisitionHref: `/dl/${i}.epub`,
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      })),
    );
    vi.mocked(saveSubscriptionState).mockResolvedValue(undefined);
    const onBooksImported = vi
      .fn<(books: Book[]) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('disk full'));

    const result = await syncSubscribedCatalogs(catalogs, appService, [], onBooksImported);

    expect(result.errors).toHaveLength(1);
    expect(result.newBooks).toHaveLength(PERSIST_BATCH_SIZE);
  });

  it('keeps counting retry attempts for an entry in a later persist batch', async () => {
    // Retry items are appended after the freshly-discovered ones, so on a
    // large catalog they land past the first batch boundary. The attempt
    // counter must still come from the state as it was loaded: reading
    // `state.failedEntries` again after batch 1 has reassigned it would see
    // an array that no longer holds the retry-eligible originals, reset the
    // count to 1, and retry the entry forever instead of giving up at
    // MAX_RETRY_ATTEMPTS.
    vi.mocked(loadSubscriptionState).mockImplementation(async (_appService, catalogId) => ({
      catalogId,
      lastCheckedAt: 0,
      knownEntryIds: [],
      failedEntries: [
        {
          entryId: 'urn:shelf:doomed',
          href: '/dl/doomed.epub',
          title: 'Doomed Book',
          attempts: MAX_RETRY_ATTEMPTS - 1,
          lastAttemptAt: 0, // far in the past, retry eligible
        },
      ],
    }));
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'Shelf', url: 'https://shelf.example.com/opds', autoDownload: true },
    ];
    // A full first batch of healthy entries pushes the retry item into the second.
    vi.mocked(checkFeedForNewItems).mockResolvedValue(
      Array.from({ length: PERSIST_BATCH_SIZE }, (_, i) => ({
        entryId: `urn:shelf:${i}`,
        title: `Book ${i}`,
        acquisitionHref: `/dl/${i}.epub`,
        mimeType: 'application/epub+zip',
        baseURL: 'https://shelf.example.com/opds',
      })),
    );
    vi.mocked(downloadFile).mockImplementation(async ({ url }) => {
      if (url?.includes('doomed.epub')) throw new Error('still unreachable');
      return { 'content-disposition': '' };
    });

    await syncSubscribedCatalogs(catalogs, appService, []);

    const savedState = vi
      .mocked(saveSubscriptionState)
      .mock.calls.at(-1)![1] as OPDSSubscriptionState;
    // Third strike: permanently skipped, not queued for a fourth attempt.
    expect(savedState.failedEntries.map((fe) => fe.entryId)).not.toContain('urn:shelf:doomed');
    expect(savedState.knownEntryIds).toContain('urn:shelf:doomed');
  });

  // iOS gives a background refresh about 30 seconds, then cuts it off (#9378).
  describe('when the check is cut off', () => {
    const catalog: OPDSCatalog = {
      id: 'cat-1',
      name: 'Shelf',
      url: 'https://shelf.example.com/opds',
      autoDownload: true,
    };
    const item = (id: string): PendingItem => ({
      entryId: `urn:shelf:${id}`,
      title: `Book ${id}`,
      acquisitionHref: `/dl/${id}.epub`,
      mimeType: 'application/epub+zip',
      baseURL: catalog.url,
    });
    const lastState = () =>
      vi.mocked(saveSubscriptionState).mock.calls.at(-1)![1] as OPDSSubscriptionState;

    /** The first download finishes, then time runs out for the others. */
    const cutOffAfterFirst = () => {
      const controller = new AbortController();
      vi.mocked(downloadFile).mockImplementation(async ({ url, signal }) => {
        if (url?.includes('/first.')) return { 'content-disposition': '' };
        controller.abort();
        signal?.throwIfAborted();
        return { 'content-disposition': '' };
      });
      return controller.signal;
    };

    beforeEach(() => {
      vi.mocked(saveSubscriptionState).mockResolvedValue(undefined);
      freshStatePerLoad();
    });
    afterEach(() => {
      vi.mocked(probeAuth).mockResolvedValue(null);
    });

    it('keeps the finished books and uses up no attempt for the others', async () => {
      vi.mocked(checkFeedForNewItems).mockResolvedValue([item('first'), item('b'), item('c')]);
      const onBooksImported = vi.fn(async () => {});

      const result = await syncSubscribedCatalogs(
        [catalog],
        appService,
        [],
        onBooksImported,
        cutOffAfterFirst(),
      );

      expect(result.totalNewBooks).toBe(1);
      expect(onBooksImported).toHaveBeenCalledTimes(1);
      expect(lastState().knownEntryIds).toEqual(['urn:shelf:first']);
      expect(lastState().failedEntries).toEqual([]);
    });

    it('still counts a download that had failed before the time ran out', async () => {
      const signal = cutOffAfterFirst();
      const download = vi.mocked(downloadFile).getMockImplementation()!;
      vi.mocked(downloadFile).mockImplementation(async (params) => {
        if (params.url?.includes('/gone.')) throw new Error('404');
        await Promise.resolve();
        await Promise.resolve();
        return download(params);
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([item('gone'), item('b')]);

      await syncSubscribedCatalogs([catalog], appService, [], undefined, signal);

      expect(lastState().failedEntries.map((fe) => [fe.entryId, fe.attempts])).toEqual([
        ['urn:shelf:gone', 1],
      ]);
    });

    it('cuts off the cover of a finished book too', async () => {
      const signal = cutOffAfterFirst();
      vi.mocked(checkFeedForNewItems).mockResolvedValue([
        { ...item('first'), coverHref: '/covers/first.jpg' },
      ]);

      await syncSubscribedCatalogs([catalog], appService, [], undefined, signal);

      expect(applyOPDSCover).toHaveBeenCalledWith(expect.objectContaining({ signal }));
    });

    it('leaves a failed entry it did not get to as it was', async () => {
      const failed = {
        entryId: 'urn:shelf:retry',
        href: '/dl/retry.epub',
        title: 'Book retry',
        attempts: MAX_RETRY_ATTEMPTS - 1,
        lastAttemptAt: 0,
      };
      vi.mocked(loadSubscriptionState).mockImplementation(async (_appService, catalogId) => ({
        catalogId,
        lastCheckedAt: 0,
        knownEntryIds: [],
        failedEntries: [failed],
      }));
      vi.mocked(checkFeedForNewItems).mockResolvedValue([item('first')]);

      await syncSubscribedCatalogs([catalog], appService, [], undefined, cutOffAfterFirst());

      expect(lastState().knownEntryIds).toEqual(['urn:shelf:first']);
      expect(lastState().failedEntries).toEqual([failed]);
    });

    it.each(['book', 'cover'])('is not held up by a sign-in probe for a %s', async (what) => {
      vi.mocked(downloadFile).mockResolvedValue({ 'content-disposition': '' });
      const controller = new AbortController();
      // The server answers for the first book only.
      vi.mocked(probeAuth).mockImplementation(async (url, ...args) => {
        if (!url.includes(what === 'book' ? '/b.' : '/covers/')) return null;
        const signal = args[5];
        return new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('Request cancelled')));
        });
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue(
        what === 'book'
          ? [item('first'), item('b')]
          : [{ ...item('first'), coverHref: '/covers/first.jpg' }],
      );
      if (what === 'cover') {
        const { applyOPDSCover: real } =
          await vi.importActual<typeof import('@/services/opds/cover')>('@/services/opds/cover');
        vi.mocked(applyOPDSCover).mockImplementationOnce(real);
      }

      const check = syncSubscribedCatalogs(
        [{ ...catalog, username: 'user', password: 'pass' }],
        appService,
        [],
        undefined,
        controller.signal,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      controller.abort();
      const heldUp = new Promise((resolve) => setTimeout(resolve, 500, 'held up'));

      expect(await Promise.race([check, heldUp])).toMatchObject({ totalNewBooks: 1 });
      expect(lastState().knownEntryIds).toEqual(['urn:shelf:first']);
    });

    it('starts no further batch or catalog', async () => {
      vi.mocked(checkFeedForNewItems).mockResolvedValue([
        item('first'),
        ...Array.from({ length: PERSIST_BATCH_SIZE * 2 }, (_, i) => item(`${i}`)),
      ]);

      await syncSubscribedCatalogs(
        [catalog, { ...catalog, id: 'cat-2' }],
        appService,
        [],
        undefined,
        cutOffAfterFirst(),
      );

      expect(checkFeedForNewItems).toHaveBeenCalledTimes(1);
      expect(saveSubscriptionState).toHaveBeenCalledTimes(1);
    });
  });

  // Auto-download imports a BookOrbit entry the same way the catalog's
  // download button does, so it pairs the narration the same way (#8684).
  it('pairs the BookOrbit audiobook of an auto-downloaded entry', async () => {
    freshStatePerLoad();
    vi.mocked(downloadFile).mockResolvedValue({ 'content-disposition': '' });
    const audioHref = 'https://bo.example.com/api/v1/opds/42/download?fileId=2';
    vi.mocked(checkFeedForNewItems).mockResolvedValue([
      {
        entryId: 'urn:bo:42',
        title: 'Paired Novel',
        acquisitionHref: '/api/v1/opds/42/download?fileId=1',
        audioHrefs: [audioHref],
        mimeType: 'application/epub+zip',
        baseURL: 'https://bo.example.com/opds',
      },
    ]);
    const catalogs: OPDSCatalog[] = [
      { id: 'cat-1', name: 'BookOrbit', url: 'https://bo.example.com/opds', autoDownload: true },
    ];

    const result = await syncSubscribedCatalogs(catalogs, appService, []);

    expect(result.totalNewBooks).toBe(1);
    expect(autoPairBookOrbitFromOPDS).toHaveBeenCalledWith(
      expect.objectContaining({ hash: 'abc123' }),
      [audioHref],
      appService,
      expect.anything(),
    );
  });

  describe('updated entries (#8864)', () => {
    const catalogs: OPDSCatalog[] = [
      {
        id: 'cat-1',
        name: 'Shelf',
        url: 'https://shelf.example.com/opds',
        autoDownload: true,
        redownloadUpdated: true,
      },
    ];
    const novel: PendingItem = {
      entryId: 'urn:uuid:novel',
      title: 'Web Novel',
      acquisitionHref: '/opds/download/7/epub/',
      mimeType: 'application/epub+zip',
      updated: '2026-12-17T10:00:00+00:00',
      baseURL: 'https://shelf.example.com/opds',
    };
    const lastSaved = () =>
      vi.mocked(saveSubscriptionState).mock.calls.at(-1)![1] as OPDSSubscriptionState;

    beforeEach(() => {
      vi.mocked(downloadFile).mockResolvedValue({ 'content-disposition': '' });
    });

    it('records the <updated> date of each downloaded entry', async () => {
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(lastSaved().entryUpdated).toEqual({ 'urn:uuid:novel': novel.updated });
    });

    // The server keeps the entry id and the download URL when the book
    // changes, so the identity gate would map the update to the old copy.
    it('downloads a known entry again past the identity gate', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({ hash: 'old' } as never);

      const result = await syncSubscribedCatalogs(catalogs, appService, []);

      expect(downloadFile).toHaveBeenCalledTimes(1);
      expect(result.totalNewBooks).toBe(1);
      expect(lastSaved().knownEntryIds).toEqual(['urn:uuid:novel']);
      expect(lastSaved().entryUpdated).toEqual({ 'urn:uuid:novel': novel.updated });
    });

    it('leaves a book deleted from the library deleted when its entry is updated', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({
        hash: 'old',
        deletedAt: 1,
      } as never);

      const result = await syncSubscribedCatalogs(catalogs, appService, []);

      expect(findBookByOPDSSources).toHaveBeenCalledWith(
        appService,
        expect.objectContaining({ includeDeleted: true }),
      );
      expect(downloadFile).not.toHaveBeenCalled();
      expect(result.totalNewBooks).toBe(0);
      // Recorded, so the next sync doesn't look it up again.
      expect(lastSaved().entryUpdated).toEqual({ 'urn:uuid:novel': novel.updated });
    });

    // The URL changed, or its mapping was never saved: nothing says the
    // reader deleted it, so download it and let the import match the book.
    it('downloads an update whose source maps to no book', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce(null);

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(downloadFile).toHaveBeenCalledTimes(1);
      expect(lastSaved().entryUpdated).toEqual({ 'urn:uuid:novel': novel.updated });
    });

    // An import over a book retires its old hash (#6703). If saving the new
    // mapping failed, the source still names the retired hash.
    it('downloads an update whose source maps to a hash an earlier update retired', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({
        hash: 'old',
        metaHash: 'novel-meta',
        deletedAt: 1,
      } as never);
      const library = [{ hash: 'new', metaHash: 'novel-meta' } as Book];

      await syncSubscribedCatalogs(catalogs, appService, library);

      expect(downloadFile).toHaveBeenCalledTimes(1);
    });

    // Without the lookup a deleted book can't be told from a live one, and
    // importing over a deleted book brings it back.
    it('retries an update later when the source lookup fails', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(findBookByOPDSSources).mockRejectedValueOnce(new Error('database is locked'));

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(downloadFile).not.toHaveBeenCalled();
      expect(lastSaved().failedEntries).toMatchObject([
        { entryId: 'urn:uuid:novel', attempts: 1, updated: novel.updated },
      ]);
      expect(lastSaved().entryUpdated).toEqual({
        'urn:uuid:novel': '2026-12-10T10:00:00+00:00',
      });
    });

    // A PDF's metaHash is salted with its import filename: under a fresh
    // random name the update would import as a second book.
    it('imports an updated PDF under the name the book was imported with', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([
        { ...novel, acquisitionHref: '/opds/download/7/pdf/', mimeType: 'application/pdf' },
      ]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({
        hash: 'old',
        format: 'PDF',
        originalFilename: 'k3j9x2.pdf',
      } as never);

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(appService.importBook).toHaveBeenCalledWith(
        expect.stringMatching(/^\/cache\/[^/]+\/k3j9x2\.pdf$/),
        [],
      );
    });

    // Downloads run in parallel: two updates under one name would write the
    // same cache file, and one could import the other's bytes.
    it('stages downloads that share a name in folders of their own', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel', 'urn:uuid:sequel'],
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([
        novel,
        { ...novel, entryId: 'urn:uuid:sequel', acquisitionHref: '/opds/download/9/epub/' },
      ]);
      const book = { hash: 'old', originalFilename: 'book.pdf' } as never;
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce(book).mockResolvedValueOnce(book);

      await syncSubscribedCatalogs(catalogs, appService, []);

      const paths = vi.mocked(appService.importBook).mock.calls.map(([path]) => path as string);
      expect(paths).toHaveLength(2);
      expect(paths.every((path) => path.endsWith('/book.pdf'))).toBe(true);
      expect(new Set(paths).size).toBe(2);
    });

    it('gives up on an update revision after the last retry', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [
          {
            entryId: 'urn:uuid:novel',
            href: novel.acquisitionHref,
            baseURL: novel.baseURL,
            title: novel.title,
            updated: novel.updated,
            attempts: MAX_RETRY_ATTEMPTS - 1,
            lastAttemptAt: 0,
          },
        ],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({ hash: 'old' } as never);
      vi.mocked(downloadFile).mockRejectedValueOnce(new Error('404 Not Found'));

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(lastSaved().failedEntries).toEqual([]);
      // Discovery would otherwise offer this revision again, and the retry
      // count would start over.
      expect(lastSaved().entryUpdated).toEqual({ 'urn:uuid:novel': novel.updated });
    });

    it('retries a failed update past the identity gate and records its date', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00+00:00' },
        failedEntries: [
          {
            entryId: 'urn:uuid:novel',
            href: novel.acquisitionHref,
            baseURL: novel.baseURL,
            title: novel.title,
            updated: novel.updated,
            attempts: 1,
            lastAttemptAt: 0,
          },
        ],
      });
      // Gone from the crawled pages: only the failure brings it back.
      vi.mocked(checkFeedForNewItems).mockResolvedValue([]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({ hash: 'old' } as never);

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(downloadFile).toHaveBeenCalledTimes(1);
      expect(lastSaved().failedEntries).toEqual([]);
      expect(lastSaved().entryUpdated).toEqual({ 'urn:uuid:novel': novel.updated });
    });

    it('keeps the <updated> date of a failed download for its retry', async () => {
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(downloadFile).mockRejectedValueOnce(new Error('502 Bad Gateway'));

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(lastSaved().failedEntries[0]).toMatchObject({
        entryId: 'urn:uuid:novel',
        updated: novel.updated,
      });
      expect(lastSaved().entryUpdated ?? {}).toEqual({});
    });

    // A retry carries no MIME type, and a URL like /download/123 no
    // extension: the download is saved under the bare id, where a staging
    // folder of the same name can't be made.
    it('stages a named download apart from a download saved without an extension', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: [],
        failedEntries: [
          {
            entryId: novel.entryId,
            href: '/download/123',
            title: novel.title,
            attempts: 1,
            lastAttemptAt: 0,
          },
        ],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([]);
      vi.mocked(probeFilename).mockResolvedValueOnce('book.epub');

      await syncSubscribedCatalogs(catalogs, appService, []);

      const { dst } = vi.mocked(downloadFile).mock.calls[0]![0];
      const [dir] = vi.mocked(appService.createDir).mock.calls[0]!;
      expect(`/cache/${dir}`).not.toBe(dst);
      expect(appService.importBook).toHaveBeenCalledWith(`/cache/${dir}/book.epub`, []);
    });

    it('marks a failed update as an update', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel'],
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(findBookByOPDSSources).mockResolvedValueOnce({ hash: 'old' } as never);
      vi.mocked(downloadFile).mockRejectedValueOnce(new Error('502 Bad Gateway'));

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(lastSaved().failedEntries).toMatchObject([{ entryId: novel.entryId, update: true }]);
    });

    // knownEntryIds is bounded: a failed update can drop out of it, and then
    // the feed lists it as a new entry. It is still an update to a book the
    // reader may have deleted.
    it('keeps a failed update an update after its id is pruned from knownEntryIds', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: [],
        failedEntries: [
          {
            entryId: novel.entryId,
            href: novel.acquisitionHref,
            title: novel.title,
            updated: novel.updated,
            update: true,
            attempts: 1,
            lastAttemptAt: 0,
          },
        ],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      // As the source map does: a deleted book only when asked for one.
      vi.mocked(findBookByOPDSSources).mockImplementationOnce(async (_service, input) =>
        input.includeDeleted ? ({ hash: 'old', deletedAt: 1 } as never) : null,
      );

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(downloadFile).not.toHaveBeenCalled();
    });

    it('drops failed updates when the option is off, and still retries new entries', async () => {
      const failure = (entryId: string, href: string) => ({
        entryId,
        href,
        title: entryId,
        attempts: 1,
        lastAttemptAt: 0,
      });
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:novel', 'urn:uuid:other'],
        failedEntries: [
          failure('urn:uuid:novel', '/opds/download/7/epub/'),
          { ...failure('urn:uuid:other', '/opds/download/8/epub/'), update: true },
          failure('urn:uuid:fresh', '/opds/download/9/epub/'),
        ],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([]);

      await syncSubscribedCatalogs(
        [{ ...catalogs[0]!, redownloadUpdated: undefined }],
        appService,
        [],
      );

      expect(downloadFile).toHaveBeenCalledTimes(1);
      expect(vi.mocked(downloadFile).mock.calls[0]![0].url).toContain('/opds/download/9/epub/');
      expect(lastSaved().failedEntries).toEqual([]);
    });

    // Dropping the failure must not make the entry new: with its id pruned
    // from knownEntryIds, discovery would list it as a new entry and skip
    // the deleted-book check.
    it('keeps a dropped failed update known when the option is off', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: [],
        failedEntries: [
          {
            entryId: novel.entryId,
            href: novel.acquisitionHref,
            title: novel.title,
            update: true,
            attempts: 1,
            lastAttemptAt: 0,
          },
        ],
      });
      let knownAtDiscovery: string[] = [];
      vi.mocked(checkFeedForNewItems).mockImplementationOnce(async (_catalog, state) => {
        knownAtDiscovery = [...state.knownEntryIds];
        return [];
      });

      await syncSubscribedCatalogs(
        [{ ...catalogs[0]!, redownloadUpdated: undefined }],
        appService,
        [],
      );

      expect(knownAtDiscovery).toEqual([novel.entryId]);
      expect(lastSaved().knownEntryIds).toEqual([novel.entryId]);
      expect(lastSaved().failedEntries).toEqual([]);
    });

    it('forgets the date of an entry pruned from knownEntryIds', async () => {
      vi.mocked(loadSubscriptionState).mockResolvedValueOnce({
        catalogId: 'cat-1',
        lastCheckedAt: 0,
        knownEntryIds: ['urn:uuid:oldest'],
        entryUpdated: { 'urn:uuid:oldest': '2026-01-01T00:00:00Z' },
        failedEntries: [],
      });
      vi.mocked(checkFeedForNewItems).mockResolvedValue([novel]);
      vi.mocked(pruneKnownEntryIds).mockImplementationOnce((ids: string[]) => ids.slice(1));

      await syncSubscribedCatalogs(catalogs, appService, []);

      expect(lastSaved().knownEntryIds).toEqual(['urn:uuid:novel']);
      expect(lastSaved().entryUpdated).toEqual({ 'urn:uuid:novel': novel.updated });
    });
  });
});
