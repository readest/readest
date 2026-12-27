import { mergeTTSPacks } from '@/utils/ttsPacks';
import { pickNewerTTSRoles } from '@/utils/ttsRoles';
import { useCallback, useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useSync } from '@/hooks/useSync';
import { BookConfig, FIXED_LAYOUT_FORMATS } from '@/types/book';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { getBookProgress, useBookProgress } from '@/store/readerProgressStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { mergeProofreadRules } from '@/utils/proofread';
import { resolveReferencePageCount } from '@/utils/progress';
import { pickNewerUserStylesheets } from '@/utils/userStylesheets';
import { serializeConfig } from '@/utils/serializer';
import { CFI } from '@/libs/document';
import { debounce } from '@/utils/debounce';
import { eventDispatcher } from '@/utils/event';
import { DEFAULT_BOOK_SEARCH_CONFIG, SYNC_PROGRESS_INTERVAL_SEC } from '@/services/constants';
import { getCFIFromXPointer, getXPointerFromCFI } from '@/utils/xcfi';
import { getIndexFromCfi, isMalformedLocationCfi } from '@/utils/cfi';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { lacksArticle } from '@/services/rss/feedReader';
import { awaitsFeedUpdate, showFeedUpdate } from '../utils/feedUpdate';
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

