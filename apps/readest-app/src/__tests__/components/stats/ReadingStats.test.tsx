import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import ReadingHeatmap from '@/components/stats/ReadingHeatmap';
import ReadingStatsDialog, {
  setReadingStatsDialogVisible,
} from '@/components/stats/ReadingStatsDialog';
import ReadingTimeChart from '@/components/stats/ReadingTimeChart';
// The dialog imports this only for speed with no language. Loaded here, the
// first such test doesn't spend ~0.9 s of its wait on it.
import '@/services/statistics/readingSpeed';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';

const env = vi.hoisted(() => ({
  appService: { loadLibraryBooks: async () => [] } as object,
  envConfig: {},
}));
const db = vi.hoisted(() => ({
  open: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, p?: Record<string, unknown>) =>
    p ? s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(p[k] ?? '')) : s,
}));
vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getLocale: () => 'de-DE',
}));
vi.mock('@/services/statistics/statisticsDb', () => ({ StatisticsDb: db }));
const sync = vi.hoisted(() => ({ user: null as object | null, pullStats: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: sync.user }) }));
vi.mock('@/services/sync/syncCategories', () => ({ isSyncCategoryEnabled: () => true }));
vi.mock('@/services/statistics/statsSync', () => ({ pullStats: sync.pullStats }));
vi.mock('@/libs/sync', () => ({ SyncClient: class {} }));

// A test that opens the Reading Statistics dialog takes up to a second alone
// (its first role query ~0.3 s) and several times that on a busy machine, so
// give the tests and their waits room.
vi.setConfig({ testTimeout: 15_000 });
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ReadingHeatmap keyboard access', () => {
  it('moves the selected day with arrow keys and announces it', () => {
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    render(<ReadingHeatmap daily={new Map([['2026-10-22', 1800]])} />);
    const grid = screen.getByRole('group', { name: 'Reading activity' });
    const status = screen.getByRole('status');

    fireEvent.focus(grid);
    expect(status.textContent).toContain('21');
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(status.textContent).toContain('22');
    expect(status.textContent).toContain('30m');
    fireEvent.keyDown(grid, { key: 'ArrowLeft' });
    expect(status.textContent).toContain('15');
  });
});

describe('ReadingTimeChart keyboard access', () => {
  it('is one tab stop whose arrow keys step through the bars', () => {
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    render(<ReadingTimeChart daily={new Map([['2026-10-20', 1800]])} />);
    const chart = screen.getByRole('group', { name: 'Reading Time' });
    expect(chart.querySelectorAll('button')).toHaveLength(0);
    const status = screen.getByRole('status');

    fireEvent.focus(chart);
    expect(status.textContent).toContain('21');
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(status.textContent).toContain('20');
    expect(screen.getByText('30m')).toBeTruthy();
  });
});

