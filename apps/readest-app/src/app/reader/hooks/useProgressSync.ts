import { mergeTTSPacks } from '@/utils/ttsPacks';
import { useCallback, useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useSync } from '@/hooks/useSync';
import { BookConfig, FIXED_LAYOUT_FORMATS } from '@/types/book';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useParallelViewStore } from '@/store/parallelViewStore';
import { useReaderStore } from '@/store/readerStore';
import { getBookProgress, useBookProgress } from '@/store/readerProgressStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { mergeProofreadRules } from '@/utils/proofread';
import { resolveReferencePageCount } from '@/utils/progress';
import { serializeConfig } from '@/utils/serializer';
import { CFI } from '@/libs/document';
import { debounce } from '@/utils/debounce';
import { eventDispatcher } from '@/utils/event';
import { DEFAULT_BOOK_SEARCH_CONFIG, SYNC_PROGRESS_INTERVAL_SEC } from '@/services/constants';
import { getCFIFromXPointer, getXPointerFromCFI } from '@/utils/xcfi';
import { isCfiInLocation, isMalformedLocationCfi } from '@/utils/cfi';
import { useWindowActiveChanged } from './useWindowActiveChanged';

// Backoff schedule for the first-pull retry on book open. After these
// attempts the gate releases unconditionally so the user's progress can
// still sync out even if the server keeps timing out (high Android network
// concurrency, captive portal, transient 5xx). Total window ≈ 15.5s.
const PULL_RETRY_DELAYS_MS = [1500, 4000, 10000];

// `[current, total]` 1-based page numbers -> a 0..1 reading fraction, or
// `undefined` when the record carries no usable page count.
const getConfigFraction = (config: BookConfig): number | undefined => {
  const [current, total] = config.progress ?? [];
  if (!current || !total || total <= 0) return undefined;
  const fraction = current / total;
  return Number.isFinite(fraction) ? Math.min(fraction, 1) : undefined;
};

// A sibling copy's reading fraction must beat the local position by this margin
// before we jump to it, so re-pagination jitter between re-packaged copies of
// the same book (same metaHash, different book_hash) doesn't ping-pong the
// reader on every open (#5859).
const SIBLING_FORWARD_EPSILON = 0.002;

