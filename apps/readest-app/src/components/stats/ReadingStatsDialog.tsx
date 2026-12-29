import React, { useEffect, useRef, useState } from 'react';
import { MdCalendarMonth, MdChecklist, MdMenuBook } from 'react-icons/md';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { useLibraryStore } from '@/store/libraryStore';
import type { AppService } from '@/types/system';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { getDailySeconds, getStreaks, toDateKey } from '@/services/statistics/readingStats';
import {
  getDailySpeeds,
  getSpeedLanguages,
  nameSpeedLanguages,
  type BookReadingSpeed,
  type ReadingSpeedQuarter,
} from '@/services/statistics/readingSpeedStats';
import type { ReadingSpeed, ReadingSpeedUnit, StatBook } from '@/types/statistics';
import { BoxedList, NavigationRow, SettingsRow } from '@/components/settings/primitives';
import SubPageHeader from '@/components/settings/SubPageHeader';
import { formatDuration } from '@/utils/duration';
import { eventDispatcher } from '@/utils/event';
import { getLocale } from '@/utils/misc';
import ReadingTimeChart from './ReadingTimeChart';
import ReadingHeatmap from './ReadingHeatmap';
import ReadingCalendar from './ReadingCalendar';
import BookStatsList from './BookStatsList';
import BookStatsPage from './BookStatsPage';
import { toStatBook } from './bookStatsEntries';
import { formatReadingSpeed } from './formatReadingSpeed';
import { ReadingSpeedPage, ReadingSpeedSection } from './ReadingSpeedStats';

/** Shows or hides Reading Statistics; given a book, it opens on that book's page. */
export const setReadingStatsDialogVisible = (visible: boolean, book?: StatBook) => {
  const dialog = document.getElementById('reading_stats_window');
  if (dialog) {
    const event = new CustomEvent('setDialogVisibility', {
      detail: { visible, book },
    });
    dialog.dispatchEvent(event);
  }
};

interface ReadingStats {
  db: StatisticsDb;
  daily: Map<string, number>;
  totals: { seconds: number; books: number; pages: number };
  speedQuarters: ReadingSpeedQuarter[];
  bookSpeeds: BookReadingSpeed[];
}

/**
 * The language to show for a book's speed that has none: the book's in the
 * library, else the app's.
 */
const getLanguageOf = async (appService: AppService) => {
  // The reader doesn't load the library, so a book opened on its own reads it here.
  const library = useLibraryStore.getState().library;
  const books = library.length ? library : await appService.loadLibraryBooks();
  const languages = new Map(books.map((book) => [book.hash, book.primaryLanguage]));
  const { guessSpeedLanguage } = await import('@/services/statistics/readingSpeed');
  return (md5: string, unit: ReadingSpeedUnit) =>
    guessSpeedLanguage(unit, languages.get(md5), getLocale());
};

const readStats = async (db: StatisticsDb, appService: AppService): Promise<ReadingStats> => {
  const [quarters, totals, speedQuarters, bookSpeeds] = await Promise.all([
    db.getQuarterHourDurations(),
    db.getReadingTotals(),
    db.getReadingSpeedQuarters(),
    db.getBookReadingSpeeds(),
  ]);
  const unnamed = speedQuarters.some((s) => !s.lang) || bookSpeeds.some((s) => !s.lang);
  return {
    db,
    daily: getDailySeconds(quarters),
    totals,
    ...(unnamed
      ? nameSpeedLanguages(
          speedQuarters,
          bookSpeeds,
          // Naming is only for showing: without it, the speeds show as unknown.
          await getLanguageOf(appService).catch((err) => {
            console.warn('Failed to read book languages:', err);
            return () => '';
          }),
        )
      : { speedQuarters, bookSpeeds }),
  };
};

/**
 * A sub-page of the dialog, or null for the statistics themselves. A book's
 * page sits under Statistics by Book.
 */
type StatsPage = 'calendar' | 'books' | 'speed' | { book: StatBook } | null;

const parentOf = (page: StatsPage): StatsPage =>
  typeof page === 'object' && page ? 'books' : null;
const depthOf = (page: StatsPage) => (!page ? 0 : typeof page === 'object' ? 2 : 1);

const PAGE_ENTRY: Record<'calendar' | 'books' | 'speed', string> = {
  calendar: 'stats.readingCalendar',
  books: 'stats.books',
  speed: 'stats.readingSpeed',
};

interface ReadingStatsContentProps {
  page: StatsPage;
  onPage: (page: StatsPage) => void;
}

