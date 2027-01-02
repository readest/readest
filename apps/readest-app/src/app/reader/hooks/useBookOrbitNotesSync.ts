import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { recordExchange } from '@/services/sync/dataFlow/log';
import type { ChapterResolver, PositionResolver } from '@/services/bookorbit/annotationExchange';
import { BookOrbitClient } from '@/services/bookorbit/BookOrbitClient';
import { BookOrbitSyncStore } from '@/services/bookorbit/BookOrbitSyncStore';
import { isBookOrbitPassEnabled, runBookOrbitNotesPass } from '@/services/bookorbit/notesPass';
import { SYNC_NOTES_INTERVAL_SEC } from '@/services/constants';
import { findTocItemBS } from '@/services/nav';
import { useBookDataStore, useBookConfig } from '@/store/bookDataStore';
import { useBookOrbitSyncStore } from '@/store/bookSyncStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { BookNote, FIXED_LAYOUT_FORMATS } from '@/types/book';
import { getIndexFromCfi } from '@/utils/cfi';
import { eventDispatcher } from '@/utils/event';
import { throttle } from '@/utils/throttle';
import { createXPointerRangeConverter, getCFIFromXPointer, getXPointerFromCFI } from '@/utils/xcfi';
import { isSectionLoaded } from '../utils/annotatorUtil';
import { useWindowActiveChanged } from './useWindowActiveChanged';

/**
 * Per-book BookOrbit pass, mounted beside useNotesSync: match-check (lists an
 * unmatched book for manual linking), bidirectional highlight/bookmark sync
 * and the reading-status push. Positions are exchanged as KOReader xpointers,
 * so fixed-layout formats are skipped (same constraint as the koplugin path).
 */
