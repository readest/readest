import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { getBookProgress, useBookProgress } from '@/store/readerProgressStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useQuotaStats } from '@/hooks/useQuotaStats';
import { useTranslation } from '@/hooks/useTranslation';
import { debounce } from '@/utils/debounce';
import { eventDispatcher } from '@/utils/event';
import { pickNewerTTSRoles } from '@/utils/ttsRoles';
import { pickNewerUserStylesheets } from '@/utils/userStylesheets';
import { isFirstOpenPage } from '@/utils/positionTime';
import type { BookNote } from '@/types/book';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { lacksArticle } from '@/services/rss/feedReader';
import { awaitsFeedUpdate, showFeedUpdate } from '../utils/feedUpdate';
import { FileSyncEngine } from '@/services/sync/file/engine';
import { configChanged, mergeBookConfig } from '@/services/sync/file/merge';
import type { RemoteBookConfig } from '@/services/sync/file/wire';
import { FileSyncError } from '@/services/sync/file/provider';
import { createAppLocalStore } from '@/services/sync/file/appLocalStore';
import {
  createFileSyncProvider,
  type FileSyncBackendKind,
} from '@/services/sync/file/providerRegistry';
import { canBackendRun } from '@/services/sync/file/runLibrarySync';
import {
  getActiveFileSyncBackends,
  settingsKeyForBackend,
} from '@/services/sync/cloudSyncProvider';
import { removeBookNoteOverlays } from '../utils/annotatorUtil';
import { useWindowActiveChanged } from './useWindowActiveChanged';

/**
 * Per-book file-sync hook — drives EVERY enabled third-party backend at once.
 *
 * Cloud sync providers are independently selectable (#5062): several
 * third-party backends (WebDAV, Google Drive, S3, OneDrive) can mirror a
 * book's progress and annotations in parallel, alongside (or instead of)
 * Readest Cloud, whose native progress sync is `useProgressSync`'s job, not
 * this hook's, and runs independently.
 *
 * The hook is called exactly once per book (React forbids a variable hook
 * count), so every scalar the single-backend version used to hold —
 * `activeKind`, `providerSettings`, `engineKey`, `isReady`, `allowPush` /
 * `allowPull`, and the per-book locks (`fileSyncedRef`, `coverSyncedRef`) —
 * is a per-backend collection here, and the four sync operations (push
 * config, pull config, push book file, push cover) loop over the enabled
 * backends instead of touching one.
 *
 * Failure isolation: one backend throwing must not stop the others from
 * pushing or pulling — redundancy is worthless if a dead mirror takes the
 * live one down with it. Every per-backend operation is wrapped in its own
 * try/catch.
 *
 * Remote configs are merged in backend order against the current reader
 * config after the last asynchronous read.
 *
 * Energy budget — these constants are deliberately tuned for mobile:
 *   - Push debounce: 5 s. Long enough to collapse a swipe burst into one PUT,
 *     short enough that an ordinary page-turn cadence (well over 5 s per page)
 *     still publishes each position instead of resetting the timer forever.
 *   - Pull cooldown: 60 s. Window focus shouldn't trigger a fresh fetch on every
 *     alt-tab; once a minute is plenty for cross-device drift.
 *   - Open-pull skip: 30 s. Quickly closing/reopening a book shouldn't re-fetch
 *     the same config that's already current in memory.
 *
 * Strategy semantics — same vocabulary as KOSync, evaluated per backend:
 *   - 'silent' (default): always push and always pull, latest writer wins
 *   - 'send':   push only, never pull (this device feeds others)
 *   - 'receive': pull only, never push (this device follows others)
 *   - 'prompt': not implemented — falls back to 'silent'
 */

/**
 * Debounce window for auto-push triggered by progress / booknote churn.
 *
 * Trailing-only: every page turn restarts the timer, so the window is the
 * longest a position can sit unpublished during a reading pause. At 15 s a
 * steady reader kept resetting it and their position reached the other device
 * minutes late, or not until the book was closed (#5883). 5 s matches KOSync's
 * push debounce and sits between Readest Cloud's 3 s and the old value.
 */
