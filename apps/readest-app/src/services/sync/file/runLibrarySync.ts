import { v4 as uuidv4 } from 'uuid';
import { formatSyncFailure } from './syncResult';

import type { Book } from '@/types/book';
import { recordFlow } from '@/services/sync/dataFlow/log';
import type { FlowDirection, FlowKind } from '@/services/sync/dataFlow/types';
import type { EnvConfigType } from '@/services/environment';
import type { ProgressHandler } from '@/utils/transfer';
import type { TranslationFunc } from '@/hooks/useTranslation';
import type { SystemSettings } from '@/types/settings';
import type { UserPlan } from '@/types/quota';
import type { CustomFont } from '@/styles/fonts';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useFileSyncStore } from '@/store/fileSyncStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { isWebAppPlatform } from '@/services/environment';
import { hasValidWebDriveToken } from '@/services/sync/providers/gdrive/auth/webTokenStore';
import { hasValidWebDropboxToken } from '@/services/sync/providers/dropbox/webAuthCodeFlow';
import { hasValidWebOneDriveToken } from '@/services/sync/providers/onedrive/webAuthCodeFlow';
import { isICloudSupportedPlatform } from '@/services/sync/providers/icloud/buildICloudProvider';
import {
  getActiveFileSyncBackends,
  settingsKeyForBackend,
} from '@/services/sync/cloudSyncProvider';
import {
  createFileSyncProvider,
  type FileSyncBackendKind,
} from '@/services/sync/file/providerRegistry';
import { createAppLocalStore } from '@/services/sync/file/appLocalStore';
import { FileSyncEngine, type SyncLibraryResult } from '@/services/sync/file/engine';
import { downloadFont, syncFonts } from '@/services/sync/file/fonts';

/**
 * Whether a backend's transport can work at all right now. Web Google Drive
 * tokens are session-scoped with no refresh; once expired, every run aborts with
 * a terminal AUTH_FAILED on the index pull. Skipping is quieter than failing:
 * the Drive settings form already shows a Reconnect CTA, and a doomed request on
 * every library change would just spam the log and the row's error state.
 *
 * This lives in the runner, not the hooks, so the manual "Sync now", the library
 * auto-sync, and the reader's per-book sync all honour it.
 *
 * iCloud is additionally platform-gated: its `enabled` flag can reach a
 * Windows/Android/web device via a settings backup restore, and only the
 * iOS/macOS Tauri apps can reach a ubiquity container.
 */
export const canBackendRun = (kind: FileSyncBackendKind): boolean => {
  if (kind === 'gdrive' && isWebAppPlatform() && !hasValidWebDriveToken()) return false;
  // Web Dropbox and OneDrive keep their tokens in sessionStorage, so a new tab has none.
  if (kind === 'dropbox' && isWebAppPlatform() && !hasValidWebDropboxToken()) return false;
  if (kind === 'onedrive' && isWebAppPlatform() && !hasValidWebOneDriveToken()) return false;
  if (kind === 'icloud' && !isICloudSupportedPlatform()) return false;
  return true;
};

/**
 * The enabled backends that can ACTUALLY sync right now — {@link
 * getActiveFileSyncBackends} minus any that {@link canBackendRun} rules out
 * (web Google Drive with a gone/expired token). Display surfaces use this so a
 * provider that is enabled but silently skipped is not counted as active or
 * reported as synced.
 */
export const getReadyFileSyncBackends = (
  settings: SystemSettings | null | undefined,
  plan?: UserPlan,
): FileSyncBackendKind[] =>
  getActiveFileSyncBackends(settings, plan).filter((k) => canBackendRun(k));

/** Build one backend's engine, or null when it cannot run here. */
const buildEngine = async (
  envConfig: EnvConfigType,
  kind: FileSyncBackendKind,
  parentTransferId?: string,
): Promise<FileSyncEngine | null> => {
  if (!canBackendRun(kind)) return null;
  const settings = useSettingsStore.getState().settings;
  const appService = await envConfig.getAppService();
  const fileProvider = await createFileSyncProvider(kind, settings, parentTransferId);
  if (!fileProvider) return null;
  const store = createAppLocalStore({ appService, settings, envConfig });
  return new FileSyncEngine(fileProvider, store);
};

const bookFile = (connector: FileSyncBackendKind, direction: FlowDirection) =>
  ({ connector, direction, kind: 'books' }) as const;

export const recordLibraryPass = (connector: FileSyncBackendKind, result: SyncLibraryResult) => {
  const add = (direction: FlowDirection, kind: FlowKind, count: number) =>
    recordFlow({ connector, direction, kind, count });
  add('push', 'progress', result.configsUploaded ?? 0);
  add('pull', 'progress', result.configsDownloaded ?? 0);
  add('push', 'books', result.filesUploaded ?? 0);
  // booksAdded are shelf rows: their files download on demand.
  add('pull', 'books', 0);
  for (const { title, hash, reason, phase } of result.failedBooks) {
    const direction = phase === 'download' ? 'pull' : 'push';
    recordFlow({ ...bookFile(connector, direction), bookTitle: title || hash, error: reason });
  }
  if (result.indexPushFailed)
    recordFlow({ ...bookFile(connector, 'push'), error: 'Failed to upload the library index' });
};

