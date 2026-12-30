import clsx from 'clsx';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PiCheckLight } from 'react-icons/pi';
import { withReadingStatus } from '@/app/library/utils/libraryUtils';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { getDailySeconds } from '@/services/statistics/readingStats';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { useLibraryStore } from '@/store/libraryStore';
import type { FoliateView } from '@/types/view';
import { formatTitle } from '@/utils/book';
import { formatDuration } from '@/utils/duration';
import { eventDispatcher } from '@/utils/event';
import { getDirFromUILanguage } from '@/utils/rtl';
import { nextInSeries } from '@/utils/series';

/** How the book was read: the time and the days. */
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

  useEffect(onChange, [onChange, reading]);

  if (!reading) return null;
  const time = formatDuration(reading.minutes, _);
  return <p>{`${time} · ${_('{{count}} days', { count: reading.days })}`}</p>;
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
  const hasNext = useLibraryStore((s) => !!book && !!nextInSeries(book, s.visibleLibrary));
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

  const finishClass =
    'flex min-h-0 flex-col items-center gap-3 font-semibold rounded-2xl outline-offset-8';
  const ring = (
    <span
      className={clsx(
        // Gives way on a low page, which cuts off what doesn't fit.
        'border-base-content relative flex aspect-square h-44 min-h-0 items-center justify-center rounded-full border-[1.5px]',
        'after:absolute after:inset-[7px] after:rounded-full after:border',
        isFinished
          ? 'bg-base-content text-base-100 after:border-base-100/40 eink:after:border-base-100'
          : 'eink-bordered after:border-base-content/30 eink:after:border-base-content not-eink:group-hover:bg-base-content/5',
      )}
    >
      <PiCheckLight aria-hidden className='h-1/3 w-1/3' />
    </span>
  );

  return createPortal(
    <div
      slot='end-page'
      dir={getDirFromUILanguage()}
      className={clsx(
        'text-base-content grid h-full grid-rows-[auto_minmax(0,auto)_auto] content-center justify-items-center gap-y-6 px-6 pt-4 text-center select-none',
        // On a phone on its side, the button is beside the rest.
        'short:grid-cols-[auto_minmax(0,auto)] short:grid-rows-[minmax(0,1fr)_minmax(0,1fr)] short:justify-center short:gap-x-12 short:gap-y-2',
        // The card of the next book comes up over the foot of the page.
        hasNext ? 'pb-36' : 'pb-4',
        // The pages let a texture through, and so does this one.
        !hasTexture && 'bg-base-100',
      )}
    >
      <h2 className='font-serif text-2xl short:col-start-2 short:self-end'>{_('End of book')}</h2>
      <div
        role='status'
        className='flex h-full min-h-0 flex-col justify-center short:col-start-1 short:row-span-2 short:row-start-1'
      >
        {isFinished ? (
          <div className={finishClass}>
            {ring}
            {_('Finished')}
          </div>
        ) : (
          <button
            type='button'
            className={clsx('group cursor-pointer', finishClass)}
            onClick={(event) => {
              // A tap on the page itself turns it.
              event.stopPropagation();
              void finish();
            }}
          >
            {ring}
            {_('Finish')}
          </button>
        )}
      </div>
      <div className='text-base-content/70 max-w-md text-sm short:col-start-2 short:self-start'>
        <p dir='auto' className='line-clamp-2'>
          {formatTitle(book.title)}
        </p>
        <ReadingFigures bookHash={bookHash} view={view} onChange={handleChange} />
      </div>
    </div>,
    view,
  );
}
