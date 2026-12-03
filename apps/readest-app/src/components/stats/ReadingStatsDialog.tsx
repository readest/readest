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
import {
  getDailyReadingSpeeds,
  getDailySeconds,
  getStreaks,
  toDateKey,
} from '@/services/statistics/readingStats';
import {
  getSpeedLanguages,
  nameSpeedLanguages,
  type BookReadingSpeed,
  type ReadingSpeedQuarter,
} from '@/services/statistics/readingSpeedStats';
import type { ReadingSpeed, ReadingSpeedUnit } from '@/types/statistics';
import { BoxedList, NavigationRow, SettingsRow } from '@/components/settings/primitives';
import SubPageHeader from '@/components/settings/SubPageHeader';
import { formatDuration } from '@/utils/duration';
import { getLocale } from '@/utils/misc';
import ReadingTimeChart from './ReadingTimeChart';
import ReadingHeatmap from './ReadingHeatmap';
import ReadingCalendar from './ReadingCalendar';
import BookStatsList from './BookStatsList';
import { formatReadingSpeedByLanguage } from './formatReadingSpeed';
import { ReadingSpeedPage, ReadingSpeedSection } from './ReadingSpeedStats';

export const setReadingStatsDialogVisible = (visible: boolean) => {
  const dialog = document.getElementById('reading_stats_window');
  if (dialog) {
    const event = new CustomEvent('setDialogVisibility', {
      detail: { visible },
    });
    dialog.dispatchEvent(event);
  }
};

interface ReadingStats {
  db: StatisticsDb;
  daily: Map<string, number>;
  totals: { seconds: number; books: number; pages: number };
  /** Speeds by date key, for the day the statistics were read. */
  dailySpeed: Map<string, ReadingSpeed[]>;
  totalSpeed: ReadingSpeed[];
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
  const today = new Date();
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const dayEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
  const [quarters, totals, samples, totalSpeed, speedQuarters, bookSpeeds] = await Promise.all([
    db.getQuarterHourDurations(),
    db.getReadingTotals(),
    db.getReadingSpeedSamples(dayStart, dayEnd, true),
    db.getReadingSpeedTotals(true),
    db.getReadingSpeedQuarters(),
    db.getBookReadingSpeeds(),
  ]);
  const dailySpeed = getDailyReadingSpeeds(samples, dayStart, dayEnd);
  const unnamed = speedQuarters.some((s) => !s.lang) || bookSpeeds.some((s) => !s.lang);
  return {
    db,
    daily: getDailySeconds(quarters),
    totals,
    dailySpeed,
    totalSpeed,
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

/** A sub-page of the dialog, or null for the statistics themselves. */
type StatsPage = 'calendar' | 'books' | 'speed' | null;

const PAGE_ENTRY: Record<NonNullable<StatsPage>, string> = {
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
  // sub-page's heading, or back to the row that opened it.
  useEffect(() => {
    const previous = shownPage.current;
    if (previous === page) return;
    shownPage.current = page;
    setSelecting(false);
    const target = contentRef.current?.querySelector<HTMLElement>(
      page ? '[data-subpage-heading]' : `[data-setting-id="${PAGE_ENTRY[previous!]}"]`,
    );
    target?.focus();
    if (page) target?.scrollIntoView?.({ block: 'start' });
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
  const streaks = getStreaks(daily);
  const time = (seconds: number) => formatDuration(Math.floor(seconds / 60), _);
  const days = (count: number) => _('{{count}} days', { count });
  const speed = (speeds: ReadingSpeed[]) =>
    formatReadingSpeedByLanguage(speeds, getLocale(), _) ?? '—';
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
          onChange={() => {
            if (appService) {
              void readStats(stats.db, appService)
                .then(setStats)
                .catch(() => {});
            }
          }}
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
            {speed(stats.dailySpeed.get(toDateKey(new Date())) ?? [])}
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
            {speed(stats.totalSpeed)}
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
      setPage(null);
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
      onBack={page ? () => setPage(null) : undefined}
      useOverlayScroll
      boxClassName='sm:h-[85%]! sm:w-[560px]! sm:max-w-(--breakpoint-sm)!'
      contentClassName='px-4! sm:px-6!'
    >
      {isOpen && <ReadingStatsContent page={page} onPage={setPage} />}
    </Dialog>
  );
};

export default ReadingStatsDialog;