/** A pass that stopped partway doesn't say which side broke, so both are flagged. */
export const recordLibraryPassFailure = (connector: FileSyncBackendKind, error: string) => {
  recordFlow({ ...bookFile(connector, 'pull'), error });
  recordFlow({ ...bookFile(connector, 'push'), error });
};

/** One backend's library sync. Throws; the caller isolates the failure. */
const syncOneBackend = async (
  envConfig: EnvConfigType,
  kind: FileSyncBackendKind,
  _: TranslationFunc,
): Promise<SyncLibraryResult | null> => {
  const appService = await envConfig.getAppService();
  const current = useSettingsStore.getState().settings;
  const engine = await buildEngine(envConfig, kind);
  if (!engine) return null;

  const key = settingsKeyForBackend(kind);
  const ps = current[key];
  let deviceId = ps?.deviceId;
  if (!deviceId) {
    deviceId = uuidv4();
    const next = { ...current, [key]: { ...current[key], deviceId } };
    useSettingsStore.getState().setSettings(next);
    await appService.saveSettings(next);
  }

  const strategy = ps?.strategy === 'prompt' ? 'silent' : (ps?.strategy ?? 'silent');
  const result = await engine.syncLibrary(useLibraryStore.getState().library, {
    strategy,
    syncBooks: ps?.syncBooks ?? false,
    fullSync: false,
    concurrency: 6,
    deviceId,
    onProgress: ({ index, total, action }) => {
      const label = action === 'downloading' ? _('Downloading') : _('Uploading');
      useFileSyncStore
        .getState()
        .updateProgress(
          kind,
          _('{{action}} {{n}} / {{total}}', { action: label, n: index + 1, total }),
        );
    },
  });

  recordLibraryPass(kind, result);
  // Custom fonts ride the same pass (#7793); a font failure is not a library one.
  if (ps?.syncFonts !== false) {
    try {
      const provider = await createFileSyncProvider(kind, useSettingsStore.getState().settings);
      if (provider) await syncFonts(envConfig, provider, strategy);
    } catch (e) {
      console.warn('[cloudSync] font sync failed', kind, e);
    }
  }
  if (!result.failures && !result.indexPushFailed) {
    const latest = useSettingsStore.getState().settings;
    const next = { ...latest, [key]: { ...latest[key], lastSyncedAt: Date.now() } };
    useSettingsStore.getState().setSettings(next);
    await appService.saveSettings(next);
  }
  return result;
};

/**
 * Run one library-wide sync PASS across every enabled third-party backend
 * (#5062) — the shared execution owner for surfaces outside the auto-sync hooks
 * (the SettingsMenu sync row, pull to refresh).
 *
 * The backends run one after another, in a fixed order, against the SAME local
 * library — which is the merge point, so backend N sees everything backends
 * 1..N-1 pulled in. The last-to-first edge lands on the next pass; a pull that
 * changed the library re-triggers the debounced auto-sync, so it converges
 * without extra machinery.
 *
 * The mutex is held for the WHOLE pass, not per backend: releasing between
 * backends would let an auto-sync start a second reconcile of the same library.
 *
 * Failure is isolated per backend. An expired Drive token throws a terminal
 * AUTH_FAILED, and the pass records it and moves on — redundancy is worthless
 * if a dead mirror takes the live one down with it. Returns the summed result
 * of the backends that succeeded, or null when none did.
 */
