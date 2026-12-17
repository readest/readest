// @vitest-environment happy-dom
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { useSettingsStore } from '@/store/settingsStore';
import { setCachedUserPlan } from '@/services/sync/cloudSyncProvider';
import { useLibraryStore } from '@/store/libraryStore';
import { useFileSyncStore } from '@/store/fileSyncStore';
import type { SystemSettings } from '@/types/settings';

/** A complete SyncLibraryResult shape; the pass merges every reporting field. */
const syncResult = (over: Record<string, unknown> = {}) => ({
  booksSynced: 0,
  failures: 0,
  failedBooks: [],
  indexPushFailed: false,
  ...over,
});

const syncLibrary = vi.fn().mockResolvedValue(syncResult());
const pushBookFile = vi.fn().mockResolvedValue({ uploaded: true });
const pushBookCover = vi.fn().mockResolvedValue({ uploaded: true });
const downloadBookFile = vi.fn().mockResolvedValue(true);

const { syncFonts, downloadFont } = vi.hoisted(() => ({
  syncFonts: vi.fn(async () => {}),
  downloadFont: vi.fn(async () => true),
}));
vi.mock('@/services/sync/file/fonts', () => ({ syncFonts, downloadFont }));

vi.mock('@/services/sync/file/providerRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/sync/file/providerRegistry')>();
  return {
    ...actual,
    createFileSyncProvider: vi.fn(async () => ({}) as never),
  };
});

vi.mock('@/services/sync/file/appLocalStore', () => ({
  createAppLocalStore: vi.fn(() => ({}) as never),
}));

vi.mock('@/services/sync/file/engine', () => ({
  FileSyncEngine: vi.fn(function (this: Record<string, unknown>) {
    this['syncLibrary'] = syncLibrary;
    this['pushBookFile'] = pushBookFile;
    this['pushBookCover'] = pushBookCover;
    this['downloadBookFile'] = downloadBookFile;
  }),
}));

// Defaults keep `canBackendRun('gdrive')` true (non-web), so the existing pass
// tests still run gdrive; the getReadyFileSyncBackends block toggles them.
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isWebAppPlatform: vi.fn(() => false),
}));
vi.mock('@/services/sync/providers/gdrive/auth/webTokenStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/providers/gdrive/auth/webTokenStore')>()),
  hasValidWebDriveToken: vi.fn(() => false),
}));
vi.mock('@/services/sync/providers/dropbox/webAuthCodeFlow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/providers/dropbox/webAuthCodeFlow')>()),
  hasValidWebDropboxToken: vi.fn(() => false),
}));
vi.mock('@/services/sync/providers/onedrive/webAuthCodeFlow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/providers/onedrive/webAuthCodeFlow')>()),
  hasValidWebOneDriveToken: vi.fn(() => false),
}));
// jsdom is neither an iOS nor a macOS Tauri app, so the real gate would say
// false anyway; the mock makes the platform dependency explicit and togglable.
vi.mock('@/services/sync/providers/icloud/buildICloudProvider', () => ({
  isICloudSupportedPlatform: vi.fn(() => false),
  buildICloudProvider: vi.fn(async () => null),
}));

import { readFlowState } from '@/services/sync/dataFlow/log';
import { isWebAppPlatform } from '@/services/environment';
import { hasValidWebDriveToken } from '@/services/sync/providers/gdrive/auth/webTokenStore';
import { hasValidWebDropboxToken } from '@/services/sync/providers/dropbox/webAuthCodeFlow';
import { hasValidWebOneDriveToken } from '@/services/sync/providers/onedrive/webAuthCodeFlow';
import {
  canBackendRun,
  getReadyFileSyncBackends,
  runFileBookDownload,
  runFileBookUpload,
  runFileFontDownload,
  runFileLibrarySyncPass,
} from '@/services/sync/file/runLibrarySync';
import { useCustomFontStore } from '@/store/customFontStore';
import { createFileSyncProvider } from '@/services/sync/file/providerRegistry';
import type { Book } from '@/types/book';
import type { CustomFont } from '@/styles/fonts';