const ReadingStatsContent: React.FC<ReadingStatsContentProps> = ({ page, onPage }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { user } = useAuth();
  const [stats, setStats] = useState<ReadingStats | null>(null);
  const [failed, setFailed] = useState(false);
  // Statistics by Book is checking entries to merge or delete (#7812).
  const [selecting, setSelecting] = useState(false);
  // The language the Reading Speed page shows.
  const [speedKey, setSpeedKey] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);
  const shownPage = useRef(page);

  // Move focus only on navigation, not when the dialog first renders: into a
  // sub-page's heading, or back to the row that opened it. Back from a book's
  // page, Statistics by Book moves it from its heading to the book's row once
  // it has listed the books again, if the book is still listed.
  useEffect(() => {
    const previous = shownPage.current;
    if (previous === page) return;
    shownPage.current = page;
    setSelecting(false);
    const fromBook = typeof previous === 'object' && !!previous;
    const deeper = depthOf(page) > depthOf(previous);
    const target = contentRef.current?.querySelector<HTMLElement>(
      deeper || fromBook
        ? '[data-subpage-heading]'
        : `[data-setting-id="${PAGE_ENTRY[previous as 'books']}"]`,
    );
    target?.focus();
    if (deeper) target?.scrollIntoView?.({ block: 'start' });
  }, [page]);

  useEffect(() => {
    if (!appService) return;
    let cancelled = false;
    const load = async (db: StatisticsDb) => {
      const loaded = await readStats(db, appService);
      if (!cancelled) setStats(loaded);
    };
    StatisticsDb.open(appService)
      .then(async (db) => {
        await load(db);
        // Only an open book pulls stats, so from the library this device may
        // not have the account's other devices yet: show what's here, then pull.
        if (user && isSyncCategoryEnabled('stats')) {
          // Loaded here so the menus that import this dialog don't pull the
          // sync client (and its API base URL) into their module graph.
          const [{ SyncClient }, { pullStats }] = await Promise.all([
            import('@/libs/sync'),
            import('@/services/statistics/statsSync'),
          ]);
          await pullStats(db, new SyncClient()).catch((err) =>
            console.warn('Failed to pull reading stats:', err),
          );
          await load(db);
        }
      })
      .catch((err) => {
        console.error('Failed to load reading stats:', err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [appService, user]);

  if (failed) {
    return (
      <p className='text-base-content/70 py-10 text-center'>
        {_('Failed to load reading statistics')}
      </p>
    );
  }
  if (!stats) return null;

  const { daily, totals } = stats;
  // After a merge or deletion: Book Details, under the dialog, reads its figures again too.
  const reload = () => {
    void eventDispatcher.dispatch('book-stats-changed');
    if (appService) {
      void readStats(stats.db, appService)
        .then(setStats)
        .catch(() => {});
    }
  };
  const streaks = getStreaks(daily);
  const time = (seconds: number) => formatDuration(Math.floor(seconds / 60), _);
  const days = (count: number) => _('{{count}} days', { count });
  const speed = (speeds: ReadingSpeed[]) => formatReadingSpeed(speeds, getLocale(), _) ?? '—';
  // A speed rarely fits beside its label on a phone: it then moves below the
  // label instead of squeezing it, since long words can't break (#7892).
  const speedRow = 'flex-wrap py-3';

  if (page === 'calendar') {
    return (
      <div ref={contentRef} className='pb-6'>
        <div tabIndex={-1} data-subpage-heading className='outline-hidden'>
          <SubPageHeader
            parentLabel={_('Reading Statistics')}
            currentLabel={_('Reading Calendar')}
            description={_('See which books you read each day and for how long')}
            onBack={() => onPage(null)}
          />
        </div>
        <BoxedList innerClassName='px-2! py-3'>
          <ReadingCalendar db={stats.db} daily={daily} />
        </BoxedList>
      </div>
    );
  }

  const speedLanguages = getSpeedLanguages(stats.speedQuarters);

  if (page === 'speed') {
    return (
      <div ref={contentRef} className='pb-6'>
        <div tabIndex={-1} data-subpage-heading className='outline-hidden'>
          <SubPageHeader
            parentLabel={_('Reading Statistics')}
            currentLabel={_('Reading Speed')}
            description={_('How fast you read in each language, and how it changes over time')}
            onBack={() => onPage(null)}
          />
        </div>
        <ReadingSpeedPage
          languages={speedLanguages}
          quarters={stats.speedQuarters}
          books={stats.bookSpeeds}
          selected={speedKey}
          onSelect={setSpeedKey}
        />
      </div>
    );
  }

  if (typeof page === 'object' && page) {
    return (
      <div ref={contentRef} className='pb-6'>
        <BookStatsPage
          key={page.book.bookMd5}
          db={stats.db}
          book={page.book}
          allDaily={daily}
          reloadKey={stats}
          onBack={() => onPage('books')}
          onChange={reload}
        />
      </div>
    );
  }

  if (page === 'books') {
    return (
      <div ref={contentRef} className='pb-6'>
        <div tabIndex={-1} data-subpage-heading className='outline-hidden'>
          <SubPageHeader
            parentLabel={_('Reading Statistics')}
            currentLabel={_('Statistics by Book')}
            description={_('Each book’s reading time, most recently read first')}
            onBack={() => onPage(null)}
            rightSlot={
              totals.books > 0 && (
                <button
                  type='button'
                  className='btn btn-ghost btn-sm text-base-content -me-4 gap-2 px-3'
                  title={selecting ? undefined : _('Select')}
                  aria-label={selecting ? undefined : _('Select')}
                  onClick={() => setSelecting((v) => !v)}
                >
                  {selecting ? (
                    _('Cancel')
                  ) : (
                    <>
                      <MdChecklist className='h-5 w-5 min-[800px]:h-4 min-[800px]:w-4' />
                      {/* Icon only on narrow screens, so the breadcrumb stays readable. */}
                      <span className='hidden min-[800px]:inline'>{_('Select')}</span>
                    </>
                  )}
                </button>
              )
            }
          />
        </div>
        <BookStatsList
          db={stats.db}
          selecting={selecting}
          onSelectingDone={() => setSelecting(false)}
          reloadKey={stats}
          onChange={reload}
          onOpen={(book) => onPage({ book: toStatBook(book) })}
          // still the page being left: the effect below updates it after this render
          returnTo={
            typeof shownPage.current === 'object' ? shownPage.current?.book.bookMd5 : undefined
          }
        />
      </div>
    );
  }

  return (
    <div ref={contentRef} className='flex flex-col gap-6 pb-6'>
      <BoxedList title={_('Reading Time')} innerClassName='pe-4 py-4'>
        <ReadingTimeChart daily={daily} />
      </BoxedList>
      <BoxedList title={_('Activity')} innerClassName='pe-4 pt-4'>
        <div className='pb-4'>
          <ReadingHeatmap daily={daily} />
        </div>
        <NavigationRow
          title={_('Reading Calendar')}
          icon={MdCalendarMonth}
          onClick={() => onPage('calendar')}
          data-setting-id={PAGE_ENTRY.calendar}
          className='pe-0 text-start'
        />
      </BoxedList>
      {speedLanguages.length > 0 && (
        <ReadingSpeedSection
          languages={speedLanguages}
          quarters={stats.speedQuarters}
          data-setting-id={PAGE_ENTRY.speed}
          onOpen={(key) => {
            setSpeedKey(key);
            onPage('speed');
          }}
        />
      )}
      <BoxedList title={_('Overview')}>
        <SettingsRow label={_('Today')}>
          <span className='tabular-nums'>{time(daily.get(toDateKey(new Date())) ?? 0)}</span>
        </SettingsRow>
        <SettingsRow label={_('Reading Speed Today')} className={speedRow}>
          <span className='ms-auto flex flex-col gap-1 text-end tabular-nums'>
            {speed(
              speedLanguages.flatMap(({ key, lang }) => {
                const today = getDailySpeeds(stats.speedQuarters, key).get(toDateKey(new Date()));
                return today ? [{ ...today, lang }] : [];
              }),
            )}
          </span>
        </SettingsRow>
        <SettingsRow label={_('Current Streak')}>
          <span className='tabular-nums'>{days(streaks.current)}</span>
        </SettingsRow>
        <SettingsRow label={_('Longest Streak')}>
          <span className='tabular-nums'>{days(streaks.longest)}</span>
        </SettingsRow>
      </BoxedList>
      <BoxedList title={_('All Time')}>
        <SettingsRow label={_('Reading Time')}>
          <span className='tabular-nums'>{time(totals.seconds)}</span>
        </SettingsRow>
        <SettingsRow label={_('Reading Speed')} className={speedRow}>
          <span className='ms-auto flex flex-col gap-1 text-end tabular-nums'>
            {speed(speedLanguages.map(({ lang, total }) => ({ ...total, lang })))}
          </span>
        </SettingsRow>
        <SettingsRow label={_('Books')}>
          <span className='tabular-nums'>{totals.books.toLocaleString(getLocale())}</span>
        </SettingsRow>
        <SettingsRow label={_('Pages')}>
          <span className='tabular-nums'>{totals.pages.toLocaleString(getLocale())}</span>
        </SettingsRow>
        <NavigationRow
          title={_('Statistics by Book')}
          icon={MdMenuBook}
          onClick={() => onPage('books')}
          data-setting-id={PAGE_ENTRY.books}
          className='pe-0 text-start'
        />
      </BoxedList>
    </div>
  );
};

export const ReadingStatsDialog: React.FC = () => {
  const _ = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [page, setPage] = useState<StatsPage>(null);

  useEffect(() => {
    const handleCustomEvent = (event: CustomEvent) => {
      setIsOpen(event.detail.visible);
      setPage(event.detail.book ? { book: event.detail.book } : null);
    };

    const el = document.getElementById('reading_stats_window');
    if (el) {
      el.addEventListener('setDialogVisibility', handleCustomEvent as EventListener);
    }

    return () => {
      if (el) {
        el.removeEventListener('setDialogVisibility', handleCustomEvent as EventListener);
      }
    };
  }, []);

  return (
    <Dialog
      id='reading_stats_window'
      isOpen={isOpen}
      title={_('Reading Statistics')}
      onClose={() => setIsOpen(false)}
      onBack={page ? () => setPage(parentOf(page)) : undefined}
      useOverlayScroll
      boxClassName='sm:h-[85%]! sm:w-[560px]! sm:max-w-(--breakpoint-sm)!'
      contentClassName='px-4! sm:px-6!'
    >
      {isOpen && <ReadingStatsContent page={page} onPage={setPage} />}
    </Dialog>
  );
};

export default ReadingStatsDialog;
