import {
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { MdPause, MdPlayArrow } from 'react-icons/md';
import BookCover from '@/components/BookCover';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useOpenBook } from '../hooks/useOpenBook';
import { isTauriAppPlatform } from '@/services/environment';
import { findPdfEbook } from '@/services/pdfEbook';
import {
  initPdfEbookTasks,
  setPdfEbookTaskStatus,
  startPdfEbookTask,
  updatePdfEbookTask,
  usePdfEbookTasks,
} from '@/services/pdfEbookTasks';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

interface Props {
  library: Book[];
  setLoading: Dispatch<SetStateAction<boolean>>;
  handleBookDownload: (
    book: Book,
    options?: { redownload?: boolean; queued?: boolean },
  ) => Promise<boolean>;
}

export default function PdfEbookShelf({ library, setLoading, handleBookDownload }: Props) {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const { user } = useAuth();
  const { openBook, makeBookAvailable } = useOpenBook({ setLoading, handleBookDownload });
  const tasks = usePdfEbookTasks((state) => state.tasks);
  const restored = useRef(new Set<string>());
  const enabled = isTauriAppPlatform() && appService?.osPlatform === 'windows';

  const start = useCallback(
    (book: Book) => {
      if (!appService) return;
      startPdfEbookTask(book, {
        appService,
        envConfig,
        isLoggedIn: !!user,
        title: _('{{title}} (E-book)', { title: book.title }),
      });
    },
    [appService, envConfig, user, _],
  );

  useEffect(() => {
    if (enabled) initPdfEbookTasks();
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    for (const book of library) {
      if (book.format !== 'PDF' || book.deletedAt || tasks[book.hash]?.status !== 'running')
        continue;
      if (!findPdfEbook(book, library)) start(book);
    }
  }, [enabled, library, tasks, start]);

  useEffect(() => {
    if (!enabled || !appService) return;
    const onConvert = async (event: CustomEvent<{ book: Book }>) => {
      const { book } = event.detail;
      const task = usePdfEbookTasks.getState().tasks[book.hash];
      const existing =
        findPdfEbook(book, useLibraryStore.getState().library) ??
        (task?.ebookHash ? findPdfEbook(book, await appService.loadLibraryBooks()) : undefined);
      if (existing) await openBook(existing);
      else if (await makeBookAvailable(book)) {
        if (task?.status === 'complete') {
          updatePdfEbookTask(book.hash, { status: 'running', done: 0, ebookHash: undefined });
        } else {
          setPdfEbookTaskStatus(book.hash, 'running');
        }
        start(book);
      }
    };
    eventDispatcher.on('pdf-ebook-convert', onConvert);
    return () => eventDispatcher.off('pdf-ebook-convert', onConvert);
  }, [enabled, appService, openBook, makeBookAvailable, start]);

  useEffect(() => {
    if (!enabled || !appService || !library.length) return;
    const hashes = Object.entries(tasks).flatMap(([source, task]) =>
      task.ebookHash &&
      !restored.current.has(task.ebookHash) &&
      library.some((book) => book.hash === source && !book.deletedAt) &&
      !library.some((book) => book.hash === task.ebookHash)
        ? [task.ebookHash]
        : [],
    );
    if (!hashes.length) return;
    let live = true;
    void appService
      .loadLibraryBooks()
      .then(async (books) => {
        if (!live) return;
        const entries = books.filter((book) => hashes.includes(book.hash) && !book.deletedAt);
        for (const entry of entries) restored.current.add(entry.hash);
        await useLibraryStore.getState().updateBooks(envConfig, entries, { skipSave: true });
      })
      .catch((error) => console.warn('Could not obtain generated EPUBs', error));
    return () => {
      live = false;
    };
  }, [enabled, appService, envConfig, library, tasks]);

  if (!enabled) return null;
  const active = library.flatMap((book) => {
    const task = tasks[book.hash];
    return book.format === 'PDF' &&
      !book.deletedAt &&
      task &&
      task.status !== 'complete' &&
      !findPdfEbook(book, library)
      ? [{ book, task }]
      : [];
  });
  if (!active.length) return null;

  return (
    <section aria-label={_('E-book conversions')} className='shrink-0 px-4 pt-3 pb-2'>
      <h2 className='mb-2 text-sm font-medium'>{_('E-book conversions')}</h2>
      <div className='flex gap-3 overflow-x-auto pb-1'>
        {active.map(({ book, task }) => {
          const title = _('{{title}} (E-book)', { title: book.title });
          const percent = task.total
            ? Math.min(100, Math.floor((100 * task.done) / task.total))
            : 0;
          const running = task.status === 'running';
          const action = running ? _('Pause conversion') : _('Resume conversion');
          return (
            <article
              key={book.hash}
              className='bg-base-100 border-base-300 eink-bordered flex w-64 shrink-0 items-center gap-2 rounded-md border p-2'
            >
              <button
                type='button'
                className='flex min-w-0 flex-1 items-center gap-2 text-start'
                title={title}
                onClick={() => void openBook(book, undefined, { pdfEbook: true })}
              >
                <BookCover book={book} className='h-12 w-8 shrink-0 overflow-hidden rounded-sm' />
                <span className='line-clamp-2 text-sm'>{title}</span>
              </button>
              <span
                role='progressbar'
                aria-label={_('E-book conversion progress')}
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
                className='radial-progress text-primary shrink-0 text-[10px]'
                style={
                  { '--value': percent, '--size': '2.2rem', '--thickness': '2px' } as CSSProperties
                }
              >
                {percent}%
              </span>
              <button
                type='button'
                className='btn btn-ghost btn-sm btn-square shrink-0'
                title={action}
                aria-label={action}
                onClick={() => {
                  setPdfEbookTaskStatus(book.hash, running ? 'paused' : 'running');
                  if (!running) start(book);
                }}
              >
                {running ? (
                  <MdPause aria-hidden size={19} />
                ) : (
                  <MdPlayArrow aria-hidden size={19} />
                )}
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