describe('ReadingTimeChart calendar periods', () => {
  // Wednesday: the week so far is Sunday 10-18 to today, and 10-16 is last week.
  const daily = new Map([
    ['2026-10-16', 1800],
    ['2026-10-20', 600],
  ]);

  it('shows the calendar week so far and steps back to the previous one', () => {
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    render(<ReadingTimeChart daily={daily} />);
    const status = screen.getByRole('status');
    const previous = screen.getByRole('button', { name: 'Previous Week' });
    const next = screen.getByRole('button', { name: 'Next Week' });

    // 10 minutes over the four days read so far, Sunday to today.
    expect(status.textContent).toBe('10mDaily average 2m');
    expect(next).toHaveProperty('disabled', true);
    expect(previous).toHaveProperty('disabled', false);

    fireEvent.click(previous);
    expect(status.textContent).toBe('30mDaily average 4m');
    // Nothing was read before that week.
    expect(previous).toHaveProperty('disabled', true);
    expect(next).toHaveProperty('disabled', false);
    fireEvent.click(next);
    expect(status.textContent).toBe('10mDaily average 2m');
  });

  it('labels the month and year it shows, and opens on the current one', () => {
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    render(<ReadingTimeChart daily={new Map([...daily, ['2026-09-05', 60]])} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Month' }));
    expect(screen.getByText('Oktober 2026')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous Month' }));
    expect(screen.getByText('September 2026')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Year' }));
    expect(screen.getByText('2026')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous Year' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('status').textContent).toContain('41m');
  });

  it('leaves readings dated after today out of the total and the scale', () => {
    // A synced device whose clock runs ahead can store a reading for Friday.
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    const { container } = render(
      <ReadingTimeChart daily={new Map([...daily, ['2026-10-23', 3600]])} />,
    );
    expect(screen.getByRole('status').textContent).toBe('10mDaily average 2m');
    // 10-20 is the week's longest reading so far, so its bar is full height.
    expect(container.querySelector<HTMLElement>('[data-index="2"] > span')!.style.height).toBe(
      '100%',
    );
    // October's bar is the current month: it holds 10-16 and 10-20, not 10-23.
    fireEvent.click(screen.getByRole('radio', { name: 'Year' }));
    expect(screen.getByRole('status').textContent).toMatch(/^40mDaily average/);
  });

  it('does not select days that have not come yet', () => {
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    const { container } = render(<ReadingTimeChart daily={daily} />);
    const chart = screen.getByRole('group', { name: 'Reading Time' });
    const status = screen.getByRole('status');

    fireEvent.focus(chart);
    expect(status.textContent).toContain('21');
    fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(status.textContent).toContain('21');
    expect(container.querySelectorAll('[data-index]')).toHaveLength(4);
  });
});

describe('pointer behavior', () => {
  it('leaves the headline and footer alone on hover, and selects on click', () => {
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    const daily = new Map([['2026-10-20', 1800]]);
    const { container } = render(
      <>
        <ReadingTimeChart daily={daily} />
        <ReadingHeatmap daily={daily} />
      </>,
    );
    const [chartStatus, heatmapStatus] = screen.getAllByRole('status');
    const chartBefore = chartStatus!.textContent;
    const heatmapBefore = heatmapStatus!.textContent;
    // The week runs Sunday 10-18 to Saturday 10-24, so 10-20 is its third bar.
    const bar = container.querySelector('[data-index="2"]')!;
    const day = container.querySelector('[data-date="2026-10-20"]')!;

    fireEvent.mouseOver(bar);
    fireEvent.mouseOver(day);
    expect(chartStatus!.textContent).toBe(chartBefore);
    expect(heatmapStatus!.textContent).toBe(heatmapBefore);

    fireEvent.pointerDown(bar);
    fireEvent.click(bar);
    expect(chartStatus!.textContent).toContain('20');
    fireEvent.click(bar);
    expect(chartStatus!.textContent).toBe(chartBefore);

    fireEvent.click(day);
    expect(heatmapStatus!.textContent).toContain('20');
    expect(heatmapStatus!.textContent).toContain('30m');
  });
});

describe('arrow keys inside a Dialog', () => {
  // Dialog stops every keydown at its own node, before React's root listener.
  const InDialog = ({ children }: { children: React.ReactNode }) => (
    <div ref={(el) => el?.addEventListener('keydown', (e) => e.stopPropagation())}>{children}</div>
  );

  it('still steps the chart and the heatmap', () => {
    vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00'), toFake: ['Date'] });
    render(
      <InDialog>
        <ReadingTimeChart daily={new Map()} />
        <ReadingHeatmap daily={new Map()} />
      </InDialog>,
    );
    const [chartStatus, heatmapStatus] = screen.getAllByRole('status');
    const chart = screen.getByRole('group', { name: 'Reading Time' });
    fireEvent.focus(chart);
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(chartStatus!.textContent).toContain('20');

    const heatmap = screen.getByRole('group', { name: 'Reading activity' });
    fireEvent.focus(heatmap);
    fireEvent.keyDown(heatmap, { key: 'ArrowDown' });
    expect(heatmapStatus!.textContent).toContain('22');
  });
});

describe('ReadingStatsDialog', () => {
  const emptySpeeds = {
    getReadingSpeedSamples: async () => [],
    getReadingSpeedQuarters: async () => [],
    getBookReadingSpeeds: async () => [],
  };
  const speedQuarter = (
    lang: string,
    unit: string,
    count: number,
    durationMs: number,
    daysAgo = 0,
  ) => ({
    quarter: Math.floor((Date.now() - daysAgo * 86_400_000) / 900_000),
    md5: 'm1',
    lang,
    unit,
    count,
    durationMs,
  });
  // An overview row: its label, then each speed.
  const row = (label: string) =>
    screen
      .getAllByText(label)
      .map((el) => el.closest('[class*="min-h-14"]'))
      .find(Boolean)!.textContent;
  const openDialog = async () => {
    render(<ReadingStatsDialog />);
    await act(async () => setReadingStatsDialogVisible(true));
  };

  // Speed with no language (saved before languages were recorded, v0.12.26):
  // its books' library languages as `books` lists them.
  const unnamedSpeed = async (books: Book[], fromDisk = false) => {
    useLibraryStore.setState({ library: fromDisk ? [] : books });
    const loadLibraryBooks = vi.fn(async () => books);
    const quarter = Math.floor(Date.now() / 900_000);
    const q = (md5: string, lang: string, unit: string, count: number) => ({
      quarter,
      md5,
      lang,
      unit,
      count,
      durationMs: 60_000,
    });
    db.open.mockResolvedValue({
      ...emptySpeeds,
      getReadingSpeedQuarters: async () => [
        q('m1', '', 'words', 300),
        q('m1', 'fr', 'words', 100),
        q('gone', '', 'words', 150),
        q('gone', '', 'characters', 420),
      ],
      getQuarterHourDurations: async () => [],
      getBookQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: 0, pages: 0 }),
    });
    const appService = env.appService;
    env.appService = { loadLibraryBooks };
    try {
      await openDialog();
      await screen.findByRole('button', { name: /Französisch/ });
    } finally {
      env.appService = appService;
      useLibraryStore.setState({ library: [] });
    }
    return { loadLibraryBooks };
  };

  it('shows speed with no language as its book’s language, else the app’s', async () => {
    const { loadLibraryBooks } = await unnamedSpeed([
      { hash: 'm1', primaryLanguage: 'fr-CA' } as Book,
    ]);
    // the book's French joins the French recorded since
    expect(screen.getByRole('button', { name: /Französisch/ }).textContent).toContain(
      '200 words/min',
    );
    // a book no longer in the library: the app is in German
    expect(screen.getByRole('button', { name: /Deutsch/ }).textContent).toContain('150 words/min');
    // but its characters aren't German
    expect(screen.getByRole('button', { name: /Unknown/ }).textContent).toContain(
      '420 characters/min',
    );
    // today's and the all-time speed name them the same way (#8185)
    for (const label of ['Reading Speed Today', 'Reading Speed']) {
      expect(row(label)).toContain('Französisch200 words/min');
      expect(row(label)).toContain('Deutsch150 words/min');
      expect(row(label)).toContain('Unknown420 characters/min');
    }
    expect(loadLibraryBooks).not.toHaveBeenCalled();
  });

  it('reads the library from disk for speed with no language when it isn’t loaded', async () => {
    const { loadLibraryBooks } = await unnamedSpeed(
      [{ hash: 'm1', primaryLanguage: 'fr' } as Book],
      true,
    );
    expect(loadLibraryBooks).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Französisch/ }).textContent).toContain(
      '200 words/min',
    );
  });

  it('formats all-time counts with the app locale', async () => {
    db.open.mockResolvedValue({
      ...emptySpeeds,
      getQuarterHourDurations: async () => [],
      getBookQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: 1234, pages: 56789 }),
    });
    await openDialog();
    expect(await screen.findByText('56.789')).toBeTruthy();
    expect(screen.getByText('1.234')).toBeTruthy();
  });

  it('shows today’s and all-time reading speeds', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-07T12:00:00'), toFake: ['Date'] });
    db.open.mockResolvedValue({
      getQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: 0, pages: 0 }),
      getReadingSpeedQuarters: async () => [
        speedQuarter('', 'characters', 300, 60_000),
        speedQuarter('', 'characters', 180, 60_000, 2),
      ],
      getBookReadingSpeeds: async () => [],
    });
    await openDialog();
    expect(await screen.findByText('300 characters/min')).toBeTruthy();
    expect(screen.getByText('240 characters/min')).toBeTruthy();
  });

  it('labels separate reading speeds for languages that use the same unit', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-07T12:00:00'), toFake: ['Date'] });
    db.open.mockResolvedValue({
      ...emptySpeeds,
      getQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: 0, pages: 0 }),
      getReadingSpeedQuarters: async () => [
        speedQuarter('en', 'words', 220, 60_000),
        speedQuarter('fr', 'words', 180, 60_000),
      ],
    });
    await openDialog();
    await screen.findByText('Reading Speed Today');
    for (const label of ['Reading Speed Today', 'Reading Speed']) {
      expect(row(label)).toContain('Englisch220 words/min');
      expect(row(label)).toContain('Französisch180 words/min');
    }
  });

  it('shows no speed for today once the dialog stays open past midnight', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-07T23:59:00'), toFake: ['Date'] });
    db.open.mockResolvedValue({
      getQuarterHourDurations: async () => [],
      getBookQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: 0, pages: 0 }),
      getReadingSpeedSamples: async () => [],
      getReadingSpeedQuarters: async () => [speedQuarter('', 'characters', 300, 30_000)],
      getBookReadingSpeeds: async () => [],
    });
    await openDialog();
    expect(await screen.findAllByText('600 characters/min')).toHaveLength(2);
    vi.setSystemTime(new Date('2026-11-08T00:01:00'));
    // the calendar and back re-renders the overview without reloading it
    fireEvent.click(screen.getByRole('button', { name: 'Reading Calendar' }));
    await screen.findByRole('group', { name: 'Reading Calendar' });
    fireEvent.click(screen.getByRole('button', { name: 'Reading Statistics' }));
    expect(screen.getAllByText('600 characters/min')).toHaveLength(1);
  });

  it("pulls the account's stats from other devices, then shows them", async () => {
    let pulled = false;
    sync.user = { id: 'u' };
    sync.pullStats.mockImplementation(async () => {
      pulled = true;
    });
    db.open.mockResolvedValue({
      ...emptySpeeds,
      getQuarterHourDurations: async () => [],
      getBookQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: pulled ? 40 : 3, pages: 0 }),
    });
    await openDialog();
    expect(sync.pullStats).toHaveBeenCalled();
    expect(await screen.findByText('40')).toBeTruthy();
    sync.user = null;
  });

  it('says so when the statistics fail to load', async () => {
    db.open.mockRejectedValue(new Error('locked'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await openDialog();
    expect(await screen.findByText('Failed to load reading statistics')).toBeTruthy();
  });

  it('opens the calendar from a compact entry below the heatmap and returns to statistics', async () => {
    const calendarQuery = vi.fn(async () => []);
    db.open.mockResolvedValue({
      ...emptySpeeds,
      getQuarterHourDurations: async () => [],
      getBookQuarterHourDurations: calendarQuery,
      getReadingTotals: async () => ({ seconds: 0, books: 0, pages: 0 }),
    });
    await openDialog();
    await screen.findByText('All Time');
    expect(screen.queryByRole('group', { name: 'Reading Calendar' })).toBeNull();
    const entry = screen.getByRole('button', { name: 'Reading Calendar' });
    const heatmap = screen.getByRole('group', { name: 'Reading activity' });
    expect(heatmap.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(calendarQuery).not.toHaveBeenCalled();

    fireEvent.click(entry);
    expect(await screen.findByRole('group', { name: 'Reading Calendar' })).toBeTruthy();
    expect(screen.queryByText('All Time')).toBeNull();
    expect(calendarQuery).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reading Statistics' }));
    expect(screen.getByText('All Time')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Reading Calendar' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reading Calendar' }));
  });
  it('goes back to statistics, not out of the dialog, when closed from the calendar', async () => {
    db.open.mockResolvedValue({
      ...emptySpeeds,
      getQuarterHourDurations: async () => [],
      getBookQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: 0, pages: 0 }),
    });
    await openDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Reading Calendar' }));
    await screen.findByRole('group', { name: 'Reading Calendar' });

    // Escape, the Android back key and the mobile header arrow all call Dialog's onClose.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByText('All Time')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Reading Calendar' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reading Calendar' }));

    // The mobile header arrow is named for what it does on each page.
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reading Calendar' }));
    await screen.findByRole('group', { name: 'Reading Calendar' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('All Time')).toBeTruthy();

    const dialog = document.getElementById('reading_stats_window')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dialog.hasAttribute('open')).toBe(false);
  });
});