export const runFileLibrarySyncPass = async (
  envConfig: EnvConfigType,
  _: TranslationFunc,
): Promise<SyncLibraryResult | null> => {
  // Paused means paused (#4959): a downgraded account's still-enabled backends
  // must not sync, and must not fall back to Readest Cloud either.
  const backends = getActiveFileSyncBackends(useSettingsStore.getState().settings);
  if (backends.length === 0) return null;

  // NEVER sync a library that is not loaded from disk: pushing an empty index
  // would clobber the remote.
  if (!useLibraryStore.getState().libraryLoaded) return null;

  if (!useFileSyncStore.getState().beginSync(backends[0]!, _('Syncing…'))) return null;

  let merged: SyncLibraryResult | null = null;
  try {
    for (let i = 0; i < backends.length; i++) {
      const kind = backends[i]!;
      if (i > 0) useFileSyncStore.getState().switchSync(kind, _('Syncing…'));
      try {
        const result = await syncOneBackend(envConfig, kind, _);
        if (result) {
          useFileSyncStore.getState().setLastError(kind, formatSyncFailure(result, _));
          // Spread the latest counters, but ACCUMULATE everything that reports
          // trouble — a plain spread let a healthy second mirror erase the
          // first one's failures and its unwritten index (#5900).
          merged = merged
            ? {
                ...result,
                booksSynced: merged.booksSynced + result.booksSynced,
                failures: merged.failures + result.failures,
                failedBooks: [...merged.failedBooks, ...result.failedBooks],
                indexPushFailed: merged.indexPushFailed || result.indexPushFailed,
              }
            : result;
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        useFileSyncStore.getState().setLastError(kind, message);
        recordLibraryPassFailure(kind, message);
        console.warn('[cloudSync] library file sync failed', kind, e);
      }
    }
  } finally {
    const held = useFileSyncStore.getState().activeKind;
    useFileSyncStore.getState().endSync(held ?? backends[0]!);
  }
  return merged;
};

/**
 * Explicit per-book Upload, mirrored to EVERY enabled backend — the Book Details
 * / bookshelf cloud buttons call this alongside (or instead of) the Readest
 * Cloud transfer queue. Pushes the binary (HEAD short-circuited; an
 * already-mirrored file counts as success) plus the cover, best-effort per
 * backend. Succeeds when at least one backend took the book. Toasts are the
 * caller's job.
 */
export const runFileBookUpload = async (envConfig: EnvConfigType, book: Book): Promise<boolean> => {
  const backends = getActiveFileSyncBackends(useSettingsStore.getState().settings);
  let anyUploaded = false;
  for (const kind of backends) {
    try {
      const engine = await buildEngine(envConfig, kind);
      if (!engine) continue;
      const result = await engine.pushBookFile(book);
      if (result.uploaded) recordFlow({ ...bookFile(kind, 'push'), bookTitle: book.title });
      if (!result.uploaded && result.reason !== 'remote-matches') continue;
      anyUploaded = true;
      try {
        await engine.pushBookCover(book);
      } catch (e) {
        console.warn('[cloudSync] book cover upload failed', kind, book.hash, e);
      }
    } catch (e) {
      console.warn('[cloudSync] book upload failed', kind, book.hash, e);
      recordFlow({
        ...bookFile(kind, 'push'),
        bookTitle: book.title,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return anyUploaded;
};

/**
 * Explicit per-book Download (also reached when opening a book whose file is not
 * local). Tries the enabled backends in order and stops at the first one holding
 * the file — the mirrors are equivalent, so there is nothing to gain from asking
 * the rest. Stamps downloadedAt/coverDownloadedAt like the native download path;
 * persisting the book row (updateBook) and toasts are the caller's job.
 */
export const runFileBookDownload = async (
  envConfig: EnvConfigType,
  book: Book,
  onProgress?: ProgressHandler,
  parentTransferId?: string,
): Promise<boolean> => {
  const backends = getActiveFileSyncBackends(useSettingsStore.getState().settings);
  for (const kind of backends) {
    try {
      const engine = await buildEngine(envConfig, kind, parentTransferId);
      if (!engine) continue;
      if (!(await engine.downloadBookFile(book, onProgress))) continue;
      recordFlow({ ...bookFile(kind, 'pull'), bookTitle: book.title });
      book.downloadedAt = Date.now();
      if (!book.coverDownloadedAt) book.coverDownloadedAt = Date.now();
      return true;
    } catch (e) {
      console.warn('[cloudSync] book download failed', kind, book.hash, e);
      recordFlow({
        ...bookFile(kind, 'pull'),
        bookTitle: book.title,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return false;
};

/** The size of the book's file on the first enabled backend that holds it, or null. */
export const runFileBookSize = async (
  envConfig: EnvConfigType,
  book: Book,
): Promise<number | null> => {
  for (const kind of getActiveFileSyncBackends(useSettingsStore.getState().settings)) {
    try {
      const size = await (await buildEngine(envConfig, kind))?.getBookFileSize(book);
      if (size) return size;
    } catch (e) {
      console.warn('[cloudSync] book size lookup failed', kind, book.hash, e);
    }
  }
  return null;
};

/**
 * Download a synced custom font when the user picks it (#7793), from the first
 * enabled backend that holds it, then mount it as the Readest Cloud download
 * handler does. Backends with Sync Custom Fonts off are skipped (#7965), or,
 * with `syncFontsOff`, are the only ones tried: the last resort for a font
 * listed before the switch was turned off.
 */
export const runFileFontDownload = async (
  envConfig: EnvConfigType,
  font: CustomFont,
  syncFontsOff = false,
): Promise<boolean> => {
  const settings = useSettingsStore.getState().settings;
  const appService = await envConfig.getAppService();
  for (const kind of getReadyFileSyncBackends(settings)) {
    if ((settings[settingsKeyForBackend(kind)]?.syncFonts === false) !== syncFontsOff) continue;
    try {
      const provider = await createFileSyncProvider(kind, settings);
      if (!provider || !(await downloadFont(provider, appService, font))) continue;
      await useCustomFontStore.getState().activateFontByContentId(envConfig, font.contentId!);
      return true;
    } catch (e) {
      console.warn('[cloudSync] font download failed', kind, font.name, e);
    }
  }
  return false;
};
