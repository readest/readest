import { useCallback, useEffect, useMemo, useRef } from 'react';
import { removeBookNoteOverlays } from '@/app/reader/utils/annotatorUtil';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { ChapterResolver, PositionResolver } from '@/services/bookorbit/annotationExchange';
import { BookOrbitClient } from '@/services/bookorbit/BookOrbitClient';
import { BookOrbitSyncStore } from '@/services/bookorbit/BookOrbitSyncStore';
import {
  isBookOrbitPassEnabled,
  type MergeNotesOptions,
  runBookOrbitNotesPass,
  type SentBookState,
} from '@/services/bookorbit/notesPass';
import { SYNC_NOTES_INTERVAL_SEC } from '@/services/constants';
import { findTocItemBS } from '@/services/nav';
import { recordExchange } from '@/services/sync/dataFlow/log';
import { useBookConfig, useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { type BookNote, FIXED_LAYOUT_FORMATS } from '@/types/book';
import { NOTE_PREFIX } from '@/types/view';
import { getIndexFromCfi } from '@/utils/cfi';
import { eventDispatcher } from '@/utils/event';
import { getCFIFromXPointer, getCFIFromXPointerRange, getXPointerFromCFI } from '@/utils/xcfi';
import { useWindowActiveChanged } from './useWindowActiveChanged';

interface CachedBookState {
  bookHash: string;
  client: BookOrbitClient;
  state: SentBookState;
}

/**
 * Per-book BookOrbit pass, mounted beside useNotesSync: match-check (lists an
 * unmatched book for manual linking), bidirectional highlight/bookmark sync
 * and the reading-status push. Positions are exchanged as KOReader xpointers,
 * so fixed-layout formats are skipped (same constraint as the koplugin path).
 */
export const useBookOrbitNotesSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const bookorbitSettings = useSettingsStore((s) => s.settings.bookorbit);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const { getView } = useReaderStore();

  const bookHash = bookKey.split('-')[0]!;
  const config = useBookConfig(bookKey);
  // Each page turn moves it; the sync passes below follow it.
  const location = useBookDataStore((s) => s.getConfig(bookKey)?.location);
  // Reading status (including 100% auto-finish) is updated in libraryStore.
  const readingStatus = useLibraryStore((s) => s.getBookByHash(bookHash)?.readingStatus);
  const readingStatusUpdatedAt = useLibraryStore(
    (s) => s.getBookByHash(bookHash)?.readingStatusUpdatedAt,
  );
  const mountedRef = useRef(true);
  const passRunning = useRef(false);
  const pendingRerun = useRef(false);
  const unmatchedHinted = useRef(false);
  const lastSentBookState = useRef<CachedBookState | null>(null);
  const lastMergedNotesRef = useRef<BookNote[] | null>(null);
  const xpointerTriedRef = useRef(new Map<string, string>());
  const lastRunAtRef = useRef(0);
  const trailingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const storeRef = useRef<BookOrbitSyncStore | null>(null);
  if (!storeRef.current && appService) {
    storeRef.current = new BookOrbitSyncStore(appService);
  }

  const client = useMemo(() => {
    return isBookOrbitPassEnabled(bookorbitSettings)
      ? new BookOrbitClient(bookorbitSettings)
      : null;
  }, [bookorbitSettings]);
  const activeConnectionRef = useRef({ bookHash, client });
  activeConnectionRef.current = { bookHash, client };

  useEffect(() => {
    lastSentBookState.current = null;
    unmatchedHinted.current = false;
    xpointerTriedRef.current.clear();
  }, [bookKey, client]);

  const populateXPointers = useCallback(
    async (notes: BookNote[]): Promise<BookNote[]> => {
      const bookData = getBookData(bookKey);
      const view = getView(bookKey);
      if (!bookData?.bookDoc || !view) return [];

      const enriched: BookNote[] = [];
      for (const note of notes) {
        if (
          (note.type === 'annotation' || note.type === 'bookmark') &&
          !note.deletedAt &&
          note.cfi &&
          !note.xpointer0
        ) {
          if (xpointerTriedRef.current.get(note.id) === note.cfi) continue;
          try {
            const contents = view.renderer.getContents();
            const primaryIndex = view.renderer.primaryIndex;
            const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
            if (content) {
              const xpResult = await getXPointerFromCFI(
                note.cfi,
                content.doc,
                content.index || 0,
                bookData.bookDoc ?? undefined,
                bookData.book?.format,
              );
              const xpointer0 = xpResult.pos0 || xpResult.xpointer;
              if (xpointer0) {
                // Re-read the latest note from the store so concurrent local
                // edits or deletions during async CFI conversion are never clobbered.
                const latest = getConfig(bookKey)?.booknotes?.find((n) => n.id === note.id);
                if (!latest || latest.deletedAt || latest.cfi !== note.cfi) continue;
                enriched.push({
                  ...latest,
                  xpointer0,
                  xpointer1: xpResult.pos1,
                  updatedAt: latest.updatedAt,
                });
              } else {
                xpointerTriedRef.current.set(note.id, note.cfi);
              }
            }
          } catch {
            // Conversion failed — cache failure for this CFI so we do not re-parse every pass.
            xpointerTriedRef.current.set(note.id, note.cfi);
          }
        }
      }
      return enriched;
    },
    [bookKey, getBookData, getConfig, getView],
  );

  // Resolve a note's chapter label from the book's table of contents. The
  // local note model stores no chapter, and BookOrbit files the annotation
  // under the chapter that arrives on the wire, so it is resolved here.
  const chapterForNote: ChapterResolver = useCallback(
    (note: BookNote) => {
      const bookDoc = getBookData(bookKey)?.bookDoc;
      const toc = bookDoc?.toc ?? [];
      return findTocItemBS(toc, note.cfi)?.label ?? null;
    },
    [bookKey, getBookData],
  );

  const resolvePosition: PositionResolver = useCallback(
    async (pos0, pos1) => {
      const bookData = getBookData(bookKey);
      const view = getView(bookKey);
      if (!bookData?.bookDoc) return null;
      try {
        let cfi: string | undefined;
        if (pos1) {
          cfi = await getCFIFromXPointerRange(pos0, pos1, bookData.bookDoc);
        } else {
          const contents = view?.renderer.getContents() ?? [];
          const primaryIndex = view?.renderer.primaryIndex;
          const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
          cfi = await getCFIFromXPointer(pos0, content?.doc, content?.index, bookData.bookDoc);
        }
        if (!cfi) return null;
        let page: number | undefined;
        if (view) {
          try {
            const progress = await view.getCFIProgress(cfi);
            if (progress) page = progress.location.current + 1;
          } catch {
            // Page resolution is best-effort.
          }
        }
        return { cfi, page, verified: true };
      } catch {
        return null;
      }
    },
    [bookKey, getBookData, getView],
  );

  const mergeNotes = useCallback(
    async (upserts: BookNote[], deleteNoteIds: string[], options?: MergeNotesOptions) => {
      if (!useLibraryStore.getState().getBookByHash(bookHash)) {
        throw new Error('Book missing from library for BookOrbit notes merge');
      }
      const view = getView(bookKey);
      const now = Date.now();

      const computeMerged = (baseNotes: BookNote[]) => {
        const prevById = new Map(baseNotes.map((note) => [note.id, note]));
        const byId = new Map(prevById);
        const changedIds = new Set<string>();
        const deletedInThisMerge = new Set<string>();

        // Apply deletes before upserts so a same-response delete + recreate at
        // the same position cleanly tombstones the old entry and revives with the new one.
        for (const noteId of deleteNoteIds) {
          const existing = byId.get(noteId);
          if (existing && !existing.deletedAt) {
            byId.set(noteId, { ...existing, deletedAt: now, updatedAt: now });
            changedIds.add(noteId);
            deletedInThisMerge.add(noteId);
          }
        }

        for (const upsert of upserts) {
          const existing = byId.get(upsert.id);
          if (options?.xpointersOnly) {
            if (
              existing &&
              !existing.deletedAt &&
              existing.cfi === upsert.cfi &&
              !existing.xpointer0 &&
              upsert.xpointer0
            ) {
              byId.set(upsert.id, {
                ...existing,
                xpointer0: upsert.xpointer0,
                xpointer1: upsert.xpointer1,
              });
              changedIds.add(upsert.id);
            }
            continue;
          }
          if (existing) {
            const deletedAt = existing.deletedAt;
            const canRevive =
              Boolean(deletedAt) &&
              !upsert.deletedAt &&
              Boolean(options?.reviveIds?.has(upsert.id)) &&
              (options?.passStart === undefined ||
                (deletedAt ?? 0) < options.passStart ||
                deletedInThisMerge.has(upsert.id));
            if ((!deletedAt && existing.updatedAt <= upsert.updatedAt) || canRevive) {
              const updatedAt =
                canRevive && options?.passStart !== undefined
                  ? Math.min(options.passStart, Math.max(existing.updatedAt, upsert.updatedAt))
                  : upsert.updatedAt;
              const merged: BookNote = {
                ...existing,
                ...upsert,
                updatedAt,
                deletedAt: upsert.deletedAt,
              };
              byId.set(upsert.id, merged);
              changedIds.add(upsert.id);
            }
          } else {
            byId.set(upsert.id, upsert);
            changedIds.add(upsert.id);
          }
        }

        return { prevById, byId, changedIds };
      };

      // Retry persistence if concurrent local booknotes edits landed while saveConfig awaited.
      for (let attempt = 0; attempt < 3; attempt++) {
        const config = getConfig(bookKey);
        if (!config) {
          throw new Error('Book config unavailable for BookOrbit notes merge');
        }
        const baseNotesRef = config.booknotes;
        const baseNotes = baseNotesRef ?? [];
        const { prevById, byId, changedIds } = computeMerged(baseNotes);
        if (changedIds.size === 0) return;

        const nextNotes = Array.from(byId.values());
        const mergeUpdatedAt = Math.max(Date.now(), (config.updatedAt ?? 0) + 1);
        const nextConfig = { ...config, booknotes: nextNotes, updatedAt: mergeUpdatedAt };
        // Persist to disk before committing Zustand state, overlays, or ACKing the server.
        await saveConfig(envConfig, bookKey, nextConfig, useSettingsStore.getState().settings);

        if (!useLibraryStore.getState().getBookByHash(bookHash)) {
          throw new Error('Book removed from library before BookOrbit notes save completed');
        }
        const latestConfig = getConfig(bookKey);
        if (!latestConfig) {
          throw new Error('Book config unavailable after BookOrbit notes save');
        }
        if (latestConfig.booknotes !== baseNotesRef) {
          if (attempt < 2) continue;
          throw new Error('Concurrent local note edits prevented persisting BookOrbit merge');
        }
        setConfig(bookKey, { booknotes: nextNotes, updatedAt: mergeUpdatedAt });
        // Capture the exact reference stored in Zustand (setConfig filters via discardUnanchoredBooknotes).
        lastMergedNotesRef.current = getConfig(bookKey)?.booknotes ?? null;

        if (view && !options?.xpointersOnly) {
          const renderedContents = view.renderer.getContents?.();
          const isSectionRendered = (index: number | null) =>
            index !== null &&
            (Array.isArray(renderedContents)
              ? renderedContents.some((content) => content.index === index)
              : index === view.renderer.primaryIndex);
          for (const noteId of changedIds) {
            const prev = prevById.get(noteId);
            const next = byId.get(noteId);
            if (prev && !prev.deletedAt && prev.type === 'annotation' && prev.cfi) {
              removeBookNoteOverlays(view, prev);
            }
            if (next && !next.deletedAt && next.type === 'annotation' && next.cfi) {
              const index = getIndexFromCfi(next.cfi);
              if (isSectionRendered(index)) {
                if (next.style) view.addAnnotation(next);
                if (next.note && next.note.trim().length > 0) {
                  view.addAnnotation({ ...next, value: `${NOTE_PREFIX}${next.cfi}` });
                }
              }
            }
          }
        }
        return;
      }
    },
    [bookHash, bookKey, envConfig, getConfig, setConfig, saveConfig, getView],
  );

  const runPass = useCallback(async () => {
    const store = storeRef.current;
    if (!client || !store) return;
    const { settings } = useSettingsStore.getState();
    const bookorbit = settings.bookorbit;
    if (!isBookOrbitPassEnabled(bookorbit)) return;

    const bookData = getBookData(bookKey);
    const book = bookData?.book;
    const config = getConfig(bookKey);
    if (!book || !bookData?.bookDoc || !config?.location) return;
    if (FIXED_LAYOUT_FORMATS.has(book.format)) return;
    if (passRunning.current) {
      pendingRerun.current = true;
      return;
    }

    passRunning.current = true;
    const notes = { connector: 'bookorbit', kind: 'notes', bookTitle: book.title } as const;
    const counts = { pushed: 0, pulled: 0 };
    try {
      const latestBook = useLibraryStore.getState().getBookByHash(book.hash);
      const cachedState = lastSentBookState.current;
      const validCachedState =
        cachedState && cachedState.bookHash === book.hash && cachedState.client === client
          ? cachedState.state
          : null;
      await runBookOrbitNotesPass(
        {
          client,
          store,
          book: {
            hash: book.hash,
            title: book.title,
            author: book.author,
            readingStatus: latestBook ? latestBook.readingStatus : book.readingStatus,
            readingStatusUpdatedAt: latestBook
              ? latestBook.readingStatusUpdatedAt
              : book.readingStatusUpdatedAt,
          },
          getNotes: () => getConfig(bookKey)?.booknotes ?? [],
          mergeNotes,
          resolvePosition,
          populateXPointers,
          chapterForNote,
          syncNotes: bookorbit.syncNotes,
          syncBookStates: bookorbit.syncBookStates,
          now: () => Date.now(),
          lastSentBookState: validCachedState,
          onBookStateSent: (state) => {
            lastSentBookState.current = { bookHash: book.hash, client, state };
          },
          onUnmatched: () => {
            if (
              unmatchedHinted.current ||
              !mountedRef.current ||
              activeConnectionRef.current.client !== client ||
              activeConnectionRef.current.bookHash !== bookHash
            )
              return;
            unmatchedHinted.current = true;
            // Until it is linked, BookOrbit rejects this book's progress and
            // stats too, so this needs to be seen, not a 2-second header hint.
            eventDispatcher.dispatch('toast', {
              type: 'warning',
              timeout: 8000,
              message: _(
                'Book not found in BookOrbit. Link it under Unmatched KOReader Books in BookOrbit to sync it.',
              ),
            });
          },
        },
        counts,
      );
      recordExchange(notes, counts);
    } catch (error) {
      console.warn('[BookOrbit] notes sync failed', error);
      // One exchange carries both ways, so a failure stops both.
      recordExchange(notes, counts, error instanceof Error ? error.message : String(error));
    } finally {
      passRunning.current = false;
      if (pendingRerun.current) {
        pendingRerun.current = false;
        void runPassRef.current();
      }
    }
  }, [
    bookKey,
    client,
    getBookData,
    getConfig,
    mergeNotes,
    resolvePosition,
    populateXPointers,
    chapterForNote,
    _,
  ]);

  const runPassRef = useRef(runPass);
  useEffect(() => {
    runPassRef.current = runPass;
  }, [runPass]);

  const cancelTrailingPass = useCallback(() => {
    if (trailingTimerRef.current !== null) {
      clearTimeout(trailingTimerRef.current);
      trailingTimerRef.current = null;
    }
  }, []);

  const throttledPass = useCallback(() => {
    const intervalMs = SYNC_NOTES_INTERVAL_SEC * 1000;
    const now = Date.now();
    const remaining = intervalMs - (now - lastRunAtRef.current);
    if (remaining <= 0) {
      cancelTrailingPass();
      lastRunAtRef.current = now;
      if (mountedRef.current) void runPassRef.current();
      return;
    }
    if (trailingTimerRef.current === null) {
      trailingTimerRef.current = setTimeout(() => {
        trailingTimerRef.current = null;
        lastRunAtRef.current = Date.now();
        if (mountedRef.current) void runPassRef.current();
      }, remaining);
    }
  }, [cancelTrailingPass]);

  const prevTriggerRef = useRef<{
    client: BookOrbitClient | null;
    location: string | undefined;
    booknotes: BookNote[] | undefined;
    readingStatus: typeof readingStatus;
    readingStatusUpdatedAt: typeof readingStatusUpdatedAt;
  } | null>(null);

  useEffect(() => {
    const prev = prevTriggerRef.current;
    prevTriggerRef.current = {
      client,
      location,
      booknotes: config?.booknotes,
      readingStatus,
      readingStatusUpdatedAt,
    };
    if (!client || !location) return;
    // Skip self-triggered reruns caused solely by mergeNotes writing booknotes.
    if (
      prev &&
      prev.client === client &&
      prev.location === location &&
      prev.readingStatus === readingStatus &&
      prev.readingStatusUpdatedAt === readingStatusUpdatedAt &&
      config?.booknotes === lastMergedNotesRef.current
    ) {
      return;
    }
    throttledPass();
  }, [client, location, config?.booknotes, readingStatus, readingStatusUpdatedAt, throttledPass]);

  useWindowActiveChanged((isActive) => {
    if (!isActive) {
      cancelTrailingPass();
      void runPassRef.current();
    }
  });

  useEffect(() => {
    mountedRef.current = true;
    const onPageHide = () => {
      cancelTrailingPass();
      void runPassRef.current();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      mountedRef.current = false;
      cancelTrailingPass();
      window.removeEventListener('pagehide', onPageHide);
      void runPassRef.current();
    };
  }, [cancelTrailingPass]);
};
