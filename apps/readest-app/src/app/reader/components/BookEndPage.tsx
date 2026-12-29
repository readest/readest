import clsx from 'clsx';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdCheck } from 'react-icons/md';
import { withReadingStatus } from '@/app/library/utils/libraryUtils';
import BookCover from '@/components/BookCover';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { getDailySeconds } from '@/services/statistics/readingStats';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { FoliateView } from '@/types/view';
import { formatAuthors, formatTitle } from '@/utils/book';
import { formatDuration } from '@/utils/duration';
import { eventDispatcher } from '@/utils/event';
import { getLocale } from '@/utils/misc';
import { getDirFromUILanguage } from '@/utils/rtl';

/** How the book was read: the time, the days and the highlights made. */
function ReadingFigures({
  bookHash,
  view,
  onChange,
}: {
  bookHash: string;
  view: FoliateView;
  onChange: () => void;
}) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const booknotes = useBookDataStore((s) => s.booksData[bookHash]?.config?.booknotes);
  const [atLastPage, setAtLastPage] = useState(false);
  const [reading, setReading] = useState<{ minutes: number; days: number } | null>(null);

  useEffect(() => {
    const handleRelocate = () => setAtLastPage(view.renderer.atLastPage);
    view.addEventListener('relocate', handleRelocate);
    return () => view.removeEventListener('relocate', handleRelocate);
  }, [view]);

  // Not before the last page, to count what was read since the book was opened.
  // The page before it is saved a moment later.
  useEffect(() => {
    if (!atLastPage || !appService) return;
    let isStale = false;
    const load = async () => {
      const db = await StatisticsDb.open(appService);
      const [[stats], events] = await Promise.all([
        db.getBookStats(bookHash),
        db.getBookEvents(bookHash),
      ]);
      if (isStale) return;
      const quarters = events
        .filter((e) => e.duration > 0)
        .map((e) => ({ quarter: Math.floor(e.startTime / 900), seconds: e.duration }));
      const minutes = Math.floor((stats?.seconds ?? 0) / 60);
      setReading(minutes ? { minutes, days: getDailySeconds(quarters).size } : null);
    };
    const reload = () => {
      load().catch((error) => console.error('Failed to load book statistics', error));
    };
    reload();
    eventDispatcher.on('book-stats-changed', reload);
    return () => {
      isStale = true;
      eventDispatcher.off('book-stats-changed', reload);
    };
  }, [atLastPage, appService, bookHash]);

  const highlights =
    booknotes?.filter((note) => note.type === 'annotation' && !note.deletedAt).length ?? 0;
  useEffect(onChange, [onChange, reading, highlights]);

  const locale = getLocale();
  const figures = [
    reading && [_('Reading Time'), formatDuration(reading.minutes, _)],
    reading && [_('Days Read'), reading.days.toLocaleString(locale)],
    highlights && [_('Highlights'), highlights.toLocaleString(locale)],
  ].filter((figure) => !!figure);
  if (!figures.length) return null;

  return (
    <dl className='divide-base-content/15 eink:divide-base-content mt-6 flex shrink-0 divide-x'>
      {figures.map(([label, value]) => (
        <div key={label} className='flex w-24 min-w-min flex-col-reverse justify-end px-2'>
          <dt className='text-base-content/70 text-xs'>{label}</dt>
          <dd className='text-lg font-semibold whitespace-nowrap tabular-nums'>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The page after a book's last one, or the end of the strip when scrolled,
 * where the reader finishes the book. The renderer gives it its place, and the
 * reading position stays on the last page of the text.
 */
export default function BookEndPage({
  bookKey,
  view,
  hasTexture,
}: {
  bookKey: string;
  view: FoliateView | null;
  hasTexture: boolean;
}) {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const bookHash = bookKey.split('-')[0]!;
  const book = useLibraryStore((s) => s.getBookByHash(bookHash));
  const updateBook = useLibraryStore((s) => s.updateBook);
  // Readest Lite's engine has no slots, and would draw this below the book.
  const hasPage = !!book && 'assignedSlot' in Element.prototype;
  const isFinished = book?.readingStatus === 'finished';

  useEffect(() => {
    view?.renderer?.toggleAttribute('end-page', hasPage);
  }, [view, hasPage]);

  // A page turn can show a picture of this page taken before.
  const handleChange = useCallback(() => {
    eventDispatcher.dispatch('end-page-changed', { bookKey });
  }, [bookKey]);
  useEffect(handleChange, [handleChange, isFinished]);

  if (!view || !hasPage) return null;

  const finish = async () => {
    // The button goes, and the focus with it.
    view.renderer.focusView?.();
    try {
      await updateBook(envConfig, withReadingStatus(book, 'finished'));
    } catch (error) {
      console.error('Failed to save a finished book', error);
    }
  };

  return createPortal(
    <div
      slot='end-page'
      dir={getDirFromUILanguage()}
      className={clsx(
        'text-base-content flex h-full flex-col items-center justify-center px-6 py-4 text-center select-none short:flex-row short:gap-8',
        // The pages let a texture through, and so does this one.
        !hasTexture && 'bg-base-100',
      )}
    >
      {/* The page cuts off what doesn't fit, so on a low one the cover gives way. */}
      <div
        aria-hidden
        className='eink-bordered aspect-[28/41] h-56 min-h-0 overflow-hidden rounded-sm shadow-lg short:h-44 short:max-h-full short:shrink-0'
      >
        <BookCover book={book} mode='list' onAspectRatioChange={handleChange} />
      </div>
      <div className='flex max-w-md min-w-0 shrink-0 flex-col items-center pt-6 short:shrink short:pt-0'>
        <h2 dir='auto' className='line-clamp-2 text-xl font-semibold'>
          {formatTitle(book.title)}
        </h2>
        <p dir='auto' className='text-base-content/70 mt-1 line-clamp-1'>
          {formatAuthors(book.author)}
        </p>
        <ReadingFigures bookHash={bookHash} view={view} onChange={handleChange} />
        <div role='status' className='mt-6 flex h-11 shrink-0 items-center gap-1'>
          {isFinished ? (
            <>
              <MdCheck aria-hidden className='h-5 w-5' />
              {_('Finished')}
            </>
          ) : (
            <button
              type='button'
              className='btn btn-contrast h-11 min-h-11 min-w-48 px-8'
              onClick={(event) => {
                // A tap on the page itself turns it.
                event.stopPropagation();
                void finish();
              }}
            >
              {_('Finish')}
            </button>
          )}
        </div>
      </div>
    </div>,
    view,
  );
}