describe('Reading speed by language', () => {
  const quarter = (date: Date, lang: string, unit: string, count: number, minutes: number) => ({
    quarter: date.getTime() / 900_000,
    lang,
    unit,
    count,
    durationMs: minutes * 60_000,
  });
  // English at 200 words/min in October, then 250 and 300 in November.
  const speedQuarters = [
    quarter(new Date(2026, 9, 20, 21), 'en', 'words', 2000, 10),
    quarter(new Date(2026, 10, 2, 8), 'en', 'words', 2500, 10),
    quarter(new Date(2026, 10, 4, 9), 'en', 'words', 3000, 10),
    quarter(new Date(2026, 10, 3, 9), 'zh', 'characters', 16_000, 40),
  ];
  const book = (md5: string, title: string, lang: string, unit: string, count: number) => ({
    md5,
    title,
    authors: `${title} Author`,
    lang,
    unit,
    count,
    durationMs: 600_000,
    lastRead: 0,
  });

  const openStats = async (quarters = speedQuarters) => {
    vi.useFakeTimers({ now: new Date('2026-11-07T12:00:00'), toFake: ['Date'] });
    db.open.mockResolvedValue({
      getQuarterHourDurations: async () => [],
      getBookQuarterHourDurations: async () => [],
      getReadingTotals: async () => ({ seconds: 0, books: 0, pages: 0 }),
      getReadingSpeedSamples: async () => [],
      getReadingSpeedTotals: async () => [],
      getReadingSpeedQuarters: async () => quarters,
      getBookReadingSpeeds: async () => [
        book('b1', 'Hobbit', 'en', 'words', 2800),
        book('b2', 'Hongloumeng', 'zh', 'characters', 4000),
      ],
    });
    render(<ReadingStatsDialog />);
    await act(async () => setReadingStatsDialogVisible(true));
  };

  it('lists each language with its average speed and its change this month', async () => {
    await openStats();
    const english = await screen.findByRole('button', { name: /Englisch/ });
    expect(english.textContent).toContain('250 words/min');
    // November's 275 words/min against October's 200.
    expect(english.textContent).toMatch(/\+37,5\s?% this month/);
    const chinese = screen.getByRole('button', { name: /Chinesisch/ });
    expect(chinese.textContent).toContain('400 characters/min');
    expect(chinese.textContent).not.toContain('this month');
  });

  it('keeps a trend slot for older data and marks each measured week', async () => {
    await openStats([
      ...speedQuarters.filter(({ lang }) => lang === 'en'),
      quarter(new Date(2026, 6, 3, 9), 'zh', 'characters', 16_000, 40),
      quarter(new Date(2026, 10, 3, 9), 'fr', 'words', 2_000, 10),
    ]);
    const english = await screen.findByRole('button', { name: /Englisch/ });
    const chinese = screen.getByRole('button', { name: /Chinesisch/ });
    const french = screen.getByRole('button', { name: /Franz/ });
    expect(english.querySelectorAll('span[style*="left:"]')).toHaveLength(2);
    expect(french.querySelectorAll('span[style*="left:"]')).toHaveLength(1);
    expect(chinese.querySelector('[aria-hidden="true"].w-14')).toBeTruthy();
    expect(chinese.querySelector('polyline')).toBeNull();
  });

  it('opens a language’s speed over time, its overview and its books', async () => {
    await openStats();
    fireEvent.click(await screen.findByRole('button', { name: /Englisch/ }));

    expect(await screen.findByRole('group', { name: 'Reading Speed' })).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement).value).toBe(
      'en:words',
    );
    // November so far, against October.
    expect(screen.getAllByText('275 words/min').length).toBeGreaterThan(0);
    expect(screen.getByText(/\+37,5\s?%/)).toBeTruthy();
    const overview = (label: string) =>
      screen.getByText(label).closest('[class*="min-h-14"]')!.textContent;
    expect(overview('This Week')).toContain('275 words/min');
    expect(overview('Highest Monthly Average')).toContain('275 words/min');
    expect(screen.getByText('Hobbit')).toBeTruthy();
    expect(screen.queryByText('Hongloumeng')).toBeNull();

    // The latest measured day is shown; arrow keys step to the days measured before it.
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('300 words/min');
    expect(status.textContent).toContain('10m');
    fireEvent.keyDown(screen.getByRole('group', { name: 'Reading Speed' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('status').textContent).toContain('250 words/min');

    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
      target: { value: 'zh:characters' },
    });
    expect(await screen.findByText('Hongloumeng')).toBeTruthy();
    expect(screen.queryByText('Hobbit')).toBeNull();
  });

  it('spaces the trend by week, so a gap of weeks shows as one', async () => {
    // The 12 weeks end with the one of Nov 1; read in its first, second and last.
    await openStats([
      quarter(new Date(2026, 7, 17, 21), 'en', 'words', 2000, 10),
      quarter(new Date(2026, 7, 24, 21), 'en', 'words', 2200, 10),
      quarter(new Date(2026, 10, 2, 21), 'en', 'words', 2500, 10),
    ]);
    const english = await screen.findByRole('button', { name: /Englisch/ });
    const xs = english
      .querySelector('polyline')!
      .getAttribute('points')!
      .split(' ')
      .map((point) => Number(point.split(',')[0]));
    expect(xs.map((x) => Math.round(x))).toEqual([0, 9, 100]);
  });

  it('still shows speed with no language when the library can’t be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const appService = env.appService;
    env.appService = {
      loadLibraryBooks: async () => {
        throw new Error('unreadable library');
      },
    };
    try {
      await openStats([quarter(new Date(2026, 10, 3, 9), '', 'words', 2500, 10)]);
      await vi.waitFor(() =>
        expect(screen.queryByRole('button', { name: /Unknown/ })).not.toBeNull(),
      );
    } finally {
      env.appService = appService;
      warn.mockRestore();
    }
  });

  it('shows a language that wasn’t recorded as the app’s, else as unknown by its unit', async () => {
    // books not in the library, read with the app in German
    await openStats([
      quarter(new Date(2026, 10, 2, 8), '', 'words', 2500, 10),
      quarter(new Date(2026, 10, 3, 9), '', 'characters', 16_000, 40),
    ]);
    fireEvent.click(await screen.findByRole('button', { name: /Unknown/ }));
    const options = [
      ...(screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement).options,
    ];
    expect(options.map((option) => option.textContent)).toEqual([
      'Unknown · characters/min',
      'Deutsch',
    ]);
  });
});