export const useBookOrbitNotesSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const { getView } = useReaderStore();

  const config = useBookConfig(bookKey);
  // Each page turn moves it; the sync passes below follow it.
  const location = useBookDataStore((s) => s.getConfig(bookKey)?.location);
  // A streamed Audiobookshelf ebook drops its config when it closes, while its
  // last pass can still be out. That pass goes on with the notes seen last: an
  // empty list would go as a complete key list and delete them on BookOrbit.
  const lastNotes = useRef<BookNote[]>([]);
  useEffect(() => {
    if (config) lastNotes.current = config.booknotes ?? [];
  }, [config]);
  const passRunning = useRef(false);
  const passQueued = useRef(false);
  const unmatchedHinted = useRef(false);
  const storeRef = useRef<BookOrbitSyncStore | null>(null);
  if (!storeRef.current && appService) {
    storeRef.current = new BookOrbitSyncStore(appService);
  }

  const client = useMemo(() => {
    const bookorbit = settings.bookorbit;
    return isBookOrbitPassEnabled(bookorbit) ? new BookOrbitClient(bookorbit) : null;
  }, [settings]);

  const populateXPointers = useCallback(
    async (notes: BookNote[]): Promise<BookNote[]> => {
      const bookData = getBookData(bookKey);
      if (!bookData?.bookDoc) return notes;
      // Closing the book drops the view before its last pass gets here; the
      // section is then loaded from the book.
      const view = getView(bookKey);

      const section = {};
      const enriched: BookNote[] = [];
      for (const note of notes) {
        if (note.cfi && !note.xpointer0) {
          try {
            const contents = view?.renderer.getContents() ?? [];
            const primaryIndex = view?.renderer.primaryIndex;
            const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
            const xpResult = await getXPointerFromCFI(
              note.cfi,
              content?.doc,
              content?.index || 0,
              bookData.bookDoc,
              bookData.book?.format,
              section,
            );
            enriched.push({
              ...note,
              xpointer0: xpResult.pos0 || xpResult.xpointer,
              xpointer1: xpResult.pos1,
              updatedAt: Date.now(),
            });
            continue;
          } catch {
            // Conversion failed — sync without xpointers (note is skipped).
          }
        }
        enriched.push(note);
      }
      return enriched;
    },
    [bookKey, getBookData, getView],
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

  // One per pass: it keeps the chapter it last read for the next highlight.
  const createPositionResolver = useCallback((): PositionResolver => {
    let convertRange: ReturnType<typeof createXPointerRangeConverter> | undefined;
    return async (pos0, pos1) => {
      const bookData = getBookData(bookKey);
      const view = getView(bookKey);
      if (!bookData?.bookDoc) return null;
      try {
        let cfi: string | undefined;
        if (pos1) {
          convertRange ??= createXPointerRangeConverter(bookData.bookDoc);
          cfi = await convertRange(pos0, pos1);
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
    };
  }, [bookKey, getBookData, getView]);

  const mergeNotes = useCallback(
    async (upserts: BookNote[], deleteNoteIds: string[]) => {
      const config = getConfig(bookKey);
      // The pass acks what this merge takes, so a merge that can't be saved must fail.
      if (!config) throw new Error('BookOrbit notes merge: book config is gone');
      const view = getView(bookKey);
      const byId = new Map((config.booknotes ?? []).map((note) => [note.id, note]));
      // Deletes go first: a highlight deleted and made again at one position
      // arrives as a delete and an add for the same note id.
      const deletedNow = new Set<string>();
      const now = Date.now();
      for (const noteId of deleteNoteIds) {
        const existing = byId.get(noteId);
        if (existing && !existing.deletedAt) {
          const removed = { ...existing, deletedAt: now, updatedAt: now };
          byId.set(noteId, removed);
          deletedNow.add(noteId);
          if (removed.cfi) view?.addAnnotation(removed, true);
        }
      }
      const applied: BookNote[] = [];
      for (const upsert of upserts) {
        const existing = byId.get(upsert.id);
        if (existing) {
          if (existing.updatedAt <= upsert.updatedAt || deletedNow.has(upsert.id)) {
            const merged = { ...existing, ...upsert };
            byId.set(upsert.id, merged);
            applied.push(merged);
          }
        } else {
          byId.set(upsert.id, upsert);
          applied.push(upsert);
        }
      }
      if (applied.length === 0 && deletedNow.size === 0) return;
      setConfig(bookKey, { booknotes: Array.from(byId.values()) });
      const saved = getConfig(bookKey);
      if (saved) {
        await saveConfig(envConfig, bookKey, saved, useSettingsStore.getState().settings);
      }
      for (const note of applied) {
        if (!note.deletedAt && note.cfi && note.type === 'annotation') {
          if (isSectionLoaded(view, getIndexFromCfi(note.cfi))) view.addAnnotation(note);
        }
      }
    },
    [bookKey, envConfig, getConfig, setConfig, saveConfig, getView],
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
      // What changes while a pass is out goes in one more when it ends.
      passQueued.current = true;
      return;
    }

    passRunning.current = true;
    const notes = { connector: 'bookorbit', kind: 'notes', bookTitle: book.title } as const;
    const counts = { pushed: 0, pulled: 0 };
    const sync = useBookOrbitSyncStore.getState();
    let failure: string | null = null;
    sync.begin(bookKey);
    // Finishing the book updates the library row, not bookData's copy of it.
    const status = useLibraryStore.getState().getBookByHash(book.hash) ?? book;
    // The library sync brought it here or sent it already. The status may have
    // changed on the server since, so it isn't sent again (#10103).
    const seen = status.metadata?.bookOrbitSeen;
    const isStatusOnServer =
      seen?.status === status.readingStatus && seen?.statusAt === status.readingStatusUpdatedAt;
    try {
      await runBookOrbitNotesPass(
        {
          client,
          store,
          book: {
            hash: book.hash,
            replacedHashes: config.replacedHashes,
            title: book.title,
            author: book.author,
            readingStatus: status.readingStatus,
            readingStatusUpdatedAt: status.readingStatusUpdatedAt,
          },
          getNotes: () => {
            const current = getConfig(bookKey);
            return current ? (current.booknotes ?? []) : lastNotes.current;
          },
          mergeNotes,
          resolvePosition: createPositionResolver(),
          populateXPointers,
          chapterForNote,
          syncNotes: bookorbit.syncNotes,
          syncBookStates:
            bookorbit.syncBookStates && bookorbit.strategy !== 'receive' && !isStatusOnServer,
          now: () => Date.now(),
          onUnmatched: () => {
            if (unmatchedHinted.current) return;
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
      failure = error instanceof Error ? error.message : String(error);
      recordExchange(notes, counts, failure);
    } finally {
      sync.end(bookKey, failure);
      passRunning.current = false;
      if (passQueued.current) {
        passQueued.current = false;
        runPassRef.current();
      }
    }
  }, [
    bookKey,
    client,
    getBookData,
    getConfig,
    mergeNotes,
    createPositionResolver,
    populateXPointers,
    chapterForNote,
    _,
  ]);

  const runPassRef = useRef(runPass);
  useEffect(() => {
    runPassRef.current = runPass;
  }, [runPass]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const throttledPass = useCallback(
    // A change made inside the interval still goes once it ends: without the
    // trailing call it waited for the next page turn (#8871).
    throttle(() => runPassRef.current(), SYNC_NOTES_INTERVAL_SEC * 1000, { emitLast: true }),
    [],
  );

  useEffect(() => {
    if (!client || !location) return;
    throttledPass();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, location, config?.booknotes, throttledPass]);

  // Closing the book and the reader's Sync row.
  useEffect(() => {
    const handleSync = (event: CustomEvent) => {
      if (event.detail.bookKey === bookKey) runPassRef.current();
    };
    eventDispatcher.on('sync-book-progress', handleSync);
    return () => eventDispatcher.off('sync-book-progress', handleSync);
  }, [bookKey]);

  useWindowActiveChanged((isActive) => {
    if (!isActive) runPassRef.current();
  });
};
