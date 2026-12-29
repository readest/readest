import React, { useCallback, useEffect, useState } from 'react';
import { MdCallMerge, MdOutlineDelete, MdShare } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import type { StatisticsDb } from '@/services/statistics/statisticsDb';
import {
  getDailySeconds,
  getReadingCard,
  type ReadingCard,
} from '@/services/statistics/readingStats';
import { BoxedList, SettingsRow } from '@/components/settings/primitives';
import SubPageHeader from '@/components/settings/SubPageHeader';
import ModalPortal from '@/components/ModalPortal';
import type { BookStats, StatBook } from '@/types/statistics';
import { formatDate } from '@/utils/book';
import { formatDuration } from '@/utils/duration';
import { eventDispatcher } from '@/utils/event';
import { getLocale } from '@/utils/misc';
import BookStatsDeleteAlert from './BookStatsDeleteAlert';
import BookStatsMergeDialog from './BookStatsMergeDialog';
import ReadingHeatmap from './ReadingHeatmap';
import { toStatBook } from './bookStatsEntries';

const ReadingCardDialog = React.lazy(() => import('./ReadingCardDialog'));

interface BookStatsPageProps {
  db: StatisticsDb;
  /** The book, with its library title and authors when it has no statistics yet. */
  book: StatBook;
  /** Seconds read each day in all books, for the streak on a shared card. */
  allDaily: Map<string, number>;
  /** Changes when the dialog reads its statistics again (after a pull, a merge or a deletion). */
  reloadKey: unknown;
  onBack: () => void;
  /** The book's statistics changed: the dialog's totals are read again. */
  onChange: () => void;
}

interface BookFigures {
  stats: BookStats | null;
  card: ReadingCard | null;
  daily: Map<string, number>;
  /** Seconds per page read, a page read twice counted twice. */
  pace: number | null;
}

const ACTION_ROW =
  'flex w-full items-center gap-3 py-3 pe-4 text-start transition-colors duration-150 focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset';
const ACTION_ICON = 'bg-base-200 flex h-9 w-9 shrink-0 items-center justify-center rounded-full';

/**
 * A book's page in Reading Statistics (#7908): its figures, the days it was
 * read, and merging other entries into it or deleting its statistics.
 */
