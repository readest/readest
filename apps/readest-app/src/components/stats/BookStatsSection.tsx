import clsx from 'clsx';
import React, { useCallback, useEffect, useState } from 'react';
import { MdChevronRight, MdExpandLess, MdExpandMore } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { saveSysSettings } from '@/helpers/settings';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { BookStats, StatBook } from '@/types/statistics';
import { formatDate } from '@/utils/book';
import { formatDuration } from '@/utils/duration';
import { getLocale } from '@/utils/misc';
import { eventDispatcher } from '@/utils/event';
import { setReadingStatsDialogVisible } from './ReadingStatsDialog';
import { toStatBook } from './bookStatsEntries';

interface BookStatsSectionProps {
  book: Pick<Book, 'hash' | 'title' | 'author'>;
  /** The column classes of the grids around it in Book Details. */
  gridColumns: string;
}

/**
 * Book Details: this book's reading statistics (#7494). Its page in Reading
 * Statistics has the rest, and merges or deletes them (#7908).
 */
const BookStatsSection: React.FC<BookStatsSectionProps> = ({ book, gridColumns }) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const { settings } = useSettingsStore();
  // undefined while loading, null when the book has no statistics
  const [stats, setStats] = useState<BookStats | null | undefined>(undefined);
  const collapsed = settings.metadataStatsCollapsed;
  // Keep the statistics' own title and authors; a book never read has none yet.
  const target: StatBook = stats
    ? toStatBook(stats)
    : { bookMd5: book.hash, title: book.title, authors: book.author };

  const load = useCallback(async () => {
    if (!appService) return;
    const opened = await StatisticsDb.open(appService);
    const [entry] = await opened.getBookStats(book.hash);
    setStats(entry ?? null);
  }, [appService, book.hash]);

  useEffect(() => {
    const reload = () => {
      load().catch((err) => console.error('Failed to load book statistics:', err));
    };
    reload();
    // merged or deleted on the book's page in Reading Statistics
    eventDispatcher.on('book-stats-changed', reload);
    return () => eventDispatcher.off('book-stats-changed', reload);
  }, [load]);

  const toggleCollapse = () => {
    saveSysSettings(envConfig, 'metadataStatsCollapsed', !collapsed);
  };

  return (
    <div className='metadata-stats'>
      <button
        className={clsx(
          'flex w-full items-center justify-between px-4 py-3 text-start transition-colors',
          collapsed ? 'hover:bg-base-200 rounded-lg' : '',
        )}
        onClick={toggleCollapse}
      >
        <span className='text-neutral-content/85 text-base font-semibold'>
          {_('Reading Statistics')}
        </span>
        {collapsed ? <MdExpandMore className='h-5 w-5' /> : <MdExpandLess className='h-5 w-5' />}
      </button>
      {!collapsed && stats !== undefined && (
        <div className='px-4 py-1'>
          {stats ? (
            <div className={clsx('grid gap-4 break-words', gridColumns)}>
              <div className='overflow-hidden'>
                <span className='font-bold'>{_('Reading Time')}</span>
                <p className='text-neutral-content text-sm'>
                  {formatDuration(Math.floor(stats.seconds / 60), _)}
                </p>
              </div>
              <div className='overflow-hidden pe-1 text-end sm:text-start'>
                <span className='font-bold'>{_('Pages Read')}</span>
                <p className='text-neutral-content text-sm'>
                  {stats.pages.toLocaleString(getLocale())}
                </p>
              </div>
              <div className='overflow-hidden'>
                <span className='font-bold'>{_('Last Read')}</span>
                <p className='text-neutral-content text-sm'>
                  {formatDate(stats.lastRead * 1000) ?? ''}
                </p>
              </div>
            </div>
          ) : (
            <p className='text-neutral-content text-sm'>{_('No reading statistics yet')}</p>
          )}
          <button
            type='button'
            className='btn btn-ghost btn-sm touch-target -ms-3 mt-2 gap-1 px-3 font-normal'
            onClick={() => setReadingStatsDialogVisible(true, target)}
          >
            {_('More Statistics')}
            <MdChevronRight className='h-5 w-5 rtl:-scale-x-100' />
          </button>
        </div>
      )}
    </div>
  );
};

export default BookStatsSection;
