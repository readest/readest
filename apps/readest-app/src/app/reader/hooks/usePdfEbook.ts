import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useSyncContext } from '@/context/SyncContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { BookDoc } from '@/libs/document';
import { isTauriAppPlatform } from '@/services/environment';
import {
  findPdfEbook,
  mapPdfEbookConfig,
  pdfEbookPage,
  type PdfEbookGetPage,
} from '@/services/pdfEbook';
import {
  ensurePdfEbookTask,
  startPdfEbookTask,
  setPdfEbookTaskStatus,
  usePdfEbookTasks,
} from '@/services/pdfEbookTasks';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useBookProgressValue } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { DBBookConfig } from '@/types/records';
import { eventDispatcher } from '@/utils/event';
import { transformBookConfigFromDB } from '@/utils/transform';
import { useWindowActiveChanged } from './useWindowActiveChanged';

type SwitchBook = (key: string, hash: string) => Promise<void>;

export function usePdfEbook(
  bookKey: string,
  book: Book | null | undefined,
  bookDoc: BookDoc | null | undefined,
  primary: boolean,
  onSwitchBook: SwitchBook,
) {
  const { appService, envConfig } = useEnv();
  const { user } = useAuth();
  const { syncClient } = useSyncContext();
  const _ = useTranslation();
  const enabled = Boolean(isTauriAppPlatform() && appService?.osPlatform === 'windows' && primary);
  const pair = useLibraryStore((s) =>
    enabled && book ? findPdfEbook(book, s.library) : undefined,
  );
  const isPdf = enabled && book?.format === 'PDF';
  const isEbook = enabled && book?.format === 'EPUB' && !!pair;
  const epub = useLibraryStore((s) => (isEbook && book ? s.getBookByHash(book.hash) : undefined));
  const index = useBookProgressValue(bookKey, (progress) => (isPdf ? progress.index : undefined));
  const [busy, setBusy] = useState(false);
  const [getPage, setGetPage] = useState<PdfEbookGetPage>();
  const [draftStart, setDraftStart] = useState<string>();
  const shelfOpenHandled = useRef(false);
  const latestDraft = useRef<string | undefined>(undefined);
  const handoffAttempt = useRef<string | undefined>(undefined);
  const jobs = useRef(Promise.resolve());
  const remotePosition = useRef<
    | {
        hash: string;
        config?: ReturnType<typeof transformBookConfigFromDB>;
      }
    | undefined
  >(undefined);
  const published = useRef<string | undefined>(undefined);
  const currentIndex = useRef(index);
  currentIndex.current = index;

  const rememberDraft = useCallback(
    (location: string) => {
      const total = bookDoc?.sections.length ?? 0;
      const page = pdfEbookPage(location, total);
      if (!page) return;
      latestDraft.current = location;
      const { getConfig, setConfig } = useBookDataStore.getState();
      const config = getConfig(bookKey);
      const sourceLocation = `epubcfi(/6/${page * 2})`;
      if (config?.pdfEbookDraftLocation === location && config.location === sourceLocation) return;
      setConfig(bookKey, {
        location: sourceLocation,
        progress: [page, total],
        pdfEbookDraftLocation: location,
        updatedAt: Date.now(),
      });
    },
    [bookDoc, bookKey],
  );

  const saveDraftToEbook = useCallback(
    async (ebook: Book) => {
      if (!appService || !bookDoc) return;
      const source = useBookDataStore.getState().getConfig(bookKey);
      const total = bookDoc.sections.length;
      if (!source) return;
      const location = source.pdfEbookDraftLocation;
      if (!location || pdfEbookPage(location, total) !== pdfEbookPage(source.location, total))
        return;
      const settings = useSettingsStore.getState().settings;
      const config = await appService.loadBookConfig(ebook, settings);
      if (config.location === location || config.updatedAt > source.updatedAt) return;
      await appService.saveBookConfig(
        ebook,
        {
          ...config,
          location,
          xpointer: '',
          updatedAt: Math.max(Date.now(), source.updatedAt),
        },
        settings,
      );
    },
    [appService, bookDoc, bookKey],
  );

  const task = usePdfEbookTasks((state) => (isPdf && book ? state.tasks[book.hash] : undefined));

  useEffect(() => {
    if (!isPdf || !book || !bookDoc || !appService || pair || task?.status === 'complete') return;
    ensurePdfEbookTask(book.hash, bookDoc.sections.length);
    const pages = startPdfEbookTask(book, {
      appService,
      envConfig,
      title: _('{{title}} (E-book)', { title: book.title }),
      isLoggedIn: !!user,
      startIndex: currentIndex.current,
    });
    setGetPage(() => pages);
  }, [isPdf, book, bookDoc, pair, appService, envConfig, user, task?.status, _]);

  useEffect(() => {
    if (!appService || !task?.ebookHash || pair) return;
    void appService
      .loadLibraryBooks()
      .then(async (books) => {
        const ebook = books.find((entry) => entry.hash === task.ebookHash && !entry.deletedAt);
        if (ebook)
          await useLibraryStore.getState().updateBooks(envConfig, [ebook], { skipSave: true });
      })
      .catch((error) => console.warn('Could not obtain the generated EPUB', error));
  }, [appService, envConfig, pair, task?.ebookHash]);

  const bridge = useCallback(
    async (allowJump: boolean, online: boolean) => {
      if (!appService || !book || !bookDoc || !pair) return;
      const { getView, getViewState } = useReaderStore.getState();
      const { getConfig } = useBookDataStore.getState();
      const settings = useSettingsStore.getState().settings;
      const cloud = Boolean(user && isSyncCategoryEnabled('progress'));
      const opened = getConfig(bookKey);
      if (!opened?.location || getViewState(bookKey)?.previewMode) return;
      const total = bookDoc.sections.length;
      const [local, savedSource] = await Promise.all([
        appService.loadBookConfig(pair, settings),
        appService.loadBookConfig(book, settings),
      ]);
      if (cloud && online && (allowJump || remotePosition.current?.hash !== pair.hash)) {
        try {
          const response = await syncClient.pullChanges(0, 'configs', pair.hash);
          const record = response.configs?.find((row) => row.book_hash === pair.hash);
          remotePosition.current = {
            hash: pair.hash,
            config: record
              ? transformBookConfigFromDB(record as unknown as DBBookConfig)
              : undefined,
          };
        } catch (error) {
          console.warn('Could not pull PDF ebook position', error);
        }
      }
      const remote =
        remotePosition.current?.hash === pair.hash ? remotePosition.current.config : undefined;
      const newer =
        remote && remote.updatedAt > local.updatedAt && pdfEbookPage(remote.location, total)
          ? {
              ...local,
              location: remote.location,
              progress: remote.progress,
              xpointer: remote.xpointer,
              updatedAt: remote.updatedAt,
            }
          : local;
      const current = getConfig(bookKey);
      if (!current?.location || !getViewState(bookKey) || getViewState(bookKey)?.previewMode)
        return;
      const unsavedTurn =
        current.location !== savedSource.location &&
        (!allowJump || current.location !== opened.location);
      const source = unsavedTurn ? { ...current, updatedAt: Date.now() } : current;
      if (newer !== local) await appService.saveBookConfig(pair, newer, settings);
      if (newer.location && newer.updatedAt > source.updatedAt) {
        if (allowJump && source.location === opened.location) {
          const mapped = mapPdfEbookConfig(newer, source, total);
          if (mapped?.location) getView(bookKey)?.goTo(mapped.location);
        }
        return;
      }
      const mapped = mapPdfEbookConfig(source, newer, total);
      const next = mapped ?? newer;
      if (mapped) await appService.saveBookConfig(pair, mapped, settings);
      if (
        cloud &&
        online &&
        pair.uploadedAt &&
        next.location &&
        next.updatedAt > (remote?.updatedAt ?? 0)
      ) {
        await syncClient.pushChanges({
          configs: [
            {
              ...remote,
              bookHash: pair.hash,
              metaHash: pair.metaHash,
              location: next.location,
              xpointer: next.xpointer,
              progress: next.progress,
              updatedAt: next.updatedAt,
            },
          ],
        });
        remotePosition.current = { hash: pair.hash, config: next };
      }
    },
    [appService, book, bookDoc, pair, bookKey, user, syncClient],
  );

  // Serialize a delayed page turn and a format switch so neither writes an older position last.
  const syncPosition = useCallback(
    (allowJump: boolean) => {
      const result = jobs.current.then(() => bridge(allowJump, true));
      jobs.current = result.catch((error) =>
        console.warn('Could not sync PDF ebook position', error),
      );
      return jobs.current;
    },
    [bridge],
  );

  useEffect(() => {
    if (!isPdf || !pair || index === undefined) return;
    const timer = setTimeout(() => void syncPosition(false), 2300);
    return () => clearTimeout(timer);
  }, [isPdf, pair, index, syncPosition]);

  const ebook = isPdf ? pair : epub;
  useEffect(() => {
    if (!ebook?.uploadedAt || !user || !isSyncCategoryEnabled('book')) return;
    const key = `${ebook.hash}:${ebook.uploadedAt}`;
    if (published.current === key) return;
    published.current = key;
    void syncClient.pushChanges({ books: [ebook] }).catch((error) => {
      published.current = undefined;
      console.warn('Could not publish PDF ebook', error);
    });
  }, [ebook, user, syncClient]);

  useEffect(() => {
    if (!isPdf || !pair || index === undefined) return;
    void syncPosition(true);
    // Only on first open or when the companion appears. A page turn uses the
    // debounce above and should never jump back to the prior location.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPdf, pair?.hash, index === undefined]);

  useWindowActiveChanged((active) => {
    if (active && isPdf && pair && index !== undefined) void syncPosition(true);
  });

  useEffect(() => {
    if (!pair) return;
    const onClose = async (event: CustomEvent) => {
      if (event.detail?.bookKey === bookKey) await bridge(false, false);
    };
    eventDispatcher.on('save-pdf-ebook-position', onClose);
    return () => eventDispatcher.off('save-pdf-ebook-position', onClose);
  }, [bridge, bookKey, pair]);

  const openPair = useCallback(
    async (fromDraft: boolean) => {
      if (!appService || !pair) return;
      setBusy(true);
      try {
        if (!(await appService.isBookAvailable(pair))) {
          const { runFileBookDownload } = await import('@/services/sync/file/runLibrarySync');
          const downloaded = await runFileBookDownload(envConfig, pair, () => {});
          if (!downloaded && pair.uploadedAt) await appService.downloadBook(pair);
          if (!(await appService.isBookAvailable(pair))) throw new Error('Book file unavailable');
        }
        if (fromDraft) {
          if (latestDraft.current) rememberDraft(latestDraft.current);
          await saveDraftToEbook(pair);
        }
        await bridge(false, false);
        await onSwitchBook(bookKey, pair.hash);
      } catch (error) {
        console.warn('Could not switch PDF ebook', error);
        eventDispatcher.dispatch('toast', { message: _('Unable to open book'), type: 'error' });
      } finally {
        setBusy(false);
      }
    },
    [
      appService,
      pair,
      envConfig,
      bridge,
      saveDraftToEbook,
      rememberDraft,
      onSwitchBook,
      bookKey,
      _,
    ],
  );

  useEffect(() => {
    if (!isPdf || !draftStart || !pair || handoffAttempt.current === pair.hash) return;
    handoffAttempt.current = pair.hash;
    void openPair(true);
  }, [isPdf, draftStart, pair, openPair]);

  const openDraft = useCallback(() => {
    if (!bookDoc) return;
    const config = useBookDataStore.getState().getConfig(bookKey);
    const source = config?.location ?? `epubcfi(/6/${((currentIndex.current ?? 0) + 1) * 2})`;
    const total = bookDoc.sections.length;
    const saved = config?.pdfEbookDraftLocation;
    latestDraft.current = undefined;
    setDraftStart(
      saved && pdfEbookPage(saved, total) === pdfEbookPage(source, total) ? saved : source,
    );
  }, [bookDoc, bookKey]);

  useEffect(() => {
    if (!isPdf || !book || !bookDoc || shelfOpenHandled.current) return;
    if (new URLSearchParams(window.location.search).get('pdfEbook') !== book.hash) return;
    shelfOpenHandled.current = true;
    if (pair) void openPair(false);
    else openDraft();
  }, [isPdf, book, bookDoc, pair, openPair, openDraft]);

  const toggle = async () => {
    if (busy || !appService || !bookDoc) return;
    if (draftStart) {
      if (latestDraft.current) rememberDraft(latestDraft.current);
      const current = latestDraft.current ?? draftStart;
      setDraftStart(undefined);
      const page = pdfEbookPage(current, bookDoc.sections.length);
      if (page) {
        const renderer = useReaderStore.getState().getView(bookKey)?.renderer;
        if (renderer?.primaryIndex !== page - 1) await renderer?.goTo({ index: page - 1 });
      }
      return;
    }
    if (pair) {
      await openPair(false);
      return;
    }
    if (task?.status === 'failed' && book) setPdfEbookTaskStatus(book.hash, 'running');
    openDraft();
  };

  if (!isPdf && !isEbook) return undefined;
  return {
    label: busy ? _('Opening…') : isEbook || draftStart ? _('PDF mode') : _('E-book mode'),
    disabled: busy,
    toggle,
    draft: draftStart
      ? {
          start: draftStart,
          getPage,
          prepared: task?.done ?? 0,
          failed: task?.status === 'failed',
          paused: task?.status === 'paused',
          frozen: busy,
          rememberDraft,
        }
      : undefined,
  };
}