// Books that loaded again before their reader moved or a place was pulled.
const unmoved = new Set<string>();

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
  const stylesheetsUpdatedAt = useReaderStore(
    (s) => s.getViewSettings(bookKey)?.userStylesheetsUpdatedAt,
  );
  const ttsRolesUpdatedAt = useReaderStore((s) => s.getViewSettings(bookKey)?.ttsRoles?.updatedAt);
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
  const pendingResumePull = useRef(false);
  const pullRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPush = useRef<Promise<void>>(Promise.resolve());
  const pendingFlush = useRef<Promise<void> | null>(null);
  // The cloud row as this reader last saw it, and every updatedAt it pushed.
  // A row coming back with neither is news from another device (#8129).
  const cloudConfig = useRef<BookConfig | undefined>(undefined);
  const pushedUpdatedAts = useRef(new Set<number>());
  // Its position is in a feed article that an update can still bring here.
  const awaitsArticle = useRef(false);

  const clearPendingPullRetry = () => {
    if (pullRetryTimer.current !== null) {
      clearTimeout(pullRetryTimer.current);
      pullRetryTimer.current = null;
    }
  };

  const pushConfig = async (bookKey: string, config: BookConfig | null) => {
    const book = getBookData(bookKey)?.book;
    if (!config || !book || !user) return;
    const bookHash = book.hash;
    const metaHash = book.metaHash;
    const newConfig = { ...config, bookHash, metaHash };
    const compressedConfig = JSON.parse(
      serializeConfig(newConfig, settings.globalViewSettings, DEFAULT_BOOK_SEARCH_CONFIG),
    );
    delete compressedConfig.booknotes;
    delete compressedConfig.audiobook;
    // List the rows the server can hold as far as this reader knows: the one it
    // last returned and this reader's last pushes (two of them can commit in
    // either order). The server keeps any other row, which only another device
    // can have saved, and an empty list keeps any row at all.
    const seen = cloudConfig.current?.updatedAt;
    const own = [...pushedUpdatedAts.current].slice(-8);
    compressedConfig.baseUpdatedAts = seen && !own.includes(seen) ? [seen, ...own] : own;
    if (config.updatedAt) pushedUpdatedAts.current.add(config.updatedAt);
    // The /api/sync POST handler piggybacks books.progress + books.updated_at
    // off this configs push (saves the separate syncBooks round-trip that
    // used to keep the library record fresh while a reader stayed open —
    // see issue #4198). useBooksSync still seeds new books rows when the
    // user is on the library page.
    await syncConfigs([compressedConfig], bookHash, metaHash, 'push');
  };

  const pullConfig = async (bookKey: string) => {
    const book = getBookData(bookKey)?.book;
    if (!book) return;
    if (isFeedBook(book)) {
      // This is also what shows a feed's new articles, signed in or not. Only a
      // position in one of them waits: a late pull would move a reader who has
      // gone back since. A book that loads again pulls from its new viewer.
      const shown = showFeedUpdate(envConfig, bookKey);
      if (awaitsArticle.current && !(await shown)) return;
    }
    if (!user) return;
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
    if (pullInFlight.current) return;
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
      // It would win over the place that waited for its article, which a push
      // names as seen: go there first.
      if (awaitsArticle.current && cloudConfig.current) {
        awaitsArticle.current = false;
        applyRemoteProgress([cloudConfig.current]).catch((error) => {
          console.error('Failed to apply remote progress', error);
        });
      }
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
    if (!configPulled.current) {
      pullWithRetry();
    } else {
      // Skip pushes while previewing a deep-link target — the position in
      // memory reflects the annotation, not what the user is actually reading.
      if (useReaderStore.getState().getViewState(bookKey)?.previewMode) return;
      const config = getConfig(bookKey);
      const view = getView(bookKey);
      const book = getBookData(bookKey)?.book;
      if (config && book && config.progress && config.progress[0] > 0) {
        try {
          const contents = view?.renderer.getContents() ?? [];
          const primaryIndex = view?.renderer.primaryIndex;
          const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
          // The close-time push runs after the views are destroyed, even after
          // the view state is cleared: load the section from the book then, or
          // the previous push's XPointer goes out beside the new location and
          // the next pull, which takes the further of the two, jumps back to
          // it (#7041).
          if (!FIXED_LAYOUT_FORMATS.has(book.format)) {
            const xpointerResult = await getXPointerFromCFI(
              config.location!,
              content?.doc,
              content?.index || 0,
              getBookData(bookKey)?.bookDoc ?? undefined,
              book.format,
            );
            config.xpointer = xpointerResult.xpointer;
          }
        } catch (error) {
          // Don't send the previous push's XPointer beside the new location:
          // the next pull would jump to it. Readers and the koplugin skip ''.
          if (config.location) config.xpointer = '';
          console.warn('Failed to convert CFI to XPointer', error);
        }
        await pushConfig(bookKey, config);
      }
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleAutoSync = useCallback(
    debounce(() => {
      pendingPush.current = syncConfig();
    }, SYNC_PROGRESS_INTERVAL_SEC * 1000),
    [],
  );

  // Save the position before pushing it. The auto-save stamps updatedAt ~1.5s
  // after the last turn and the server keeps its row on a tie, so a push inside
  // that window was dropped and the next open jumped back to the old,
  // further position (#7041). Resolves once the push has reached the server.
  const flushPush = () => {
    const flush = (async () => {
      // Hold a scheduled push until the save lands: one that came due while
      // the save is on disk would carry the old updatedAt.
      const pushDue = handleAutoSync.pending();
      handleAutoSync.cancel();
      await eventDispatcher.dispatch('flush-progress-save', { bookKey });
      if (pushDue) pendingPush.current = syncConfig();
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
    const { bookKey: syncBookKey } = event.detail;
    if (syncBookKey === bookKey) {
      // Flush any pending debounced push first so the latest local progress
      // reaches the cloud before we (re)pull. This covers the book-close case
      // (issue #4532): the reader can tear down inside the SYNC_PROGRESS_INTERVAL_SEC
      // auto-sync window, which would otherwise drop the pending push and leave
      // other devices on the previous cloud-synced position. Must run while the
      // gate below is still open so syncConfig takes the push branch.
      await flushPush();
      // Manual pull-to-refresh: tear down any prior retry chain so the new
      // attempt starts fresh, rather than being short-circuited by the
      // "retry already pending" guard in pullWithRetry.
      configPulled.current = false;
      pullAttempt.current = 0;
      clearPendingPullRetry();
      await pullWithRetry();
    }
  };

  useWindowActiveChanged((isActive) => {
    if (!user || !progress) return;
    if (!isActive) {
      void flushPush();
      return;
    }
    // The book stays mounted while Android is backgrounded. Pull again on
    // resume before a suspended auto-push can send the old local position.
    const resume = () => {
      handleAutoSync.cancel();
      pendingResumePull.current = pullInFlight.current;
      configPulled.current = false;
      pullAttempt.current = 0;
      clearPendingPullRetry();
      void pullWithRetry();
    };
    // A quick return must not cancel the push the deactivation is still saving.
    if (pendingFlush.current) pendingFlush.current.then(resume, resume);
    else resume();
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

  // Push: auto-push progress when progress changes with a debounce, and when
  // the book's own CSS is applied (#8245) or its Read Aloud characters change,
  // which turns no page.
  useEffect(() => {
    if (!progress?.location || !user) return;
    handleAutoSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.location, stylesheetsUpdatedAt, ttsRolesUpdatedAt]);

  // Writing-direction detection can stamp updatedAt before the first relocate.
  useEffect(() => {
    const config = getConfig(bookKey);
    const loadedAgain = unmoved.delete(bookKey);
    const book = getBookData(bookKey)?.book;
    // Opening a feed for the first time stamps its config before this runs.
    const isNewFeed = !!book && isFeedBook(book) && !config?.location;
    if (config && (!config.updatedAt || isNewFeed || loadedAgain)) {
      initialPullConfig.current = { location: config.location, updatedAt: 0 };
    }
    return () => {
      if (initialPullConfig.current) unmoved.add(bookKey);
    };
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
    return () => {
      pendingResumePull.current = false;
      clearPendingPullRetry();
    };
  }, []);

  // A few view settings cross devices; everything else in viewSettings
  // stays device-local. The merges accumulate into one updatedViewSettings
  // so a pull that moves several still writes the config once.
  const applyRemoteViewSettings = async (syncedConfig: BookConfig) => {
    const config = getConfig(bookKey);
    const localViewSettings = getViewSettings(bookKey);
    if (!config || !localViewSettings) return;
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
    const mergedPageCount = resolveReferencePageCount(
      localViewSettings.referencePageCount,
      syncedConfig.viewSettings?.referencePageCount,
      (syncedConfig.updatedAt ?? 0) > (config.updatedAt ?? 0),
    );
    // Compare against the NORMALIZED local value: an unset key and a 0 both
    // mean "no count", so neither may be rewritten into the other and bump
    // updatedAt on every book open.
    if (mergedPageCount !== (localViewSettings.referencePageCount ?? 0)) {
      updatedViewSettings = { ...updatedViewSettings, referencePageCount: mergedPageCount };
    }
    // The book's own custom CSS (#8245), on its own clock.
    const stylesheets = pickNewerUserStylesheets(
      localViewSettings,
      syncedConfig.viewSettings,
      settings.globalViewSettings,
    );
    if (stylesheets) updatedViewSettings = { ...updatedViewSettings, ...stylesheets };
    // Its Read Aloud characters, on theirs.
    const ttsRoles = pickNewerTTSRoles(
      localViewSettings.ttsRoles,
      syncedConfig.viewSettings?.ttsRoles,
    );
    if (ttsRoles) updatedViewSettings = { ...updatedViewSettings, ttsRoles };
    if (updatedViewSettings !== localViewSettings) {
      setViewSettings(bookKey, updatedViewSettings);
      // What the store made of it: a second pane's look isn't the book's.
      const updatedConfig = { ...getConfig(bookKey)!, updatedAt: Date.now() };
      await saveConfig(envConfig, bookKey, updatedConfig, settings);
      // Refresh a live view so merged rules take effect immediately; a
      // not-yet-rendered view picks them up from viewSettings on first
      // render. Skip while previewing a deep-link target. Only a rule
      // change needs this; new stylesheets restyle the view in place, and
      // the footer reads the page count straight off viewSettings on its
      // next render.
      const isPreview = useReaderStore.getState().getViewState(bookKey)?.previewMode;
      if (rulesChanged && getView(bookKey) && !isPreview) {
        recreateViewer(envConfig, bookKey);
      }
    }
  };

  // A feed CFI encodes a stable article slot. Only the rendered sections give
  // reading order, and a peer may already have an article we haven't loaded.
  const isAhead = (from: string | undefined, to: string) => {
    const data = getBookData(bookKey);
    if (!data?.book || !isFeedBook(data.book)) return !from || CFI.compare(from, to) < 0;

    const indexOf = (cfi: string) => {
      const id = String(getIndexFromCfi(cfi));
      return data.bookDoc?.sections.findIndex((section) => section.id === id) ?? -1;
    };
    const target = indexOf(to);
    if (target < 0) return false;
    if (!from) return true;
    const current = indexOf(from);
    if (current < 0) return true;
    return current === target ? CFI.compare(from, to) < 0 : current < target;
  };

  const applyRemoteProgress = async (syncedConfigs: BookConfig[]) => {
    const config = getConfig(bookKey);
    const book = getBookData(bookKey)?.book;
    const initialConfig = initialPullConfig.current;
    initialPullConfig.current = null;
    if (!syncedConfigs || syncedConfigs.length === 0 || !config || !book) return;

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
    // Base config for the device-agnostic viewSettings merge below (proofread
    // rules, reference page count). Prefer the exact same-file config.
    const syncedConfig = matches.find((c) => c.bookHash === bookHash) ?? matches[0];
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

      if (
        view &&
        !isPreviewing() &&
        siblingFraction > exactFraction &&
        siblingFraction > localFraction + SIBLING_FORWARD_EPSILON
      ) {
        // A sibling copy holds the furthest position after OPDS hash-churn.
        // Apply it ONLY by fraction (goToFraction resolves by cumulative section
        // size, never by node path), so it can't collapse to a section start the
        // way a cross-file CFI would.
        view.goToFraction(siblingFraction);
        announceSynced();
      } else if (exactConfig) {
        const configCFI = config?.location;
        let remoteCFILocation = exactConfig.location;
        const xpointer = exactConfig.xpointer;
        let xpointerUnresolved = false;
        if (xpointer && view && bookData && bookData.bookDoc) {
          const pContents = view.renderer.getContents();
          const pIdx = view.renderer.primaryIndex;
          const content = pContents.find((x) => x.index === pIdx) ?? pContents[0];
          try {
            const candidateCFI = await getCFIFromXPointer(
              xpointer,
              content?.doc,
              content?.index,
              bookData.bookDoc,
            );
            if (isAhead(remoteCFILocation, candidateCFI)) {
              remoteCFILocation = candidateCFI;
            }
          } catch (error) {
            // Never let one unconvertible XPointer reject the whole pull — the
            // proofread merge below still has to run, and swallowing the rest
            // silently is what let the debounced auto-push overwrite a newer
            // remote position with the local one (#5625).
            console.warn('Failed to convert XPointer to CFI', error);
            xpointerUnresolved = true;
          }
        }
        // Reading progress applies below. Proofread (find/replace) rules merge
        // separately just after; other config fields remain device-local.
        // TODO: general config sync via a more robust profile-based solution.
        if (remoteCFILocation) {
          // A feed's first page is no place to keep: articles another device
          // synced can go in before it (#9348).
          const isBeforeFirstPage =
            isFeedBook(book) &&
            !!configCFI &&
            configCFI === initialConfig?.location &&
            isAhead(undefined, remoteCFILocation) &&
            isAhead(remoteCFILocation, configCFI);
          const remoteIsAhead = isAhead(configCFI, remoteCFILocation) || isBeforeFirstPage;
          // While previewing a deep-link target, do NOT yank the view to the
          // remote position — the user came here to look at a specific
          // annotation. The local config still gets updated; the next open
          // resolves to the synced position normally.
          if (remoteIsAhead && view && !isPreviewing()) {
            view.goTo(remoteCFILocation);
            announceSynced();
          }
        } else if (xpointerUnresolved) {
          // No CFI anywhere and the XPointer didn't resolve. The koplugin's
          // [page, total] is CREngine's own pagination, so jumping by it is a
          // guess that routinely lands in the wrong chapter — worse than not
          // syncing (#5980). Stay put and say so. #5625's real damage was the
          // debounced auto-push overwriting the newer remote position with the
          // local one; that is prevented by the pull continuing below (the
          // config still merges), not by moving the reader.
          if (view && !isPreviewing()) {
            eventDispatcher.dispatch('hint', { bookKey, message: _('Sync failed') });
          }
        } else if (
          isFeedBook(book) &&
          !exactConfig.progress &&
          (exactConfig.updatedAt ?? 0) > localSavedAt
        ) {
          // Only a purge leaves a row with no position at all. Start over, or
          // this device's old position goes back to the one that purged (#9348).
          if (view && !isPreviewing()) view.goToFraction(0);
        }
      }
      await applyRemoteViewSettings(syncedConfig);
    }
  };

  // Whether a cloud place is in a feed article that an update can still bring.
  const isComing = (location: BookConfig['location']) => {
    const { book, bookDoc } = getBookData(bookKey) ?? {};
    return (
      !!location &&
      !!book &&
      isFeedBook(book) &&
      !!bookDoc &&
      lacksArticle(bookDoc, location) &&
      awaitsFeedUpdate(bookKey, bookDoc)
    );
  };

  // Pull: proccess the pulled progress, and a push answered with another
  // device's newer row
  useEffect(() => {
    if (!syncedConfigs) return;
    const cloud = syncedConfigs.find((c) => c.bookHash === bookKey.split('-')[0]);
    const seen = cloudConfig.current;
    // useSync hands the last reply out again whenever `syncing` flips, and a
    // late reply can land after a newer one: only a newer row counts.
    const updatedAt = cloud?.updatedAt ?? 0;
    const newer = updatedAt > (seen?.updatedAt ?? 0);
    if (cloud && newer) cloudConfig.current = cloud;
    // A row this reader pushed itself is not news either.
    if (configPulled.current && cloud && newer && !pushedUpdatedAts.current.has(updatedAt)) {
      awaitsArticle.current = isComing(cloud.location);
      if (awaitsArticle.current) {
        // Get the article and pull again, as after opening the book: until then
        // no one can say which place is further on.
        configPulled.current = false;
        pullAttempt.current = 0;
        void pullWithRetry();
        return;
      }
      // Follow a device that read on past where this reader last saw the
      // cloud. A re-save of that spot (another device opening the book) or a
      // rewind must not undo a move made here: send it again on the new row.
      if (!cloud.location || isAhead(seen?.location, cloud.location)) {
        applyRemoteProgress(syncedConfigs).catch((error) => {
          console.error('Failed to apply remote progress', error);
        });
      } else {
        // Its settings may still be news: changing them turns no page.
        applyRemoteViewSettings(cloud).catch((error) => {
          console.error('Failed to apply remote view settings', error);
        });
      }
      if (updatedAt < (getConfig(bookKey)?.updatedAt ?? 0)) handleAutoSync();
    } else if (!configPulled.current) {
      // The late answer to an earlier push doesn't end the wait for an article.
      if (awaitsArticle.current && updatedAt < (seen?.updatedAt ?? 0)) return;
      // Get the article first, and push nothing meanwhile: the retry pulls again.
      awaitsArticle.current = isComing(cloud?.location);
      if (awaitsArticle.current) return;
      configPulled.current = true;
      // Pull succeeded — cancel any in-flight retry chain and reset the
      // attempt counter so a future sync-book-progress event starts clean.
      pullAttempt.current = 0;
      clearPendingPullRetry();
      applyRemoteProgress(syncedConfigs).catch((error) => {
        console.error('Failed to apply remote progress', error);
      });
      runPendingResumePull();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedConfigs]);
};
