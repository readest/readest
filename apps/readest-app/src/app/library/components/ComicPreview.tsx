import { useEffect, useRef, useState } from 'react';
import type { Book } from '@/types/book';
import type { BookDoc } from '@/libs/document';
import type { FoliateView } from '@/types/view';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import {
  isPseStreamFileName,
  openPseStreamBook,
  parsePseStreamFileName,
} from '@/services/opds/pseStream';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import { getBookDirFromWritingMode } from '@/utils/book';
import type { ClosableFile } from '@/utils/file';

export default function ComicPreview({
  book,
  onClose,
}: {
  book: Book;
  onClose: (cfi?: string) => void;
}) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const safeAreaInsets = useThemeStore((state) => state.safeAreaInsets);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<FoliateView>(null);
  const [allowed, setAllowed] = useState(!book.url);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);

  // A click on the page moves focus into its iframe, and a focused button drops
  // it when it is disabled or removed. Keys are read ahead of the dialogs, from
  // the window and from each page, so they work wherever focus is.
  const handleKeyDown = useRef<(event: KeyboardEvent) => void>(() => {});
  handleKeyDown.current = (event) => {
    if (event.key === 'Escape') onClose();
    else if (event.key === 'ArrowLeft') view.current?.goLeft();
    else if (event.key === 'ArrowRight') view.current?.goRight();
    else return;
    event.stopPropagation();
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown.current(event);
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  useEffect(() => {
    if (!allowed || !appService) return;
    let disposed = false;
    // Released on closing, not once the book is open: a page removed while it
    // loads never finishes loading.
    const releases: (() => unknown)[] = [];
    const release = () => {
      for (const run of releases.splice(0).reverse()) {
        Promise.resolve().then(run).catch(console.warn);
      }
    };
    // A standalone view has no reader tab, history writer or reading timer.
    const open = async () => {
      const [{ DocumentLoader }, config] = await Promise.all([
        import('@/libs/document'),
        appService.loadBookConfig(book, useSettingsStore.getState().settings),
        import('foliate-js/view.js'),
      ]);
      if (disposed) return;
      let source: BookDoc;
      if (book.url && isPseStreamFileName(book.url)) {
        source = (await openPseStreamBook(parsePseStreamFileName(book.url))).book;
      } else {
        const { file } = await appService.loadBookContent(book);
        releases.push(() => (file as Partial<ClosableFile>).close?.());
        if (disposed) return;
        source = (await new DocumentLoader(file).open()).book;
      }
      releases.push(() => source.destroy?.());
      if (disposed) return;
      const dir = getBookDirFromWritingMode(config.viewSettings?.writingMode ?? 'auto');
      if (dir !== 'auto') source.dir = dir;
      source.rendition = { ...source.rendition, spread: 'none' };

      const reader = document.createElement('foliate-view') as FoliateView;
      reader.className = 'block h-full w-full';
      host.current?.append(reader);
      releases.push(() => {
        reader.close();
        reader.remove();
      });
      await reader.open(source);
      if (disposed) return;
      reader.addEventListener('relocate', () => setPage(reader.renderer.primaryIndex));
      reader.addEventListener('load', (event) => {
        const { doc } = (event as CustomEvent<{ doc: Document }>).detail;
        doc.addEventListener('keydown', (e) => handleKeyDown.current(e));
      });
      await reader.goTo(0);
      if (disposed) return;
      // foliate only logs a page it can't load, and leaves it empty.
      if (!reader.renderer.getContents().some(({ index }) => index === 0)) {
        throw new Error('The first page did not load');
      }
      view.current = reader;
      setTotal(source.sections.length);
    };
    open()
      .catch((error) => {
        if (disposed) return;
        console.warn('Failed to preview the comic', error);
        setFailed(true);
      })
      .finally(() => {
        if (disposed) release();
      });
    return () => {
      disposed = true;
      view.current = null;
      release();
    };
  }, [allowed, appService, book]);

  // The reader takes a CFI it is opened at for a passing look and saves nothing
  // until a page is turned, so the place chosen here is saved first.
  const saving = useRef(false);
  const readFromHere = async () => {
    const location = view.current?.getCFI(page);
    if (!location || !appService || saving.current) return;
    saving.current = true;
    const { settings } = useSettingsStore.getState();
    try {
      const config = await appService.loadBookConfig(book, settings);
      await appService.saveBookConfig(
        book,
        { ...config, location, progress: [page + 1, total], updatedAt: Date.now() },
        settings,
      );
    } catch (error) {
      // The reader saves again as pages turn, and asks if it can't.
      console.warn('Failed to save the previewed page', error);
    }
    // The preview may have been closed meanwhile.
    if (view.current) onClose(location);
  };

  return (
    <Dialog
      isOpen
      title={`${_('Private Preview')} · ${book.title}`}
      onClose={() => onClose()}
      boxClassName='sm:h-[90%]! sm:w-[min(95vw,60rem)]! sm:max-w-none!'
      contentClassName='my-0! flex flex-col overflow-hidden! p-0!'
    >
      {!allowed && (
        <div className='m-auto p-5 text-center'>
          <p>{_('The server can see your page requests.')}</p>
          <button className='btn btn-contrast mt-4 min-h-11' onClick={() => setAllowed(true)}>
            {_('Preview')}
          </button>
        </div>
      )}
      {allowed && !total && (
        <p role='status' className='m-auto'>
          {failed ? _('Unable to open book') : _('Loading...')}
        </p>
      )}
      <div ref={host} className='min-h-0 flex-1' hidden={!allowed || failed} />
      {total > 0 && (
        <div
          className='flex flex-wrap items-center justify-center gap-2 p-2'
          style={{ paddingBottom: `${(safeAreaInsets?.bottom ?? 0) * 0.33 + 8}px` }}
        >
          <button
            className='btn btn-ghost min-h-11'
            disabled={page <= 0}
            onClick={() => view.current?.prev()}
          >
            {_('Previous')}
          </button>
          <span aria-live='polite'>
            {page + 1} / {total}
          </span>
          <button
            className='btn btn-ghost min-h-11'
            disabled={page + 1 >= total}
            onClick={() => view.current?.next()}
          >
            {_('Next')}
          </button>
          <button className='btn btn-contrast min-h-11' onClick={readFromHere}>
            {_('Read from Here')}
          </button>
        </div>
      )}
    </Dialog>
  );
}