const PUSH_DEBOUNCE_MS = 5_000;
/** Minimum gap between automatic pulls (e.g. window-focus, open-book). */
const PULL_COOLDOWN_MS = 60_000;
/**
 * If this hook ran a successful pull less than this long ago for the current
 * book, skip the open-book pull entirely. `lastPulledAtRef` is instance state,
 * so close-then-reopen resets it; the skip only fires on re-runs within one hook
 * lifetime (navigating between books, or progress arriving in two ticks).
 */
const OPEN_PULL_SKIP_MS = 30_000;

/**
 * Whether a pull actually landed a remote reading position: the merged
 * location exists and differs from what this device already had. Drives the
 * same top-right "Reading Progress Synced" hint the native cloud sync shows,
 * so WebDAV / Google Drive give equal feedback.
 */
export const remoteProgressApplied = (
  localLocation: string | null | undefined,
  mergedLocation: string | null | undefined,
): boolean => !!mergedLocation && mergedLocation !== localLocation;

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A book's config file carries its progress and notes together, so one sync
// is one entry, shown as progress unless this backend syncs notes alone.
const flowOf = (connector: FileSyncBackendKind, wantProgress: boolean) =>
  ({ connector, kind: wantProgress ? 'progress' : 'notes' }) as const;

export const useFileSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const getViewsById = useReaderStore((s) => s.getViewsById);
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const stylesheetsUpdatedAt = useReaderStore(
    (s) => s.getViewSettings(bookKey)?.userStylesheetsUpdatedAt,
  );
  const ttsRolesUpdatedAt = useReaderStore((s) => s.getViewSettings(bookKey)?.ttsRoles?.updatedAt);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  // Reactive: triggers the auto-push effect on page turns.
  const progress = useBookProgress(bookKey);

  const { userProfilePlan } = useQuotaStats();
  // Every enabled third-party backend syncs this book in parallel (#5062);
  // Readest Cloud's native progress sync is useProgressSync's job, not this
  // hook's, and runs independently.
  const activeKinds = useMemo(
    () => getActiveFileSyncBackends(settings, userProfilePlan ?? 'free'),
    [settings, userProfilePlan],
  );

  /** Flips true on the first local change after a push, false right before each push. */
  const dirtyRef = useRef(false);
  /** Last successful pull timestamp; gates window-focus and open-book pulls. */
  const lastPulledAtRef = useRef(0);
  const hasPulledOnce = useRef(false);
  /** Engines whose config is merged here; another server makes another engine. */
  const pulledRef = useRef(new WeakSet<FileSyncEngine>());
  /** Backends whose book binary this instance already pushed. */
  const fileSyncedRef = useRef(new Set<FileSyncBackendKind>());
  /** Backends whose cover this instance already pushed. */
  const coverSyncedRef = useRef(new Set<FileSyncBackendKind>());
  /**
   * One-shot guard PER BACKEND so an expired session toasts once, not on
   * every page-turn — a `Set` rather than a single boolean, because one
   * backend can be healthy while a sibling's session is expired, and each
   * must be notified (and re-armed) independently.
   */
  const authNotifiedRef = useRef(new Set<FileSyncBackendKind>());

  // Switching the enabled backend SET mid-session resets the per-book locks so
  // newly-active backends do a fresh pull-on-open and re-check file/cover.
  const activeKindsKey = activeKinds.join(',');
  useEffect(() => {
    hasPulledOnce.current = false;
    fileSyncedRef.current.clear();
    coverSyncedRef.current.clear();
    lastPulledAtRef.current = 0;
    dirtyRef.current = false;
    authNotifiedRef.current.clear();
  }, [activeKindsKey]);

  // Per-backend settings slice + strategy helpers, replacing the old single
  // `providerSettings` / `allowPush` / `allowPull`.
  const sliceFor = useCallback(
    (kind: FileSyncBackendKind) => settings[settingsKeyForBackend(kind)],
    [settings],
  );
  const allowsPush = useCallback(
    (kind: FileSyncBackendKind) => (sliceFor(kind)?.strategy ?? 'silent') !== 'receive',
    [sliceFor],
  );
  const allowsPull = useCallback(
    (kind: FileSyncBackendKind) => (sliceFor(kind)?.strategy ?? 'silent') !== 'send',
    [sliceFor],
  );

  // Read latest settings from the store (not the closure) when patching a
  // backend's slice: pull → push can fire back-to-back when a book opens, and
  // a closure-based merge could clobber a sibling write.
  const ensureDeviceId = useCallback(
    (kind: FileSyncBackendKind): string => {
      const latest = useSettingsStore.getState().settings;
      const key = settingsKeyForBackend(kind);
      let id = latest[key]?.deviceId;
      if (!id) {
        id = uuidv4();
        const next = { ...latest, [key]: { ...latest[key], deviceId: id } };
        setSettings(next);
        saveSettings(envConfig, next);
      }
      return id;
    },
    [envConfig, setSettings, saveSettings],
  );

  /**
   * Stamp `lastSyncedAt` for every kind in `kinds` in ONE settings write —
   * looping backends through the single-kind version would persist the whole
   * settings file once per backend, and with 4 enabled backends that is 4
   * full writes per push cycle (every `PUSH_DEBOUNCE_MS` while reading) where
   * the single-backend original did 1. Reads the latest settings from the
   * store (not a closure) because pull and push can fire back-to-back on
   * book open, and a closure-based merge would clobber a sibling write.
   */
  const updateLastSyncedAt = useCallback(
    async (kinds: FileSyncBackendKind[], ts: number) => {
      if (kinds.length === 0) return;
      let next = useSettingsStore.getState().settings;
      for (const kind of kinds) {
        // A switch (rather than a generically-keyed write) keeps each
        // branch's settings slice type intact; `next[key] = { ...slice, ts }`
        // does not typecheck when `key` is a union of literal keys.
        switch (kind) {
          case 'webdav':
            next = { ...next, webdav: { ...next.webdav, lastSyncedAt: ts } };
            break;
          case 'gdrive':
            next = { ...next, googleDrive: { ...next.googleDrive, lastSyncedAt: ts } };
            break;
          case 's3':
            next = { ...next, s3: { ...next.s3, lastSyncedAt: ts } };
            break;
          case 'onedrive':
            next = { ...next, onedrive: { ...next.onedrive, lastSyncedAt: ts } };
            break;
          case 'icloud':
            next = { ...next, icloud: { ...next.icloud, lastSyncedAt: ts } };
            break;
          case 'dropbox':
            next = { ...next, dropbox: { ...next.dropbox, lastSyncedAt: ts } };
            break;
        }
      }
      setSettings(next);
      await saveSettings(envConfig, next);
    },
    [envConfig, setSettings, saveSettings],
  );

  // The engine list is built asynchronously: Google Drive probes the OS
  // keychain to assemble its token store. Keyed on the connection-relevant
  // settings (not the whole settings object) so a `lastSyncedAt` write doesn't
  // rebuild it — which for Drive would re-probe the keychain on every push.
  const engineKey = useMemo(() => {
    const w = settings.webdav;
    const c = settings.s3;
    return [
      activeKindsKey,
      `webdav:${w?.serverUrl}:${w?.username}:${w?.password}:${w?.rootPath}`,
      `gdrive:${settings.googleDrive?.enabled}`,
      `s3:${c?.endpoint}:${c?.region}:${c?.bucket}:${c?.accessKeyId}:${c?.secretAccessKey}`,
      `onedrive:${settings.onedrive?.enabled}`,
      `dropbox:${settings.dropbox?.enabled}`,
    ].join('|');
  }, [
    activeKindsKey,
    settings.webdav,
    settings.googleDrive,
    settings.s3,
    settings.onedrive,
    settings.dropbox,
  ]);

  const [engines, setEngines] = useState<
    Array<{ kind: FileSyncBackendKind; engine: FileSyncEngine }>
  >([]);
  useEffect(() => {
    let cancelled = false;
    setEngines([]);
    if (!appService || activeKinds.length === 0) return;
    (async () => {
      const current = useSettingsStore.getState().settings;
      const built: Array<{ kind: FileSyncBackendKind; engine: FileSyncEngine }> = [];
      for (const kind of activeKinds) {
        // Same transport gate the library pass uses — an expired web Drive token
        // would otherwise abort every push and pull with a terminal AUTH_FAILED.
        if (!canBackendRun(kind)) continue;
        const provider = await createFileSyncProvider(kind, current);
        if (!provider) continue;
        const store = createAppLocalStore({ appService, settings: current, envConfig });
        built.push({ kind, engine: new FileSyncEngine(provider, store) });
      }
      if (!cancelled) setEngines(built);
    })();
    return () => {
      cancelled = true;
    };
    // `engineKey` captures the connection-relevant settings; the rest is read
    // fresh inside the effect so unrelated settings writes don't rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineKey, appService, envConfig]);

  const isReady = engines.length > 0;

  /**
   * Notify (once) that a backend's session expired so the user knows to
   * reconnect — a single top-right reader `hint` (same affordance as the
   * native "Reading Progress Synced" hint), NOT a per-failure error toast.
   * Reset on a successful sync / backend-set change.
   */
  const notifyAuthExpiredOnce = useCallback(
    (kind: FileSyncBackendKind) => {
      if (authNotifiedRef.current.has(kind)) return;
      authNotifiedRef.current.add(kind);
      eventDispatcher.dispatch('hint', {
        bookKey,
        timeout: 5000,
        message:
          kind === 'gdrive' ? _('Google Drive session expired') : _('Cloud sync session expired'),
      });
    },
    [bookKey, _],
  );

  /** Map a sync error: surface an expired session once, log everything. */
  const handleSyncError = useCallback(
    (kind: FileSyncBackendKind, label: string, e: unknown) => {
      if (e instanceof FileSyncError && e.code === 'AUTH_FAILED') notifyAuthExpiredOnce(kind);
      console.warn(label, kind, e);
    },
    [notifyAuthExpiredOnce],
  );

  /**
   * Push the latest config (progress + booknotes) to every backend that
   * allows it. One backend failing must not stop the others.
   */
  const pushNow = useCallback(async () => {
    if (!isReady) return;
    if (useReaderStore.getState().getViewState(bookKey)?.previewMode) return;
    const book = getBookData(bookKey)?.book;
    if (!book) return;

    const pushedKinds: FileSyncBackendKind[] = [];
    let isWaiting = false;
    for (const { kind, engine } of engines) {
      if (!allowsPush(kind)) continue;
      const ps = sliceFor(kind);
      const wantProgress = ps?.syncProgress ?? true;
      const wantNotes = ps?.syncNotes ?? true;
      if (!wantProgress && !wantNotes) continue;
      // Read per backend: a pull can merge a place while another upload runs.
      const config = getConfig(bookKey);
      if (!config) break;
      // It would go over a place there that couldn't be read.
      if (allowsPull(kind) && !pulledRef.current.has(engine) && isFirstOpenPage(config)) {
        isWaiting = true;
        continue;
      }
      try {
        await engine.pushBookConfig(book, config, ensureDeviceId(kind));
        recordFlow({ ...flowOf(kind, wantProgress), direction: 'push', bookTitle: book.title });
        // This backend's session is proven live — clear its own expired-auth
        // notice without touching a sibling's (still-expired) one.
        authNotifiedRef.current.delete(kind);
        pushedKinds.push(kind);
      } catch (e) {
        recordFlow({
          ...flowOf(kind, wantProgress),
          direction: 'push',
          bookTitle: book.title,
          error: describeError(e),
        });
        handleSyncError(kind, 'file sync push failed', e);
      }
    }
    if (pushedKinds.length > 0) {
      dirtyRef.current = isWaiting;
      await updateLastSyncedAt(pushedKinds, Date.now());
    }
  }, [
    isReady,
    bookKey,
    engines,
    getConfig,
    getBookData,
    allowsPush,
    allowsPull,
    sliceFor,
    ensureDeviceId,
    updateLastSyncedAt,
    handleSyncError,
  ]);

  /**
   * Upload the book binary to every backend with syncBooks on. Cheap on the
   * steady state (a single HEAD per book per backend per session); re-runs
   * within the same instance no-op via `fileSyncedRef`.
   */
  const pushBookFileNow = useCallback(async () => {
    if (!isReady) return;
    const book = getBookData(bookKey)?.book;
    if (!book) return;
    const uploadedKinds: FileSyncBackendKind[] = [];
    for (const { kind, engine } of engines) {
      if (!allowsPush(kind)) continue;
      if (!(sliceFor(kind)?.syncBooks ?? false)) continue;
      if (fileSyncedRef.current.has(kind)) continue;
      fileSyncedRef.current.add(kind);
      try {
        const result = await engine.pushBookFile(book);
        if (result.uploaded) uploadedKinds.push(kind);
        recordFlow({
          connector: kind,
          direction: 'push',
          kind: 'books',
          bookTitle: book.title,
          count: result.uploaded ? 1 : 0,
        });
      } catch (e) {
        // Reset this backend's lock so a later trigger retries it.
        fileSyncedRef.current.delete(kind);
        recordFlow({
          connector: kind,
          direction: 'push',
          kind: 'books',
          bookTitle: book.title,
          error: describeError(e),
        });
        handleSyncError(kind, 'file sync book push failed', e);
      }
    }
    if (uploadedKinds.length > 0) await updateLastSyncedAt(uploadedKinds, Date.now());
  }, [
    isReady,
    engines,
    bookKey,
    getBookData,
    allowsPush,
    sliceFor,
    updateLastSyncedAt,
    handleSyncError,
  ]);

  /**
   * Push the local cover image to every backend, independent of `syncBooks` —
   * covers are part of the book's metadata and the receiving device can't
   * regenerate them without the book bytes. Best-effort: a missing local
   * cover silently no-ops.
   */
  const pushBookCoverNow = useCallback(async () => {
    if (!isReady) return;
    const book = getBookData(bookKey)?.book;
    if (!book) return;
    for (const { kind, engine } of engines) {
      if (!allowsPush(kind)) continue;
      if (coverSyncedRef.current.has(kind)) continue;
      coverSyncedRef.current.add(kind);
      try {
        await engine.pushBookCover(book);
      } catch (e) {
        coverSyncedRef.current.delete(kind);
        handleSyncError(kind, 'file sync cover push failed', e);
      }
    }
  }, [isReady, engines, bookKey, getBookData, allowsPush, handleSyncError]);

  /**
   * Download every enabled backend's config, then merge against the current
   * store. Reading progress, annotations and settings can change while any
   * of the providers or the sync timestamp save is in flight.
   */
  const pullNow = useCallback(async (): Promise<boolean> => {
    if (!isReady) return false;
    const book = getBookData(bookKey)?.book;
    if (!book || !getConfig(bookKey)) return false;

    const bookDoc = isFeedBook(book) ? getBookData(bookKey)?.bookDoc : undefined;
    const isMissing = (location?: string) =>
      !!bookDoc && !!location && lacksArticle(bookDoc, location);
    const reportPullError = (kind: FileSyncBackendKind, wantProgress: boolean, error: unknown) => {
      recordFlow({
        ...flowOf(kind, wantProgress),
        direction: 'pull',
        bookTitle: book.title,
        error: describeError(error),
      });
      handleSyncError(kind, 'file sync pull failed', error);
    };
    const pulled: {
      kind: FileSyncBackendKind;
      engine: FileSyncEngine;
      wantProgress: boolean;
      wantNotes: boolean;
      remote: RemoteBookConfig | null;
    }[] = [];
    for (const { kind, engine } of engines) {
      if (!allowsPull(kind)) continue;
      const ps = sliceFor(kind);
      const wantProgress = ps?.syncProgress ?? true;
      const wantNotes = ps?.syncNotes ?? true;
      if (!wantProgress && !wantNotes) continue;
      try {
        const remote = await engine.readBookConfig(book);
        lastPulledAtRef.current = Date.now();
        authNotifiedRef.current.delete(kind);
        pulled.push({ kind, engine, wantProgress, wantNotes, remote });
      } catch (error) {
        reportPullError(kind, wantProgress, error);
      }
    }

    if (pulled.length)
      await updateLastSyncedAt(
        pulled.map(({ kind }) => kind),
        Date.now(),
      );
    const config = getConfig(bookKey);
    if (!config) return false;

    let working = config;
    let applied = false;
    let mergedNotes: BookNote[] | undefined;
    for (const { kind, engine, wantProgress, wantNotes, remote } of pulled) {
      const before = working;
      try {
        if (remote) {
          const { config: merged, notes } = mergeBookConfig(before, remote);
          // Mask opt-outs before the next backend can inherit their data.
          if (!wantProgress) {
            merged.progress = before.progress;
            merged.location = before.location;
            merged.xpointer = before.xpointer;
          }
          if (wantNotes) mergedNotes = notes;
          else merged.booknotes = before.booknotes;
          working = merged;
          applied = true;
        }
        pulledRef.current.add(engine);
        recordFlow({
          ...flowOf(kind, wantProgress),
          direction: 'pull',
          bookTitle: book.title,
          count: remote && configChanged(before, working) ? 1 : 0,
        });
      } catch (error) {
        reportPullError(kind, wantProgress, error);
      }
    }
    if (!applied) return false;

    // Surface merged notes through the live view so highlights re-appear /
    // disappear without waiting for the next render pass. `mergedNotes` is
    // only ever set from a backend that wanted notes, so this already
    // reflects the notes that actually landed in `working`.
    if (mergedNotes) {
      const view = getView(bookKey);
      const previousById = new Map((config.booknotes ?? []).map((n) => [n.id, n]));
      for (const note of mergedNotes) {
        const prev = previousById.get(note.id);
        if (note.type === 'annotation' && note.deletedAt && (!prev || !prev.deletedAt)) {
          getViewsById(bookKey.split('-')[0]!).forEach((v) => removeBookNoteOverlays(v, note));
        } else if (note.type === 'annotation' && !note.deletedAt && note.cfi && view) {
          try {
            view.addAnnotation(note);
          } catch {
            // The annotation may not belong to the current spine index.
          }
        }
      }
    }

    // The open book reads its view settings from the reader store, not from
    // the stored config: a pulled book CSS (#8245) and its Read Aloud characters
    // go there too, or the next settings change writes the old ones back. This
    // runs before setConfig: setViewSettings also writes the stored config,
    // and only `working` holds everything the pull merged (the page count too).
    const liveViewSettings = getViewSettings(bookKey);
    const stylesheets =
      liveViewSettings &&
      pickNewerUserStylesheets(liveViewSettings, working.viewSettings, liveViewSettings);
    const ttsRoles =
      liveViewSettings &&
      pickNewerTTSRoles(liveViewSettings.ttsRoles, working.viewSettings?.ttsRoles);
    if (liveViewSettings && (stylesheets || ttsRoles)) {
      setViewSettings(bookKey, {
        ...liveViewSettings,
        ...stylesheets,
        ...(ttsRoles && { ttsRoles }),
      });
    }
    setConfig(bookKey, working);
    // A position in a feed article that isn't here is kept for the other devices
    // (see setProgress), so the view can be elsewhere. It goes there once an
    // update brings the article; a book that loads again opens there.
    const { location } = working;
    const isPrimary = useReaderStore.getState().getViewState(bookKey)?.isPrimary;
    const shown = bookDoc && isPrimary && getBookProgress(bookKey)?.location;
    const isElsewhere = !!shown && shown !== config.location;
    if (
      bookDoc &&
      isMissing(location) &&
      awaitsFeedUpdate(bookKey, bookDoc) &&
      !(await showFeedUpdate(envConfig, bookKey))
    ) {
      return true;
    }
    const hasTurned = getConfig(bookKey)?.location !== location;
    // Parity with the native cloud sync (and KOSync): a merged remote position
    // has to move the LIVE view, not just the stored config. Writing the config
    // alone left the reader on the old page until the book was closed and
    // reopened, while the hint below already claimed the progress had been
    // applied (#5883). `working` is masked per backend, so this is skipped when
    // every pulling backend opted out of progress.
    if (remoteProgressApplied(config.location, location) || isElsewhere) {
      const view = getView(bookKey);
      // Don't yank the view while previewing a deep-link target — the user came
      // here to look at a specific annotation. The merged config is already
      // stored, so the next open resolves to the synced position normally.
      const previewing = useReaderStore.getState().getViewState(bookKey)?.previewMode;
      if (view && !previewing && !hasTurned && !isMissing(location)) {
        // `view.goTo` swallows its own resolution failures, so an unresolvable
        // remote CFI leaves the reader where it is instead of throwing here.
        await view.goTo(location!);
        // Announce only once the position is actually on screen, so the hint
        // never lies about what the user is looking at.
        eventDispatcher.dispatch('hint', {
          bookKey,
          message: _('Reading Progress Synced'),
        });
      }
    }
    const latest = getConfig(bookKey);
    if (latest) await saveConfig(envConfig, bookKey, latest, settings);
    return true;
  }, [
    isReady,
    bookKey,
    engines,
    getConfig,
    getBookData,
    getView,
    getViewsById,
    getViewSettings,
    setViewSettings,
    setConfig,
    saveConfig,
    allowsPull,
    sliceFor,
    updateLastSyncedAt,
    envConfig,
    settings,
    handleSyncError,
    _,
  ]);

  // Stash the latest callbacks in a ref so the event-bridge effect doesn't
  // re-bind on every render (pattern from useKOSync).
  const syncRefs = useRef({ pushNow, pullNow, pushBookFileNow, pushBookCoverNow });
  useEffect(() => {
    syncRefs.current = { pushNow, pullNow, pushBookFileNow, pushBookCoverNow };
  }, [pushNow, pullNow, pushBookFileNow, pushBookCoverNow]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedPush = useCallback(
    debounce(() => {
      if (!dirtyRef.current) return;
      syncRefs.current.pushNow();
    }, PUSH_DEBOUNCE_MS),
    [],
  );

  const markDirtyAndSchedule = useCallback(() => {
    dirtyRef.current = true;
    debouncedPush();
  }, [debouncedPush]);

  // A first page waits for a pull that works (see pushNow). When no place came
  // with it, the page goes out now: nothing else would send it.
  const pullAgain = useCallback(async () => {
    await syncRefs.current.pullNow();
    if (dirtyRef.current && isFirstOpenPage(getConfig(bookKey))) await syncRefs.current.pushNow();
  }, [bookKey, getConfig]);

  // Pull once on book open (waiting for a known location), then push if the
  // remote was empty so the per-book directory is created on first use. The
  // book-file/cover uploads ride along on the same trigger.
  useEffect(() => {
    if (!isReady) return;
    if (!progress?.location) return;
    if (hasPulledOnce.current) return;
    hasPulledOnce.current = true;
    if (Date.now() - lastPulledAtRef.current < OPEN_PULL_SKIP_MS) return;
    (async () => {
      const merged = await syncRefs.current.pullNow();
      // Still the first page: no place came, and a push may have been held back.
      if (!merged || isFirstOpenPage(getConfig(bookKey))) {
        dirtyRef.current = true;
        await syncRefs.current.pushNow();
      }
      await Promise.all([syncRefs.current.pushBookCoverNow(), syncRefs.current.pushBookFileNow()]);
    })();
  }, [isReady, progress?.location]);

  // Auto-push on progress changes (debounced; the dirty check short-circuits).
  useEffect(() => {
    if (!isReady) return;
    if (!progress?.location) return;
    markDirtyAndSchedule();
  }, [isReady, progress?.location, markDirtyAndSchedule]);

  // Applying the book's own CSS (#8245) or changing its Read Aloud characters
  // turns no page, so it schedules its own push.
  useEffect(() => {
    if (!isReady || !(stylesheetsUpdatedAt || ttsRolesUpdatedAt)) return;
    markDirtyAndSchedule();
  }, [isReady, stylesheetsUpdatedAt, ttsRolesUpdatedAt, markDirtyAndSchedule]);

  // Booknote mutations: hash on length + max(updatedAt, deletedAt) so a pure
  // re-render with a fresh array reference doesn't fire a push.
  const config = getConfig(bookKey);
  const booknoteFingerprint = useMemo(() => {
    const notes = config?.booknotes ?? [];
    let max = 0;
    for (const n of notes) {
      const t = Math.max(n.updatedAt ?? 0, n.deletedAt ?? 0);
      if (t > max) max = t;
    }
    return `${notes.length}:${max}`;
  }, [config?.booknotes]);
  useEffect(() => {
    if (!isReady) return;
    // The first render after a pull populates booknotes; don't treat as an edit.
    if (Date.now() - lastPulledAtRef.current < 1_000) return;
    markDirtyAndSchedule();
  }, [isReady, booknoteFingerprint, markDirtyAndSchedule]);

  // Manual triggers: settings UI / reader-close can dispatch these.
  useEffect(() => {
    const handlePush = (event: CustomEvent) => {
      if (event.detail?.bookKey && event.detail.bookKey !== bookKey) return;
      dirtyRef.current = true;
      fileSyncedRef.current.clear();
      coverSyncedRef.current.clear();
      debouncedPush.flush();
      syncRefs.current.pushBookFileNow();
      syncRefs.current.pushBookCoverNow();
    };
    const handlePull = (event: CustomEvent) => {
      if (event.detail?.bookKey && event.detail.bookKey !== bookKey) return;
      lastPulledAtRef.current = 0;
      hasPulledOnce.current = false;
      void pullAgain();
    };
    eventDispatcher.on('push-file-sync', handlePush);
    eventDispatcher.on('pull-file-sync', handlePull);
    eventDispatcher.on('flush-file-sync', handlePush);
    return () => {
      eventDispatcher.off('push-file-sync', handlePush);
      eventDispatcher.off('pull-file-sync', handlePull);
      eventDispatcher.off('flush-file-sync', handlePush);
    };
  }, [bookKey, debouncedPush, pullAgain]);

  // Window blur ⇒ push pending changes. Window focus ⇒ pull (cooldown-gated).
  useWindowActiveChanged((isActive) => {
    if (!isReady) return;
    if (isActive) {
      if (Date.now() - lastPulledAtRef.current < PULL_COOLDOWN_MS) return;
      void pullAgain();
    } else if (dirtyRef.current) {
      debouncedPush.flush();
    }
  });

  // Flush any pending debounced push when the hook unmounts (book closed).
  useEffect(() => {
    return () => {
      debouncedPush.flush();
    };
  }, [debouncedPush]);

  return { pushNow, pullNow };
};

export default useFileSync;