const makeBook = (hash: string): Book => ({
  hash,
  format: 'EPUB',
  title: `Book ${hash}`,
  sourceTitle: `Book ${hash}`,
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
});

const translationFn = (key: string, params?: Record<string, string | number>) => {
  if (params) {
    return Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{{${k}}}`, String(v)), key);
  }
  return key;
};

const envConfig = {
  getAppService: vi.fn(async () => ({ saveSettings: vi.fn() }) as never),
} as never;

const multiProviderSettings = {
  version: 1,
  readestCloud: { enabled: false },
  webdav: {
    enabled: true,
    serverUrl: 'https://dav',
    username: 'u',
    password: 'p',
    rootPath: '/',
    syncBooks: true,
  },
  googleDrive: { enabled: true, syncBooks: true },
} as unknown as SystemSettings;

describe('runFileLibrarySyncPass', () => {
  test.each([
    { failures: 1 },
    { indexPushFailed: true },
  ])('does not record partial sync as successful: %j', async (failure) => {
    syncLibrary.mockResolvedValueOnce(syncResult(failure));
    await runFileLibrarySyncPass(envConfig, translationFn);
    expect(useSettingsStore.getState().settings.webdav?.lastSyncedAt).toBeUndefined();
    expect(useFileSyncStore.getState().lastErrorByKind.webdav).toBeTruthy();
  });

  beforeEach(() => {
    syncLibrary.mockReset().mockResolvedValue(syncResult({ booksSynced: 1 }));
    syncFonts.mockClear();
    useSettingsStore.getState().setSettings(multiProviderSettings);
    useLibraryStore.setState({ library: [makeBook('h1')], libraryLoaded: true });
    useFileSyncStore.setState({ byKind: {}, activeKind: null, lastErrorByKind: {} });
    setCachedUserPlan('pro');
  });

  test('runs every enabled backend in a fixed order and sums the result', async () => {
    const result = await runFileLibrarySyncPass(envConfig, translationFn);
    expect(syncLibrary).toHaveBeenCalledTimes(2);
    expect(result?.booksSynced).toBe(2);
  });

  test('aggregates failures across backends instead of keeping only the last (#5900)', async () => {
    // A spread of the LAST result silently replaced the earlier backends'
    // failure counts, so a pass where the first mirror failed every book and
    // the second succeeded reported a clean run.
    syncLibrary
      .mockReset()
      .mockResolvedValueOnce(
        syncResult({
          booksSynced: 1,
          failures: 3,
          failedBooks: [{ hash: 'h1', title: 'A', reason: 'no source', phase: 'upload-file' }],
          indexPushFailed: true,
        }),
      )
      .mockResolvedValueOnce(syncResult({ booksSynced: 1 }));

    const result = await runFileLibrarySyncPass(envConfig, translationFn);

    expect(result?.booksSynced).toBe(2);
    expect(result?.failures).toBe(3);
    expect(result?.failedBooks).toHaveLength(1);
    expect(result?.indexPushFailed).toBe(true);
  });

  test('holds the mutex for the whole pass', async () => {
    let lockedDuringPass: boolean | null = null;
    syncLibrary.mockImplementation(async () => {
      // A racing auto-sync must be refused while the pass is mid-flight.
      lockedDuringPass = useFileSyncStore.getState().beginSync('s3', 'Syncing…') === false;
      return syncResult({ booksSynced: 1 });
    });
    await runFileLibrarySyncPass(envConfig, translationFn);
    expect(lockedDuringPass).toBe(true);
    // ...and the lock is free again afterwards.
    expect(useFileSyncStore.getState().activeKind).toBeNull();
  });

  // The check above only observes the lock from inside a backend's own
  // syncLibrary call, which is always mid-acquisition by construction — it
  // cannot see a release-then-reacquire between backends, because releasing
  // and reacquiring back to back has no `await` between them for anything
  // else to run in. Subscribing to the store directly records every
  // transition `set()` produces (beginSync/switchSync/endSync each call it
  // once), so a hand-off that dips through `null` becomes visible even
  // though nothing outside the store could ever race into that instant.
  test('hands the lock directly from one backend to the next, never through a released state', async () => {
    const activeKindHistory: (string | null)[] = [];
    const unsubscribe = useFileSyncStore.subscribe((state) => {
      activeKindHistory.push(state.activeKind);
    });
    await runFileLibrarySyncPass(envConfig, translationFn);
    unsubscribe();
    // The final entry is the pass's own closing endSync; every transition
    // before it must already hold some backend's lock.
    expect(activeKindHistory.slice(0, -1)).not.toContain(null);
  });

  test('a failing backend does not stop the others', async () => {
    syncLibrary
      .mockRejectedValueOnce(new Error('token expired'))
      .mockResolvedValueOnce(syncResult({ booksSynced: 3 }));

    const result = await runFileLibrarySyncPass(envConfig, translationFn);

    expect(syncLibrary).toHaveBeenCalledTimes(2);
    expect(result?.booksSynced).toBe(3);
    expect(useFileSyncStore.getState().lastErrorByKind.webdav).toBe('token expired');
    expect(useFileSyncStore.getState().lastErrorByKind.gdrive).toBeNull();
  });

  test('syncs custom fonts on every backend after its library pass (#7793)', async () => {
    await runFileLibrarySyncPass(envConfig, translationFn);
    expect(syncFonts).toHaveBeenCalledTimes(2);
    expect(syncFonts.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      'silent',
      'silent',
    ]);
  });

  test('a failed font pass leaves the library result alone', async () => {
    syncFonts.mockRejectedValueOnce(new Error('font upload failed'));
    const result = await runFileLibrarySyncPass(envConfig, translationFn);
    expect(result?.booksSynced).toBe(2);
    expect(useFileSyncStore.getState().lastErrorByKind.webdav).toBeNull();
  });

  test('skips custom font sync on a backend whose syncFonts is false', async () => {
    useSettingsStore.getState().setSettings({
      ...multiProviderSettings,
      webdav: { ...multiProviderSettings.webdav, syncFonts: false },
    } as SystemSettings);
    await runFileLibrarySyncPass(envConfig, translationFn);
    expect(syncFonts).toHaveBeenCalledTimes(1);
  });

  test('returns null when every backend fails', async () => {
    syncLibrary.mockRejectedValue(new Error('offline'));
    expect(await runFileLibrarySyncPass(envConfig, translationFn)).toBeNull();
    expect(useFileSyncStore.getState().activeKind).toBeNull();
  });

  test('does nothing when no backend is enabled', async () => {
    useSettingsStore.getState().setSettings({ version: 1 } as SystemSettings);
    expect(await runFileLibrarySyncPass(envConfig, translationFn)).toBeNull();
    expect(syncLibrary).not.toHaveBeenCalled();
  });

  test('skips when the library has not loaded (would push an empty index)', async () => {
    useLibraryStore.setState({ libraryLoaded: false });
    expect(await runFileLibrarySyncPass(envConfig, translationFn)).toBeNull();
    expect(syncLibrary).not.toHaveBeenCalled();
  });

  test('skips when another backend holds the library-sync mutex', async () => {
    useFileSyncStore.getState().beginSync('s3', 'busy');
    expect(await runFileLibrarySyncPass(envConfig, translationFn)).toBeNull();
    expect(syncLibrary).not.toHaveBeenCalled();
  });
});

describe('runFileBookUpload', () => {
  beforeEach(() => {
    pushBookFile.mockReset().mockResolvedValue({ uploaded: true });
    pushBookCover.mockReset().mockResolvedValue({ uploaded: true });
    useSettingsStore.getState().setSettings(multiProviderSettings);
    setCachedUserPlan('pro');
  });

  test('pushes the book to every enabled backend', async () => {
    expect(await runFileBookUpload(envConfig, makeBook('h1'))).toBe(true);
    expect(pushBookFile).toHaveBeenCalledTimes(2);
  });

  test('succeeds when at least one backend takes the book', async () => {
    pushBookFile
      .mockRejectedValueOnce(new Error('drive is down'))
      .mockResolvedValueOnce({ uploaded: true });
    expect(await runFileBookUpload(envConfig, makeBook('h1'))).toBe(true);
  });

  test('fails when no backend takes the book', async () => {
    pushBookFile.mockRejectedValue(new Error('offline'));
    expect(await runFileBookUpload(envConfig, makeBook('h1'))).toBe(false);
  });

  test('treats an already-mirrored file as success', async () => {
    pushBookFile
      .mockResolvedValueOnce({ uploaded: false, reason: 'remote-matches' })
      .mockResolvedValueOnce({ uploaded: false, reason: 'no-source' });
    expect(await runFileBookUpload(envConfig, makeBook('h1'))).toBe(true);
  });
});

describe('runFileBookDownload', () => {
  beforeEach(() => {
    downloadBookFile.mockReset();
    useSettingsStore.getState().setSettings(multiProviderSettings);
    setCachedUserPlan('pro');
  });

  test('stops at the first backend that has the file', async () => {
    downloadBookFile.mockResolvedValueOnce(true);
    expect(await runFileBookDownload(envConfig, makeBook('h1'))).toBe(true);
    expect(downloadBookFile).toHaveBeenCalledTimes(1);
  });

  test('falls through to the next backend when the first does not have it', async () => {
    downloadBookFile.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await runFileBookDownload(envConfig, makeBook('h1'))).toBe(true);
    expect(downloadBookFile).toHaveBeenCalledTimes(2);
  });

  test('stamps downloadedAt and coverDownloadedAt on success', async () => {
    downloadBookFile.mockResolvedValueOnce(true);
    const book = makeBook('h1');
    expect(await runFileBookDownload(envConfig, book)).toBe(true);
    expect(book.downloadedAt).toBeTruthy();
    expect(book.coverDownloadedAt).toBeTruthy();
  });
});

describe('runFileFontDownload', () => {
  const activateFontByContentId = vi.fn(async () => {});
  const font = {
    id: 'b1',
    name: 'Inter Regular',
    contentId: 'c1',
    bundleDir: 'b1',
    path: 'b1/Inter-Regular.ttf',
    unavailable: true,
  } as CustomFont;

  beforeEach(() => {
    downloadFont.mockReset();
    activateFontByContentId.mockClear();
    useCustomFontStore.setState({ activateFontByContentId });
    useSettingsStore.getState().setSettings(multiProviderSettings);
    setCachedUserPlan('pro');
  });

  test('downloads from the first backend holding the font, then mounts it', async () => {
    downloadFont.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await runFileFontDownload(envConfig, font)).toBe(true);
    expect(downloadFont).toHaveBeenCalledTimes(2);
    expect(activateFontByContentId).toHaveBeenCalledWith(envConfig, 'c1');
  });

  test('fails when no backend holds the font', async () => {
    downloadFont.mockResolvedValue(false);
    expect(await runFileFontDownload(envConfig, font)).toBe(false);
    expect(activateFontByContentId).not.toHaveBeenCalled();
  });

  test('skips backends whose syncFonts is false', async () => {
    useSettingsStore.getState().setSettings({
      ...multiProviderSettings,
      webdav: { ...multiProviderSettings.webdav, syncFonts: false },
    } as SystemSettings);
    downloadFont.mockResolvedValueOnce(true);
    expect(await runFileFontDownload(envConfig, font)).toBe(true);
    expect(downloadFont).toHaveBeenCalledTimes(1);
    expect(activateFontByContentId).toHaveBeenCalledWith(envConfig, 'c1');
  });

  test('returns false when every enabled backend has syncFonts set to false', async () => {
    useSettingsStore.getState().setSettings({
      ...multiProviderSettings,
      webdav: { ...multiProviderSettings.webdav, syncFonts: false },
      googleDrive: { ...multiProviderSettings.googleDrive, syncFonts: false },
    } as SystemSettings);
    expect(await runFileFontDownload(envConfig, font)).toBe(false);
    expect(downloadFont).not.toHaveBeenCalled();
    expect(activateFontByContentId).not.toHaveBeenCalled();
  });

  test('with syncFontsOff, tries only the backends whose syncFonts is false (#7965)', async () => {
    useSettingsStore.getState().setSettings({
      ...multiProviderSettings,
      webdav: { ...multiProviderSettings.webdav, syncFonts: false },
    } as SystemSettings);
    vi.mocked(createFileSyncProvider).mockClear();
    downloadFont.mockResolvedValue(true);
    expect(await runFileFontDownload(envConfig, font, true)).toBe(true);
    expect(vi.mocked(createFileSyncProvider).mock.calls.map(([kind]) => kind)).toEqual(['webdav']);
    expect(activateFontByContentId).toHaveBeenCalledWith(envConfig, 'c1');
  });
});

describe('getReadyFileSyncBackends', () => {
  const settings = {
    version: 1,
    webdav: {
      enabled: true,
      serverUrl: 'https://dav',
      username: 'u',
      password: 'p',
      rootPath: '/',
    },
    googleDrive: { enabled: true },
  } as unknown as SystemSettings;

  beforeEach(() => {
    vi.mocked(isWebAppPlatform).mockReturnValue(true);
    vi.mocked(hasValidWebDriveToken).mockReturnValue(true);
    setCachedUserPlan('pro');
  });

  test('includes gdrive when the web token is valid', () => {
    expect(getReadyFileSyncBackends(settings)).toEqual(['webdav', 'gdrive']);
  });

  test('drops gdrive when the web token is gone (canBackendRun false)', () => {
    vi.mocked(hasValidWebDriveToken).mockReturnValue(false);
    expect(canBackendRun('gdrive')).toBe(false);
    expect(canBackendRun('webdav')).toBe(true);
    expect(getReadyFileSyncBackends(settings)).toEqual(['webdav']);
  });

  test('drops web Dropbox while its sessionStorage token is gone, like Drive', () => {
    const withDropbox = { ...settings, dropbox: { enabled: true } } as SystemSettings;
    vi.mocked(hasValidWebDropboxToken).mockReturnValue(false);
    expect(canBackendRun('dropbox')).toBe(false);
    expect(getReadyFileSyncBackends(withDropbox)).toEqual(['webdav', 'gdrive']);
    vi.mocked(hasValidWebDropboxToken).mockReturnValue(true);
    expect(getReadyFileSyncBackends(withDropbox)).toEqual(['webdav', 'gdrive', 'dropbox']);
  });

  test('drops web OneDrive while its sessionStorage token is gone, like Drive', () => {
    const withOneDrive = { ...settings, onedrive: { enabled: true } } as SystemSettings;
    vi.mocked(hasValidWebOneDriveToken).mockReturnValue(false);
    expect(canBackendRun('onedrive')).toBe(false);
    expect(getReadyFileSyncBackends(withOneDrive)).toEqual(['webdav', 'gdrive']);
    vi.mocked(hasValidWebOneDriveToken).mockReturnValue(true);
    expect(getReadyFileSyncBackends(withOneDrive)).toEqual(['webdav', 'gdrive', 'onedrive']);
  });

  test('native (non-web) keeps gdrive regardless of the web token', () => {
    vi.mocked(isWebAppPlatform).mockReturnValue(false);
    vi.mocked(hasValidWebDriveToken).mockReturnValue(false);
    expect(getReadyFileSyncBackends(settings)).toEqual(['webdav', 'gdrive']);
  });

  test('excludes everything when the plan gate pauses third-party sync', () => {
    setCachedUserPlan('free');
    expect(getReadyFileSyncBackends(settings)).toEqual([]);
  });

  test('rules icloud out off Apple platforms (canBackendRun false)', () => {
    expect(canBackendRun('icloud')).toBe(false);
  });
});

describe('runFileLibrarySyncPass data flow', () => {
  const enableWebdav = () => {
    setCachedUserPlan('pro');
    useSettingsStore.getState().setSettings({
      webdav: { enabled: true, serverUrl: 'https://dav', syncBooks: true },
    } as unknown as SystemSettings);
    useLibraryStore.setState({ library: [], libraryLoaded: true });
    useFileSyncStore.setState({ byKind: {}, activeKind: null, lastErrorByKind: {} });
    syncLibrary.mockReset().mockResolvedValue(syncResult());
  };

  beforeEach(() => localStorage.clear());

  test('reports what the pass moved each way', async () => {
    enableWebdav();
    syncLibrary.mockResolvedValueOnce(
      syncResult({ configsUploaded: 2, configsDownloaded: 3, filesUploaded: 1, booksAdded: 4 }),
    );

    await runFileLibrarySyncPass(envConfig, translationFn);

    const { totals } = readFlowState();
    expect(totals['webdav:push:progress']?.count).toBe(2);
    expect(totals['webdav:pull:progress']?.count).toBe(3);
    expect(totals['webdav:push:books']?.count).toBe(1);
    // Books added to the shelf are metadata: their files aren't downloaded.
    expect(totals['webdav:pull:books']?.count).toBe(0);
  });

  test('reports a pass that failed', async () => {
    enableWebdav();
    syncLibrary.mockRejectedValueOnce(new Error('401 Unauthorized'));

    await runFileLibrarySyncPass(envConfig, translationFn);

    expect(readFlowState().entries[0]).toMatchObject({
      connector: 'webdav',
      error: '401 Unauthorized',
    });
  });

  test('reports books that failed inside a pass', async () => {
    enableWebdav();
    syncLibrary.mockResolvedValueOnce(
      syncResult({
        failures: 1,
        failedBooks: [{ hash: 'a', title: 'Dune', reason: 'quota exceeded' }],
      }),
    );

    await runFileLibrarySyncPass(envConfig, translationFn);

    expect(readFlowState().entries[0]).toMatchObject({
      connector: 'webdav',
      bookTitle: 'Dune',
      error: 'quota exceeded',
    });
  });

  test('counts an explicit upload of a book file', async () => {
    enableWebdav();
    pushBookFile.mockResolvedValueOnce({ uploaded: true });

    await runFileBookUpload(envConfig, makeBook('h1'));

    expect(readFlowState().entries[0]).toMatchObject({
      connector: 'webdav',
      direction: 'push',
      kind: 'books',
      count: 1,
      bookTitle: 'Book h1',
    });
  });

  test('counts a downloaded book file under the backend that served it', async () => {
    enableWebdav();
    downloadBookFile.mockResolvedValueOnce(true);

    await runFileBookDownload(envConfig, makeBook('h1'));

    expect(readFlowState().entries[0]).toMatchObject({
      connector: 'webdav',
      direction: 'pull',
      kind: 'books',
      count: 1,
    });
  });

  test('records a failed download', async () => {
    enableWebdav();
    downloadBookFile.mockRejectedValueOnce(new Error('404'));

    await runFileBookDownload(envConfig, makeBook('h1'));

    expect(readFlowState().entries[0]).toMatchObject({ connector: 'webdav', error: '404' });
  });

  test('does not count a file the backend already had', async () => {
    enableWebdav();
    pushBookFile.mockResolvedValueOnce({ uploaded: false, reason: 'remote-matches' });

    await runFileBookUpload(envConfig, makeBook('h1'));

    expect(readFlowState().entries).toEqual([]);
  });
});