export const useProgressSync = (bookKey: string) => {
  const _ = useTranslation();
  // Per-field selectors avoid subscribing this hook's host (FoliateViewer)
  // to the WHOLE bookDataStore — saveConfig writes booksData on every
  // throttled save and would otherwise re-render the entire reader subtree.
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const recreateViewer = useReaderStore((s) => s.recreateViewer);
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const { syncedConfigs, syncConfigs } = useSync(bookKey);
  const { user } = useAuth();
  // Reactive subscription on this book's progress so the effects below
  // (auto-push debounce, initial pull) re-run when the user turns the
  // page. Reads from readerProgressStore, not readerStore — see
  // store/readerProgressStore.ts for why this split exists.
  const progress = useBookProgress(bookKey);

  const configPulled = useRef(false);
  const hasPulledConfigOnce = useRef(false);
  const initialPullConfig = useRef<{ location: BookConfig['location']; updatedAt: number } | null>(
    null,
  );
  const pullAttempt = useRef(0);
  const pullInFlight = useRef(false);
  const applyingPull = useRef(false);
  const unresolvedCloudPosition = useRef(false);
  const closingReader = useRef(false);
  const readerMounted = useRef(false);
  const resumePendingProgress = useRef(false);
  const pendingResumePull = useRef(false);
  const pullRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPush = useRef<Promise<void>>(Promise.resolve());
  const pendingFlush = useRef<Promise<void> | null>(null);
  const ownsReadingPosition = () => {
    const viewState = useReaderStore.getState().getViewState(bookKey);
    return readerMounted.current && !!viewState && viewState.isPrimary !== false;
  };

  const clearPendingPullRetry = () => {
    if (pullRetryTimer.current !== null) {
      clearTimeout(pullRetryTimer.current);
      pullRetryTimer.current = null;
    }
  };

  const pushConfig = async (bookKey: string, config: BookConfig | null, retry = true) => {
    const book = getBookData(bookKey)?.book;
    if (!config || !book || !user || !ownsReadingPosition()) return;
    const bookHash = book.hash;
    const metaHash = book.metaHash;
    const pending = config.pendingReadestPosition;
    const sent = { ...config, ...pending };
    const sameLocalPosition = !pending && config.readestPosition?.location === config.location;
    if (sent.location && !pending && !sameLocalPosition && !FIXED_LAYOUT_FORMATS.has(book.format)) {
      try {
        const view = getView(bookKey);
        const contents = view?.renderer.getContents() ?? [];
        const content =
          contents.find((entry) => entry.index === view?.renderer.primaryIndex) ?? contents[0];
        // A closed renderer may have dropped its sections before the position is sent.
        const location = await getXPointerFromCFI(
          sent.location,
          content?.doc,
          content?.index || 0,
          getBookData(bookKey)?.bookDoc ?? undefined,
          book.format,
        );
        sent.xpointer = location.xpointer;
      } catch (error) {
        sent.xpointer = '';
        console.warn('Failed to convert CFI to XPointer', error);
      }
      if (getConfig(bookKey) === config && config.location === sent.location) {
        config.xpointer = sent.xpointer;
      }
    }
    const newConfig = { ...sent, bookHash, metaHash };
    const compressedConfig = JSON.parse(
      serializeConfig(newConfig, settings.globalViewSettings, DEFAULT_BOOK_SEARCH_CONFIG),
    );
    delete compressedConfig.booknotes;
    delete compressedConfig.audiobook;
    delete compressedConfig.readestPosition;
    delete compressedConfig.pendingReadestPosition;
    compressedConfig.readestPositionBase = config.readestPosition?.revision ?? null;
    if (sameLocalPosition && config.readestPosition) {
      delete compressedConfig.location;
      delete compressedConfig.xpointer;
      delete compressedConfig.progress;
    }
    if (!sameLocalPosition && !pending && sent.location) {
      const latest = getConfig(bookKey);
      if (!latest || latest.readestPosition?.revision !== config.readestPosition?.revision) return;
      const pendingReadestPosition = {
        location: sent.location,
        xpointer: sent.xpointer,
        progress: sent.progress,
      };
      // Keep the attempted position even if the next reader opens before this request replies.
      setConfig(bookKey, { pendingReadestPosition });
      await saveConfig(envConfig, bookKey, { ...latest, pendingReadestPosition }, settings);
    }
    // The /api/sync POST handler piggybacks books.progress + books.updated_at
    // off this configs push (saves the separate syncBooks round-trip that
    // used to keep the library record fresh while a reader stayed open —
    // see issue #4198). useBooksSync still seeds new books rows when the
    // user is on the library page.
    const rows = await syncConfigs([compressedConfig], bookHash, metaHash, 'push');
    const latestAtReply = getConfig(bookKey);
    if (
      !ownsReadingPosition() ||
      !latestAtReply ||
      latestAtReply.readestPosition?.revision !== config.readestPosition?.revision
    ) {
      return;
    }
    const current = rows?.find((row) => row.bookHash === bookHash);
    if (!current?.readestPosition) return;
    const sameCloudAnchor =
      current.readestPosition.cloudLocation === config.readestPosition?.cloudLocation &&
      current.readestPosition.cloudXpointer === config.readestPosition?.cloudXpointer;
    const confirmedPosition =
      !sameLocalPosition &&
      current.location === sent.location &&
      (current.xpointer || '') === (sent.xpointer || '');
    const unchangedLocalPageCount =
      latestAtReply.viewSettings?.referencePageCount === config.viewSettings?.referencePageCount;
    const applied = await applyRemoteProgress(
      [current],
      true,
      confirmedPosition ? sent.location : undefined,
      unchangedLocalPageCount,
    );
    if (!applied) {
      configPulled.current = false;
      void pullWithRetry();
      return;
    }
    if (unresolvedCloudPosition.current) return;
    const latest = getConfig(bookKey);
    const cloudCount = current.readestPosition.cloudReferencePageCount;
    const localCount = latest?.viewSettings?.referencePageCount ?? 0;
    const pendingCount = cloudCount !== undefined && localCount > 0 && localCount !== cloudCount;
    const bookRules = (value: BookConfig) =>
      (value.viewSettings?.proofreadRules ?? []).filter((rule) => rule.scope !== 'library');
    const pendingRules =
      latest && JSON.stringify(bookRules(latest)) !== JSON.stringify(bookRules(current));
    if (
      retry &&
      latest?.readestPosition?.revision === current.readestPosition.revision &&
      ((latest.location !== latest.readestPosition.location &&
        (sameCloudAnchor || (pending && confirmedPosition))) ||
        pendingCount ||
        pendingRules)
    ) {
      await pushConfig(bookKey, latest, false);
    }
  };

  const pullConfig = async (bookKey: string) => {
    const book = getBookData(bookKey)?.book;
    if (!user || !book) return;
    const bookHash = bookKey.split('-')[0]!;
    const metaHash = book.metaHash;
    await syncConfigs([], bookHash, metaHash, 'pull');
  };

  const runPendingResumePull = () => {
    // Wait for both the request and its React-delivered result so the old
    // response cannot close the new pull's gate.
    if (!pendingResumePull.current || pullInFlight.current || !configPulled.current) return false;
    configPulled.current = false;
    clearPendingPullRetry();
    void pullWithRetry();
    return true;
  };

  // Drives the pull on book open. A successful pull is signalled by the
  // [syncedConfigs] effect below flipping `configPulled.current` to true and
  // clearing the retry state — so this function just kicks off the next
  // pull and (re)schedules a retry. If the gate is still closed after
  // PULL_RETRY_DELAYS_MS is exhausted, release it unconditionally so the
  // user's auto-push isn't blocked by a server outage. Re-entry while a
  // pull is in flight or a retry timer is pending is a no-op.
  const pullWithRetry = useCallback(async () => {
    if (configPulled.current) return;
    if (pullInFlight.current || applyingPull.current) return;
    if (pullRetryTimer.current !== null) return;
    pendingResumePull.current = false;
    pullInFlight.current = true;
    try {
      await pullConfig(bookKey);
    } finally {
      pullInFlight.current = false;
    }
    if (runPendingResumePull()) return;
    if (configPulled.current) return;
    if (pullAttempt.current >= PULL_RETRY_DELAYS_MS.length) {
      // Best-effort release. The server-side last-writer-wins compare still
      // protects the cross-device case (a stale local push with an older
      // updated_at will lose to a fresher server record).
      configPulled.current = true;
      initialPullConfig.current = null;
      return;
    }
    const delay = PULL_RETRY_DELAYS_MS[pullAttempt.current]!;
    pullAttempt.current += 1;
    pullRetryTimer.current = setTimeout(() => {
      pullRetryTimer.current = null;
      if (!configPulled.current) pullWithRetry();
    }, delay);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  const syncConfig = async () => {
    if (!configPulled.current || unresolvedCloudPosition.current) {
      configPulled.current = false;
      if (!closingReader.current) void pullWithRetry();
    } else {
      // Skip pushes while previewing a deep-link target — the position in
      // memory reflects the annotation, not what the user is actually reading.
      if (useReaderStore.getState().getViewState(bookKey)?.previewMode) return;
      const config = getConfig(bookKey);
      if (config?.progress && config.progress[0] > 0) {
        await pushConfig(bookKey, config);
      }
    }
  };

  const queuePush = () => {
    pendingPush.current = pendingPush.current.then(syncConfig).catch((error) => {
      console.error('Failed to sync reading position', error);
    });
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleAutoSync = useCallback(debounce(queuePush, SYNC_PROGRESS_INTERVAL_SEC * 1000), []);

  // Save the position before pushing it. The auto-save stamps updatedAt ~1.5s
  // after the last turn and the server keeps its row on a tie, so a push inside
  // that window was dropped and the next open jumped back to the old,
  // further position (#7041). Resolves once the push has reached the server.
  const flushPush = () => {
    if (pendingFlush.current) return pendingFlush.current;
    const flush = (async () => {
      // Hold a scheduled push until the save lands: one that came due while
      // the save is on disk would carry the old updatedAt.
      const pushDue = handleAutoSync.pending();
      handleAutoSync.cancel();
      await eventDispatcher.dispatch('flush-progress-save', { bookKey });
      const config = getConfig(bookKey);
      if (
        pushDue ||
        closingReader.current ||
        (config?.location && config.readestPosition?.location !== config.location)
      ) {
        queuePush();
      }
      await pendingPush.current;
    })();
    pendingFlush.current = flush;
    const clear = () => {
      if (pendingFlush.current === flush) pendingFlush.current = null;
    };
    flush.then(clear, clear);
    return flush;
  };

  const handleSyncBookProgress = async (event: CustomEvent) => {
    const { bookKey: syncBookKey, closing } = event.detail;
    if (syncBookKey === bookKey) {
      closingReader.current = Boolean(closing);
      // Flush any pending debounced push first so the latest local progress
      // reaches the cloud before we (re)pull. This covers the book-close case
      // (issue #4532): the reader can tear down inside the SYNC_PROGRESS_INTERVAL_SEC
      // auto-sync window, which would otherwise drop the pending push and leave
      // other devices on the previous cloud-synced position. Must run while the
      // gate below is still open so syncConfig takes the push branch.
      await flushPush();
      if (closing) return;
      // Manual pull-to-refresh: tear down any prior retry chain so the new
      // attempt starts fresh, rather than being short-circuited by the
      // "retry already pending" guard in pullWithRetry.
      configPulled.current = false;
      pullAttempt.current = 0;
      clearPendingPullRetry();
      await pullWithRetry();
    }
  };

  const handleActiveChanged = (isActive: boolean) => {
    if (!user || !progress) return;
    if (!isActive) {
      void flushPush();
      return;
    }
    // The book stays mounted while Android is backgrounded. Pull again on
    // resume before a suspended auto-push can send the old local position.
    const resume = () => {
      resumePendingProgress.current = true;
      handleAutoSync.cancel();
      pendingResumePull.current = pullInFlight.current || applyingPull.current;
      configPulled.current = false;
      pullAttempt.current = 0;
      clearPendingPullRetry();
      void pullWithRetry();
    };
    // A quick return must not cancel the push the deactivation is still saving.
    (pendingFlush.current ?? pendingPush.current).then(resume, resume);
  };
  useWindowActiveChanged(handleActiveChanged);
  useEffect(() => {
    const online = () => handleActiveChanged(true);
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  });

  // Push: flush the pending push + pull when the book is closed or the user
  // taps the manual Sync button.
  useEffect(() => {
    eventDispatcher.on('sync-book-progress', handleSyncBookProgress);
    return () => {
      eventDispatcher.off('sync-book-progress', handleSyncBookProgress);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Push: auto-push progress when progress changes with a debounce
  useEffect(() => {
    if (!progress?.location || !user) return;
    handleAutoSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.location]);

  // Writing-direction detection can stamp updatedAt before the first relocate.
  useEffect(() => {
    const config = getConfig(bookKey);
    if (config && !config.updatedAt) {
      initialPullConfig.current = { location: config.location, updatedAt: 0 };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Pull: pull progress once when the book is opened, with retry on failure
  useEffect(() => {
    const config = getConfig(bookKey);
    if (!progress) return;
    if (!hasPulledConfigOnce.current && initialPullConfig.current) {
      initialPullConfig.current.location = config?.location;
    }
    // A round trip is still a reading change; returning to the initial page
    // must not revive the zero-timestamp exception while the pull is pending.
    if (initialPullConfig.current && config?.location !== initialPullConfig.current.location) {
      initialPullConfig.current = null;
    }
    if (hasPulledConfigOnce.current) return;
    hasPulledConfigOnce.current = true;
    pullWithRetry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress]);

  // Clean up any pending retry timer on unmount so it doesn't fire after the
  // reader has been torn down.
  useEffect(() => {
    readerMounted.current = true;
    return () => {
      readerMounted.current = false;
      pendingResumePull.current = false;
      clearPendingPullRetry();
    };
  }, []);

  const applyRemoteProgress = async (
    syncedConfigs: BookConfig[],
    rejectedPush = false,
    acknowledgedLocation?: string,
    preferRemotePageCount = false,
  ): Promise<boolean> => {
    const config = getConfig(bookKey);
    const book = getBookData(bookKey)?.book;
    const initialConfig = initialPullConfig.current;
    initialPullConfig.current = null;
    if (!syncedConfigs.length || !config || !book || !ownsReadingPosition()) return true;
    const mergedConfig: Partial<BookConfig> = {};
    const rememberCloudPosition = (
      position: NonNullable<BookConfig['readestPosition']>,
      progress: Partial<Pick<BookConfig, 'location' | 'progress'>> = {},
    ) => {
      Object.assign(mergedConfig, progress, {
        readestPosition: position,
        pendingReadestPosition: undefined,
      });
    };
    let refreshViewForRules = false;
    let deferPositionSync = false;

    const bookHash = bookKey.split('-')[0]!;
    const metaHash = book.metaHash;
    // OPDS re-downloads mint a NEW book_hash for a re-packaged-but-identical
    // file, so the cloud accumulates several configs for one book: the exact
    // same-book_hash config plus same-metaHash SIBLINGS from other hashes.
    // Reconcile them like importBook's mergeBooks — furthest position wins — but
    // by PROVENANCE: only the same-hash config's CFI/xpointer resolve correctly
    // in THIS file; a sibling's CFI belongs to a different-bytes file and can
    // silently mis-resolve to a section start ("reset to page one", #5859), so a
    // sibling may contribute only its reading FRACTION, forward-only. Picking
    // the first match blindly is what let a stale/cross-file config move the
    // reader backward.
    // A deleted book's cloud config outlives it (only a purge clears it, so a
    // re-download of the same file resumes), but importing another copy starts
    // fresh (mergeBooks skips deleted duplicates). As a sibling it would pull
    // that copy forward to the deleted one's position on every open.
    const { getBookByHash } = useLibraryStore.getState();
    const matches = syncedConfigs.filter(
      (c) =>
        c.bookHash === bookHash ||
        (c.metaHash === metaHash && !(c.bookHash && getBookByHash(c.bookHash)?.deletedAt)),
    );
    const matchingExact = matches.find((c) => c.bookHash === bookHash);
    if (!matchingExact && config.readestPosition?.revision) {
      rememberCloudPosition({ revision: null });
    }
    // Base config for the device-agnostic viewSettings merge below (proofread
    // rules, reference page count). Prefer the exact same-file config.
    const syncedConfig = matchingExact ?? matches[0];
    // Read-aloud packs merge as a union, with no save that would bump
    // updatedAt: recording audio must never move reading progress. Only this
    // file's config counts; a sibling hash keeps its audio in another folder.
    const ttsPacks = mergeTTSPacks(
      config.ttsPacks,
      matches.find((c) => c.bookHash === bookHash)?.ttsPacks,
    );
    if (ttsPacks && JSON.stringify(ttsPacks) !== JSON.stringify(config.ttsPacks)) {
      setConfig(bookKey, { ttsPacks });
    }
    if (syncedConfig) {
      const bookData = getBookData(bookKey);
      const view = getView(bookKey);
      const isPreviewing = () =>
        useReaderStore.getState().getViewState(bookKey)?.previewMode ?? false;
      const mirrorSameBook = (move: (view: NonNullable<ReturnType<typeof getView>>) => void) => {
        const reader = useReaderStore.getState();
        for (const key of useParallelViewStore.getState().getParallels(bookKey) ?? []) {
          if (key === bookKey || key.split('-')[0] !== bookHash) continue;
          const parallelView = getView(key);
          if (parallelView && !reader.getViewState(key)?.previewMode) move(parallelView);
        }
      };
      const announceSynced = () => {
        setHoveredBookKey(null);
        eventDispatcher.dispatch('hint', { bookKey, message: _('Reading Progress Synced') });
      };

      // The exact same-file config; its CFI/xpointer are valid in this document.
      let exactConfig = syncedConfig.bookHash === bookHash ? syncedConfig : undefined;
      // Discard a malformed synced location (an empty-start/end range CFI left by
      // the cfi-inert skip-link bug, e.g. `epubcfi(/6/24!/4,,/20/1:58)`) so it
      // can't move the reader or be persisted — a valid xpointer below can still
      // recover the real position.
      if (exactConfig?.location && isMalformedLocationCfi(exactConfig.location)) {
        exactConfig = { ...exactConfig, location: undefined };
      }
      // Only a sibling newer than this file's local AND cloud saves may move
      // it forward. Otherwise an old duplicate keeps pulling a deliberate
      // rewind (or a purged position) back to its furthest page (#7092).
      // Across different files only the reading fraction is comparable, not CFI.
      // A fresh copy can autosave its initial page before the first pull lands.
      // That timestamp is not a reading change. Once the location moves, use
      // its current timestamp so a deliberate rewind still wins.
      const localSavedAt =
        initialConfig && config.location === initialConfig.location
          ? initialConfig.updatedAt
          : (config.updatedAt ?? 0);
      const savedAt = Math.max(localSavedAt, exactConfig?.updatedAt ?? 0);
      const siblingFraction = matches
        .filter((c) => c.bookHash !== bookHash && (c.updatedAt ?? 0) > savedAt)
        .reduce((best, c) => Math.max(best, getConfigFraction(c) ?? 0), 0);
      const exactFraction = exactConfig ? (getConfigFraction(exactConfig) ?? 0) : 0;
      const localFraction = getBookProgress(bookKey)?.fraction ?? getConfigFraction(config) ?? 0;

      const followsSibling =
        view &&
        !isPreviewing() &&
        siblingFraction > exactFraction &&
        siblingFraction > localFraction + SIBLING_FORWARD_EPSILON;
      let remoteCFILocation = exactConfig?.location;
      const xpointer = exactConfig?.xpointer;
      if (xpointer && (!followsSibling || !remoteCFILocation) && view && bookData?.bookDoc) {
        const contents = view.renderer.getContents();
        const content =
          contents.find((entry) => entry.index === view.renderer.primaryIndex) ?? contents[0];
        try {
          const candidateCFI = await getCFIFromXPointer(
            xpointer,
            content?.doc,
            content?.index,
            bookData.bookDoc,
          );
          if (
            candidateCFI &&
            (!remoteCFILocation || CFI.compare(remoteCFILocation, candidateCFI) < 0)
          ) {
            remoteCFILocation = candidateCFI;
          }
        } catch (error) {
          console.warn('Failed to convert XPointer to CFI', error);
        }
      }
      deferPositionSync = Boolean(xpointer && !remoteCFILocation);
      if (deferPositionSync && view && !isPreviewing()) {
        eventDispatcher.dispatch('hint', { bookKey, message: _('Sync failed') });
      }

      if (followsSibling) {
        // A sibling copy holds the furthest position after OPDS hash-churn.
        // Apply it ONLY by fraction (goToFraction resolves by cumulative section
        // size, never by node path), so it can't collapse to a section start the
        // way a cross-file CFI would.
        if (exactConfig?.readestPosition && !deferPositionSync) {
          rememberCloudPosition({
            ...exactConfig.readestPosition,
            location: config.location,
          });
        }
        await view.goToFraction(siblingFraction);
        mirrorSameBook((parallelView) => parallelView.goToFraction(siblingFraction));
        announceSynced();
      } else if (exactConfig) {
        const configCFI = config?.location;
        const cloudPosition = exactConfig.readestPosition;
        const knownPosition = config.readestPosition;
        const cloudChanged = cloudPosition && cloudPosition.revision !== knownPosition?.revision;
        const anchorUnchanged =
          knownPosition &&
          exactConfig.location === knownPosition.cloudLocation &&
          (exactConfig.xpointer || undefined) === knownPosition.cloudXpointer;
        const pending = config.pendingReadestPosition;
        const matchingPending =
          pending &&
          pending.location === exactConfig.location &&
          (pending.xpointer || undefined) === (exactConfig.xpointer || undefined);
        const confirmedLocation =
          acknowledgedLocation ?? (matchingPending ? pending.location : undefined);
        // Reading progress applies below. Proofread (find/replace) rules merge
        // separately just after; other config fields remain device-local.
        // TODO: general config sync via a more robust profile-based solution.
        if (remoteCFILocation) {
          const remoteIsAhead = !configCFI || CFI.compare(configCFI, remoteCFILocation) < 0;
          const follow = cloudPosition
            ? cloudChanged &&
              !anchorUnchanged &&
              !confirmedLocation &&
              (Boolean(knownPosition) ||
                remoteIsAhead ||
                rejectedPush ||
                (exactConfig.updatedAt ?? 0) >= localSavedAt)
            : remoteIsAhead;
          if (
            follow &&
            configCFI !== remoteCFILocation &&
            view &&
            !closingReader.current &&
            !isPreviewing()
          ) {
            const before = view.lastLocation?.cfi;
            await view.goTo(remoteCFILocation);
            const after = view.lastLocation?.cfi;
            if (
              before &&
              after === before &&
              !isCfiInLocation(CFI.collapse(remoteCFILocation), after)
            ) {
              return false;
            }
            const location = remoteCFILocation;
            mirrorSameBook((parallelView) => parallelView.goTo(location));
            announceSynced();
          }
          if (cloudChanged && !isPreviewing()) {
            const location = closingReader.current
              ? remoteCFILocation
              : (view?.lastLocation?.cfi ?? remoteCFILocation);
            rememberCloudPosition(
              {
                ...cloudPosition,
                location:
                  confirmedLocation ??
                  (anchorUnchanged
                    ? knownPosition.location
                    : follow
                      ? location
                      : remoteCFILocation),
              },
              follow ? { location, progress: exactConfig.progress ?? config.progress } : undefined,
            );
          }
        } else if (cloudChanged && !deferPositionSync && !isPreviewing()) {
          const packSeed = exactConfig.updatedAt === 1;
          rememberCloudPosition({
            ...cloudPosition,
            location: packSeed ? undefined : configCFI,
          });
        }
      }
      // Two view settings cross devices; everything else in viewSettings stays
      // device-local. Both merges accumulate into one updatedViewSettings so a
      // pull that moves both still writes the config once.
      const liveViewSettings = getViewSettings(bookKey);
      const savedViewSettings = config.viewSettings;
      const localViewSettings =
        liveViewSettings ??
        (savedViewSettings ? { ...settings.globalViewSettings, ...savedViewSettings } : null);
      if (localViewSettings) {
        let updatedViewSettings = localViewSettings;
        let rulesChanged = false;
        // Merge book/selection-scope proofread rules from the remote config by id.
        // Library-scope rules sync via the settings replica, so they're excluded.
        // Item-level CRDT (see utils/proofread.ts) keeps a concurrent edit on
        // another device from being lost to whole-config last-writer-wins, and
        // tombstones stop a deleted rule from being resurrected by a stale peer.
        const remoteRules = (syncedConfig.viewSettings?.proofreadRules ?? []).filter(
          (r) => r.scope !== 'library',
        );
        const localRules = localViewSettings.proofreadRules ?? [];
        if (remoteRules.length || localRules.length) {
          const mergedRules = mergeProofreadRules(localRules, remoteRules);
          if (JSON.stringify(mergedRules) !== JSON.stringify(localRules)) {
            updatedViewSettings = { ...updatedViewSettings, proofreadRules: mergedRules };
            rulesChanged = true;
          }
        }
        // The reference page count describes the book's print edition, not this
        // screen, so it travels with reading state (issue #5716). Without this
        // a count typed on one device never reached the others, and the peer's
        // next push — carrying no count, because serializeConfig strips every
        // setting equal to global — erased it from the cloud row under the
        // server's whole-row last-writer-wins.
        const lastCount = config.readestPosition?.cloudReferencePageCount;
        const localCount = localViewSettings.referencePageCount ?? 0;
        const remoteCount = syncedConfig.viewSettings?.referencePageCount ?? 0;
        const localOnly =
          lastCount !== undefined && remoteCount === lastCount && localCount !== lastCount;
        const remoteOnly =
          lastCount !== undefined && localCount === lastCount && remoteCount !== lastCount;
        const mergedPageCount = resolveReferencePageCount(
          localViewSettings.referencePageCount,
          syncedConfig.viewSettings?.referencePageCount,
          remoteOnly ||
            (!localOnly &&
              (preferRemotePageCount || (syncedConfig.updatedAt ?? 0) > (config.updatedAt ?? 0))),
        );
        // Compare against the NORMALIZED local value: an unset key and a 0 both
        // mean "no count", so neither may be rewritten into the other and bump
        // updatedAt on every book open.
        if (mergedPageCount !== (localViewSettings.referencePageCount ?? 0)) {
          updatedViewSettings = { ...updatedViewSettings, referencePageCount: mergedPageCount };
        }
        if (updatedViewSettings !== localViewSettings) {
          mergedConfig.viewSettings = updatedViewSettings;
          refreshViewForRules = rulesChanged && !isPreviewing() && !closingReader.current;
        }
      }
    }
    const latest = getConfig(bookKey);
    if (
      !ownsReadingPosition() ||
      !latest ||
      latest.readestPosition?.revision !== config.readestPosition?.revision
    )
      return true;
    // An unreadable XPointer still represents real progress. A page turn must
    // fetch it again before the reader can replace it.
    unresolvedCloudPosition.current = deferPositionSync;
    if (Object.keys(mergedConfig).length) {
      if (mergedConfig.viewSettings && getViewSettings(bookKey)) {
        setViewSettings(bookKey, { ...settings.globalViewSettings, ...mergedConfig.viewSettings });
      }
      setConfig(bookKey, mergedConfig);
      await saveConfig(envConfig, bookKey, { ...latest, ...mergedConfig }, settings);
      if (refreshViewForRules && getView(bookKey)) {
        recreateViewer(envConfig, bookKey);
      }
    }
    return true;
  };

  // Pull: reconcile the position before allowing another push.
  useEffect(() => {
    if (!configPulled.current && !applyingPull.current && syncedConfigs) {
      const hadPendingPosition = Boolean(getConfig(bookKey)?.pendingReadestPosition);
      const finishPull = () => {
        configPulled.current = true;
        pullAttempt.current = 0;
        if (runPendingResumePull()) return;
        const config = getConfig(bookKey);
        if (
          !unresolvedCloudPosition.current &&
          (config?.pendingReadestPosition ||
            ((hadPendingPosition || resumePendingProgress.current) &&
              config?.readestPosition?.location !== config?.location))
        ) {
          handleAutoSync();
        }
        resumePendingProgress.current = false;
      };
      clearPendingPullRetry();
      if (!syncedConfigs.length) {
        unresolvedCloudPosition.current = false;
        initialPullConfig.current = null;
        if (ownsReadingPosition() && getConfig(bookKey)?.readestPosition?.revision) {
          setConfig(bookKey, { readestPosition: undefined, pendingReadestPosition: undefined });
        }
        finishPull();
        return;
      }
      applyingPull.current = true;
      applyRemoteProgress(syncedConfigs)
        .then((applied) => {
          applyingPull.current = false;
          if (applied === false) {
            void pullWithRetry();
            return;
          }
          finishPull();
        })
        .catch((error) => {
          applyingPull.current = false;
          console.error('Failed to apply remote progress', error);
          void pullWithRetry();
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedConfigs]);
};