const BookStatsPage: React.FC<BookStatsPageProps> = ({
  db,
  book,
  allDaily,
  reloadKey,
  onBack,
  onChange,
}) => {
  const _ = useTranslation();
  const [figures, setFigures] = useState<BookFigures | null>(null);
  const [failed, setFailed] = useState(false);
  // the other entries, while those to merge into this book are picked
  const [others, setOthers] = useState<BookStats[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [sharing, setSharing] = useState(false);

  const load = useCallback(async () => {
    const [[stats], events] = await Promise.all([
      db.getBookStats(book.bookMd5),
      db.getBookEvents(book.bookMd5),
    ]);
    const read = events.filter((e) => e.duration > 0);
    setFigures({
      stats: stats ?? null,
      card: getReadingCard(read),
      daily: getDailySeconds(
        read.map((e) => ({ quarter: Math.floor(e.startTime / 900), seconds: e.duration })),
      ),
      pace: read.length ? read.reduce((sum, e) => sum + e.duration, 0) / read.length : null,
    });
  }, [db, book.bookMd5]);

  const refresh = useCallback(
    () =>
      load()
        .then(() => setFailed(false))
        .catch((err) => {
          console.error('Failed to load book statistics:', err);
          setFailed(true);
        }),
    [load],
  );

  useEffect(() => {
    void refresh();
  }, [refresh, reloadKey]);

  // Keep the statistics' own title and authors; a book never read has only the library's.
  const target = figures?.stats ? toStatBook(figures.stats) : book;
  // The heading is there from the start: the dialog moves focus to it as the page opens.
  const heading = (
    <div tabIndex={-1} data-subpage-heading className='outline-hidden'>
      <SubPageHeader
        parentLabel={_('Statistics by Book')}
        currentLabel={target.title}
        cutCurrentLabel
        description={target.authors}
        onBack={onBack}
      />
    </div>
  );
  if (failed) {
    return (
      <>
        {heading}
        <p className='text-base-content/70 py-10 text-center'>
          {_('Failed to load reading statistics')}
        </p>
      </>
    );
  }
  if (!figures) return heading;
  const { stats, daily, pace } = figures;
  const locale = getLocale();
  const value = (text: string) => <span className='tabular-nums'>{text}</span>;

  const pickMergeSource = async () => {
    const all = await db.getBookStats();
    setOthers(all.filter((b) => b.md5 !== book.bookMd5));
  };

  return (
    <>
      {heading}
      <div className='flex flex-col gap-6'>
        {stats ? (
          <BoxedList>
            <SettingsRow label={_('Reading Time')}>
              {value(formatDuration(Math.floor(stats.seconds / 60), _))}
            </SettingsRow>
            <SettingsRow label={_('Pages Read')}>
              {value(stats.pages.toLocaleString(locale))}
            </SettingsRow>
            {pace !== null && (
              <SettingsRow label={_('Average Pace')}>
                {value(
                  _('{{minutes}} min/page', {
                    minutes: (pace / 60).toLocaleString(locale, { maximumFractionDigits: 1 }),
                  }),
                )}
              </SettingsRow>
            )}
            <SettingsRow label={_('Days Read')}>
              {value([...daily.values()].filter((s) => s > 0).length.toLocaleString(locale))}
            </SettingsRow>
            <SettingsRow label={_('Last Read')}>
              {value(formatDate(stats.lastRead * 1000) ?? '')}
            </SettingsRow>
          </BoxedList>
        ) : (
          <p className='text-base-content/70 px-4'>{_('No reading statistics yet')}</p>
        )}
        {stats && (
          <BoxedList title={_('Reading Days')} innerClassName='pe-4 pt-4 pb-1'>
            <ReadingHeatmap
              daily={daily}
              initialYear={new Date(stats.lastRead * 1000).getFullYear()}
            />
          </BoxedList>
        )}
        <BoxedList>
          {figures.card && stats?.md5 === book.bookMd5 && (
            <button type='button' className={ACTION_ROW} onClick={() => setSharing(true)}>
              <span className={ACTION_ICON}>
                <MdShare className='h-5 w-5' />
              </span>
              {_('Share Reading Card')}
            </button>
          )}
          <button
            type='button'
            className={ACTION_ROW}
            onClick={() =>
              void pickMergeSource().catch((err) => {
                console.error('Failed to load statistics:', err);
                eventDispatcher.dispatch('toast', {
                  type: 'error',
                  message: _('Failed to load reading statistics'),
                });
              })
            }
          >
            <span className={ACTION_ICON}>
              <MdCallMerge className='h-5 w-5' />
            </span>
            {_('Merge Statistics')}
          </button>
          {stats && (
            <button type='button' className={ACTION_ROW} onClick={() => setDeleting(true)}>
              <span className={ACTION_ICON}>
                <MdOutlineDelete className='text-error h-5 w-5' />
              </span>
              {_('Delete Statistics')}
            </button>
          )}
        </BoxedList>
      </div>
      {sharing && figures.card && stats?.md5 === book.bookMd5 && (
        <React.Suspense fallback={null}>
          {/* Inside the statistics dialog, its box would hold this one to its own width. */}
          <ModalPortal showOverlay={false}>
            <ReadingCardDialog
              key={target.bookMd5}
              card={figures.card}
              book={target}
              daily={allDaily}
              onClose={() => setSharing(false)}
            />
          </ModalPortal>
        </React.Suspense>
      )}
      {others && (
        <BookStatsMergeDialog
          db={db}
          books={others}
          keep={{ book: target, stats }}
          onClose={() => setOthers(null)}
          onDone={() => {
            setOthers(null);
            // Read here too: the dialog's reload doesn't reach the page when its totals fail.
            void refresh();
            onChange();
          }}
        />
      )}
      {deleting && (
        <BookStatsDeleteAlert
          db={db}
          books={[target]}
          onClose={() => setDeleting(false)}
          onDone={() => {
            onChange();
            onBack();
          }}
        />
      )}
    </>
  );
};

export default BookStatsPage;
