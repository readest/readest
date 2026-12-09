import clsx from 'clsx';
import React, { useCallback, useEffect, useState } from 'react';
import { MdCallMerge, MdExpandLess, MdExpandMore, MdOutlineDelete } from 'react-icons/md';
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
import BookStatsDeleteAlert from './BookStatsDeleteAlert';
import BookStatsMergeDialog from './BookStatsMergeDialog';
import { toStatBook } from './bookStatsEntries';

interface BookStatsSectionProps {
  book: Pick<Book, 'hash' | 'title' | 'author'>;
}

const ACTION = 'btn btn-ghost btn-sm touch-target gap-2 px-3 font-normal';

/**
 * Book Details: this book's reading statistics (#7494). They can be deleted,
 * and another entry (the same book read under another file) merged into them.
 */
const BookStatsSection: React.FC<BookStatsSectionProps> = ({ book }) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const [db, setDb] = useState<StatisticsDb | null>(null);
  // undefined while loading, null when the book has no statistics
  const [stats, setStats] = useState<BookStats | null | undefined>(undefined);
  // the other entries, while those to merge into this book are picked
  const [others, setOthers] = useState<BookStats[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const collapsed = settings.metadataStatsCollapsed;
  // Keep the statistics' own title and authors; a book never read has none yet.
  const target: StatBook = stats
    ? toStatBook(stats)
    : { bookMd5: book.hash, title: book.title, authors: book.author };

  const load = useCallback(async () => {
    if (!appService) return;
    const opened = await StatisticsDb.open(appService);
    const [entry] = await opened.getBookStats(book.hash);
    setDb(opened);
    setStats(entry ?? null);
  }, [appService, book.hash]);

  useEffect(() => {
    load().catch((err) => console.error('Failed to load book statistics:', err));
  }, [load]);

  const toggleCollapse = () => {
    saveSysSettings(envConfig, 'metadataStatsCollapsed', !collapsed);
  };

  const pickMergeSource = async () => {
    if (!db) return;
    const all = await db.getBookStats();
    setOthers(all.filter((b) => b.md5 !== book.hash));
  };

  const mergeAction = (
    <button
      type='button'
      className={ACTION}
      onClick={() =>
        void pickMergeSource().catch((err) => console.error('Failed to load statistics:', err))
      }
    >
      <MdCallMerge className='h-5 w-5' />
      {_('Merge Statistics')}
    </button>
  );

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
            <div className='grid grid-cols-2 gap-4 sm:grid-cols-3'>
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
          <div className='-ms-3 mt-2 flex flex-wrap'>
            {mergeAction}
            {stats && (
              <button type='button' className={ACTION} onClick={() => setDeleting(true)}>
                <MdOutlineDelete className='text-error h-5 w-5' />
                {_('Delete Statistics')}
              </button>
            )}
          </div>
        </div>
      )}
      {others && db && (
        <BookStatsMergeDialog
          db={db}
          books={others}
          keep={{ book: target, stats: stats ?? null }}
          onClose={() => setOthers(null)}
          onDone={() => {
            setOthers(null);
            void load();
          }}
        />
      )}
      {deleting && db && (
        <BookStatsDeleteAlert
          db={db}
          books={[target]}
          onClose={() => setDeleting(false)}
          onDone={() => void load()}
        />
      )}
    </div>
  );
};

export default BookStatsSection;
