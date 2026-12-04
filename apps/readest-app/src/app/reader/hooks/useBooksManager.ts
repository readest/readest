import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useReaderProgressStore } from '@/store/readerProgressStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { uniqueId } from '@/utils/misc';
import { useParallelViewStore } from '@/store/parallelViewStore';
import { navigateToReader } from '@/utils/nav';
import { eventDispatcher } from '@/utils/event';
import { consumePendingTTSAutoplay } from '@/utils/ttsAutoplay';
import { useTranslation } from '@/hooks/useTranslation';

const useBooksManager = () => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { bookKeys } = useReaderStore();
  const { setBookKeys, initViewState } = useReaderStore();
  const { sideBarBookKey, setSideBarBookKey } = useSidebarStore();
  // 'replace' when the open books were swapped out: Back must not return to them.
  const [searchParamsUpdate, setSearchParamsUpdate] = useState<'push' | 'replace' | null>(null);
  const { setParallel } = useParallelViewStore();

  useEffect(() => {
    if (searchParamsUpdate) {
      const ids = bookKeys.map((key) => key.split('-')[0]!);
      if (ids.length > 0) {
        navigateToReader(router, ids, searchParams?.toString() || '', {
          scroll: false,
          replace: searchParamsUpdate === 'replace',
        });
      }
      setSearchParamsUpdate(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKeys, searchParamsUpdate]);

  // initViewState is called fire-and-forget here; it rejects when the book is
  // missing (e.g. "Book not found" after a library reload dropped the in-memory
  // entry). It already records the failure on the view state, so just keep the
  // rejection from becoming an unhandled rejection (READEST-1V) and let the user
  // know the open failed.
  const handleOpenError = (error: unknown) => {
    console.warn('Failed to open book in reader', error);
    eventDispatcher.dispatch('toast', { message: _('Unable to open book'), type: 'error' });
  };

  // Append a new book and sync with bookKeys and URL
  const appendBook = (id: string, isPrimary: boolean, isParallel: boolean) => {
    const newKey = `${id}-${uniqueId()}`;
    initViewState(envConfig, id, newKey, isPrimary).catch(handleOpenError);
    if (!bookKeys.includes(newKey)) {
      const updatedKeys = [...bookKeys, newKey];
      setBookKeys(updatedKeys);
    }
    if (isParallel) setParallel([sideBarBookKey!, newKey]);
    setSideBarBookKey(newKey);
    setSearchParamsUpdate('push');
  };

  // Jump the switched-in book to a deep-link cfi (#4887) once its view has
  // finished initing. The freshly-opened FoliateView first lands on the saved
  // reading position, so wait for `inited` and then goTo; mark it a preview so
  // the saved position is not overwritten. The subscription cleans itself up on
  // success or on load failure.
  const goToCfiWhenReady = (bookKey: string, cfi: string) => {
    const jump = () => {
      const { getView, setPreviewMode } = useReaderStore.getState();
      getView(bookKey)?.goTo(cfi);
      setPreviewMode(bookKey, true);
    };
    const ready = (state: ReturnType<typeof useReaderStore.getState>) => {
      const vs = state.viewStates[bookKey];
      return { done: !!vs?.error || (!!vs?.inited && !!vs?.view), ok: !!vs?.inited && !!vs?.view };
    };
    const initial = ready(useReaderStore.getState());
    if (initial.done) {
      if (initial.ok) jump();
      return;
    }
    const unsub = useReaderStore.subscribe((state) => {
      const { done, ok } = ready(state);
      if (!done) return;
      unsub();
      if (ok) jump();
    });
  };

  // Car autoplay needs both the view and its initial reading position.
  // Relocation commits can arrive after view initialization; useTTSControl
  // cannot start without that position. Caveat: unblockAudio is gesture-gated on WebAudio, so
  // an Edge-engine autoplay may be a no-op if the launch is not treated as a
  // user gesture on Android WebView; native TTS is unaffected.
  const startTTSWhenReady = (bookKey: string) => {
    const ready = (state: ReturnType<typeof useReaderStore.getState>) => {
      const vs = state.viewStates[bookKey];
      const ok = !!vs?.inited && !!vs?.view && !!state.getProgress(bookKey);
      return { done: !!vs?.error || ok, ok };
    };
    const initial = ready(useReaderStore.getState());
    if (initial.done) {
      if (initial.ok) eventDispatcher.dispatch('tts-speak', { bookKey });
      return;
    }
    const onReady = () => {
      const { done, ok } = ready(useReaderStore.getState());
      if (!done) return;
      unsubscribeView();
      unsubscribeProgress();
      if (ok) eventDispatcher.dispatch('tts-speak', { bookKey });
    };
    const unsubscribeView = useReaderStore.subscribe(onReady);
    const unsubscribeProgress = useReaderProgressStore.subscribe(onReady);
  };

  // Open a book in-place when a widget/deep link targets a book while a reader
  // is already mounted. REPLACE the open book(s) with the target one (single
  // ids=<hash>) rather than appending: appending produced ids=a+b which, with
  // the OS re-delivering the launch deep link, looped. The store update renders
  // the new book immediately; closing the previous key follows the same path as
  // dismissBook. An optional cfi (annotation deep link) is applied once ready.
  const openBookInReader = (bookHash: string, cfi?: string) => {
    const existing = bookKeys.find((key) => key.startsWith(bookHash));
    if (existing) {
      setSideBarBookKey(existing);
      if (cfi) goToCfiWhenReady(existing, cfi);
      // Cold-restore autoplay: the deep link can land after this book is
      // already mounted (the app relaunches straight into the reader), and
      // focusing it leaves bookKeys unchanged — the consumption effect below
      // never re-runs — so consume the pending request here too.
      if (consumePendingTTSAutoplay(bookHash)) startTTSWhenReady(existing);
      return;
    }
    const newKey = `${bookHash}-${uniqueId()}`;
    initViewState(envConfig, bookHash, newKey, true).catch(handleOpenError);
    setBookKeys([newKey]);
    setSideBarBookKey(newKey);
    setSearchParamsUpdate('replace');
    if (cfi) goToCfiWhenReady(newKey, cfi);
  };

  // Stable ref so the listener calls the latest closure without re-subscribing.
  const openBookRef = useRef(openBookInReader);
  openBookRef.current = openBookInReader;
  useEffect(() => {
    const handle = (event: CustomEvent) => {
      const { bookHash, cfi } = event.detail as { bookHash: string; cfi?: string };
      openBookRef.current(bookHash, cfi);
    };
    eventDispatcher.on('open-book-in-reader', handle);
    return () => eventDispatcher.off('open-book-in-reader', handle);
  }, []);

  // Consume an Android Auto cold-resume autoplay request once its book is in the
  // open set (covers both the in-place open and cold-navigate paths).
  useEffect(() => {
    for (const key of bookKeys) {
      if (consumePendingTTSAutoplay(key.split('-')[0]!)) {
        startTTSWhenReady(key);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKeys]);

  // Close a book and sync with bookKeys and URL
  const dismissBook = (bookKey: string) => {
    const updatedKeys = bookKeys.filter((key) => key !== bookKey);
    setBookKeys(updatedKeys);
    setSearchParamsUpdate('push');
  };

  const replaceBook = async (bookKey: string, hash: string, closeCurrent: () => Promise<void>) => {
    const { bookKeys } = useReaderStore.getState();
    if (!bookKeys.includes(bookKey)) return;
    const existing = bookKeys.find((key) => key.startsWith(`${hash}-`));
    const newKey = existing ?? `${hash}-${uniqueId()}`;
    if (!existing) await initViewState(envConfig, hash, newKey, true);
    await closeCurrent();
    useParallelViewStore.getState().unsetParallel([bookKey]);
    const latestKeys = useReaderStore.getState().bookKeys;
    setBookKeys(
      existing
        ? latestKeys.filter((key) => key !== bookKey)
        : latestKeys.map((key) => (key === bookKey ? newKey : key)),
    );
    setSideBarBookKey(newKey);
    setSearchParamsUpdate('replace');
  };

  const getNextBookKey = (bookKey: string) => {
    const index = bookKeys.indexOf(bookKey);
    const nextIndex = (index + 1) % bookKeys.length;
    return bookKeys[nextIndex]!;
  };

  const openParallelView = (id: string) => {
    const sideBarBookId = sideBarBookKey?.split('-')[0];
    appendBook(id, sideBarBookId != id, true);
  };

  return {
    bookKeys,
    appendBook,
    dismissBook,
    replaceBook,
    getNextBookKey,
    openParallelView,
  };
};

export default useBooksManager;
