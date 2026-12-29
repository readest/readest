import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { BookStats, PageStatEvent } from '@/types/statistics';
import { eventDispatcher } from '@/utils/event';
import ReadingStatsDialog, {
  setReadingStatsDialogVisible,
} from '@/components/stats/ReadingStatsDialog';
import BookStatsSection from '@/components/stats/BookStatsSection';

// A book's own page in Reading Statistics (#7908): its figures, the days it
// was read, and merging or deleting its statistics. Statistics by Book and
// Book Details both open it.

const env = vi.hoisted(() => ({ appService: {}, envConfig: {} }));
const db = vi.hoisted(() => ({ open: vi.fn() }));
const sync = vi.hoisted(() => ({
  user: null as object | null,
  pullStats: vi.fn(),
  deleteBookStats: vi.fn(),
  mergeBookStats: vi.fn(),
}));
// The books with statistics on this device, and a read that fails.
const store = vi.hoisted(() => ({
  left: [] as unknown[],
  failEvents: false,
  failTotals: false,
  failList: false,
  quarters: [] as { quarter: number; seconds: number }[],
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, p?: Record<string, unknown>) =>
    p ? s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(p[k] ?? '')) : s,
}));
vi.mock('@/services/statistics/statisticsDb', () => ({ StatisticsDb: db }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: sync.user }) }));
vi.mock('@/services/sync/syncCategories', () => ({ isSyncCategoryEnabled: () => true }));
vi.mock('@/services/statistics/statsSync', () => ({
  pullStats: sync.pullStats,
  deleteBookStats: sync.deleteBookStats,
  mergeBookStats: sync.mergeBookStats,
}));
vi.mock('@/libs/sync', () => ({ SyncClient: class SyncClient {} }));
vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn() }));
const drawReadingCard = vi.hoisted(() => vi.fn(() => 'card'));
vi.mock('@/components/stats/readingCardRenderer', () => ({ drawReadingCard }));

// Each test drives the whole Reading Statistics dialog: its charts, the list
// and a book's page. That takes about a second alone and several times that
// on a busy machine, so give the tests and their waits room.
vi.setConfig({ testTimeout: 15_000 });
configure({ asyncUtilTimeout: 5_000 });

const year = 2024;
const at = (day: number, hour: number) => Math.floor(new Date(year, 0, day, hour).getTime() / 1000);
// Dune: three pages on 2 January (page 2 read twice, once on 3 January).
const DUNE_EVENTS: PageStatEvent[] = [
  { bookMd5: 'dune', page: 1, startTime: at(2, 10), duration: 60, totalPages: 300 },
  { bookMd5: 'dune', page: 2, startTime: at(2, 11), duration: 90, totalPages: 300 },
  { bookMd5: 'dune', page: 3, startTime: at(2, 12), duration: 120, totalPages: 300 },
  { bookMd5: 'dune', page: 2, startTime: at(3, 10), duration: 90, totalPages: 300 },
];
const DUNE: BookStats = {
  md5: 'dune',
  title: 'Dune',
  authors: 'Frank Herbert',
  seconds: 360,
  pages: 3,
  lastRead: at(3, 10) + 90,
};
const EMMA: BookStats = {
  md5: 'emma',
  title: 'Emma',
  authors: 'Jane Austen',
  seconds: 60,
  pages: 1,
  lastRead: at(1, 10),
};

const fakeDb = () => {
  store.left = [DUNE, EMMA];
  store.failEvents = false;
  store.failTotals = false;
  store.failList = false;
  store.quarters = [];
  const books = () => store.left as BookStats[];
  sync.deleteBookStats.mockImplementation(async (_db, _client, gone: { bookMd5: string }[]) => {
    store.left = books().filter((b) => !gone.some((d) => d.bookMd5 === b.md5));
  });
  db.open.mockResolvedValue({
    getQuarterHourDurations: async () => store.quarters,
    getBookQuarterHourDurations: async () => [],
    getReadingSpeedSamples: async () => [],
    getReadingSpeedTotals: async () => [],
    getReadingSpeedQuarters: async () => [],
    getBookReadingSpeeds: async () => [],
    getReadingTotals: async () => {
      if (store.failTotals) throw new Error('disk I/O error');
      return { seconds: 0, books: books().length, pages: 0 };
    },
    getBookStats: async (md5?: string) => {
      if (!md5 && store.failList) throw new Error('disk I/O error');
      return books().filter((b) => !md5 || b.md5 === md5);
    },
    getBookEvents: async (md5: string) => {
      if (store.failEvents) throw new Error('disk I/O error');
      return books().some((b) => b.md5 === md5) && md5 === 'dune' ? DUNE_EVENTS : [];
    },
  });
};

beforeEach(() => {
  sync.user = null;
  sync.pullStats.mockReset().mockResolvedValue(undefined);
  sync.deleteBookStats.mockReset();
  sync.mergeBookStats.mockReset();
  fakeDb();
});
afterEach(() => cleanup());

const renderDialog = async () => {
  render(<ReadingStatsDialog />);
  return setReadingStatsDialogVisible;
};

const openDunePage = async () => {
  const show = await renderDialog();
  await act(async () => show(true));
  fireEvent.click(await screen.findByRole('button', { name: 'Statistics by Book' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Dune/ }));
  await screen.findByText('Average Pace');
};

describe('A book’s statistics page', () => {
  it('opens from Statistics by Book with the book’s pace and reading days', async () => {
    await openDunePage();

    expect(screen.getByText('6m')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    // 360 seconds over four page reads
    expect(screen.getByText('1.5 min/page')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('Days Read')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share Reading Card' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(`6m in ${year}`);

    // back to the list, onto the row the page was opened from
    fireEvent.click(screen.getByRole('button', { name: 'Statistics by Book' }));
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Dune/));
  });

  it('shares a card over the statistics, with the streak they show', async () => {
    // Emma on the 1st, Dune on the 2nd and 3rd: three days in a row
    store.quarters = [at(1, 10), at(2, 10), at(3, 10)].map((time) => ({
      quarter: time / 900,
      seconds: 90,
    }));
    await openDunePage();
    fireEvent.click(screen.getByRole('button', { name: 'Share Reading Card' }));

    const card = await screen.findByRole('dialog', { name: 'Share Reading Card' });
    const statistics = screen.getByRole('dialog', { name: 'Reading Statistics' });
    // inside, the statistics' box would hold the card's to its own width
    expect(statistics.contains(card)).toBe(false);
    expect(drawReadingCard).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ streak: 3 }),
      expect.anything(),
    );
  });

  it('moves focus to the book’s heading as the page opens', async () => {
    const show = await renderDialog();
    await act(async () => show(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Statistics by Book' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Dune/ }));

    // at once, while the figures are still read
    const heading = document.activeElement as HTMLElement;
    expect(heading.hasAttribute('data-subpage-heading')).toBe(true);
    expect(heading.textContent).toContain('Dune');
  });

  it('says so when the book’s statistics can’t be read', async () => {
    store.failEvents = true;
    const show = await renderDialog();
    await act(async () => show(true, { bookMd5: 'dune', title: 'Dune', authors: 'Frank Herbert' }));

    expect(await screen.findByText('Failed to load reading statistics')).toBeTruthy();
    expect(screen.queryByText('No reading statistics yet')).toBeNull();
    // and goes back from there
    fireEvent.click(screen.getByRole('button', { name: 'Statistics by Book' }));
    expect(await screen.findByRole('button', { name: /^Dune/ })).toBeTruthy();
  });

  it('shows a merge on the page even when the dialog’s totals can’t be read again', async () => {
    await openDunePage();
    sync.mergeBookStats.mockImplementation(async () => {
      store.left = [{ ...DUNE, seconds: 420 }];
      store.failTotals = true;
    });

    fireEvent.click(screen.getByRole('button', { name: 'Merge Statistics' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge Statistics' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Emma/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));

    expect(await screen.findByText('7m')).toBeTruthy();
  });

  it('says so when nothing can be read after a merge', async () => {
    await openDunePage();
    sync.mergeBookStats.mockImplementation(async () => {
      store.left = [{ ...DUNE, seconds: 420 }];
      store.failEvents = true;
      store.failTotals = true;
    });

    fireEvent.click(screen.getByRole('button', { name: 'Merge Statistics' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge Statistics' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Emma/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));

    // not the figures from before the merge
    expect(await screen.findByText('Failed to load reading statistics')).toBeTruthy();
    expect(screen.queryByText('Average Pace')).toBeNull();
  });

  it('says so when the books to merge can’t be read, and stays to try again', async () => {
    const toasts: unknown[] = [];
    const onToast = (e: CustomEvent) => void toasts.push(e.detail);
    eventDispatcher.on('toast', onToast);
    await openDunePage();
    store.failList = true;

    fireEvent.click(screen.getByRole('button', { name: 'Merge Statistics' }));
    await waitFor(() =>
      expect(toasts).toEqual([
        expect.objectContaining({ type: 'error', message: 'Failed to load reading statistics' }),
      ]),
    );
    eventDispatcher.off('toast', onToast);
    expect(screen.queryByRole('dialog', { name: 'Merge Statistics' })).toBeNull();

    store.failList = false;
    fireEvent.click(screen.getByRole('button', { name: 'Merge Statistics' }));
    expect(await screen.findByRole('dialog', { name: 'Merge Statistics' })).toBeTruthy();
  });

  it('shows statistics the first pull brings from other devices', async () => {
    sync.user = { id: 'reader' };
    store.left = [EMMA];
    let pulled = () => {};
    sync.pullStats.mockImplementation(
      () =>
        new Promise<void>((resolve) => (pulled = () => ((store.left = [DUNE, EMMA]), resolve()))),
    );
    const show = await renderDialog();
    await act(async () => show(true, { bookMd5: 'dune', title: 'Dune', authors: 'Frank Herbert' }));
    expect(await screen.findByText('No reading statistics yet')).toBeTruthy();

    await act(async () => pulled());

    expect(await screen.findByText('1.5 min/page')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete Statistics' })).toBeTruthy();
  });

  it('deletes the book’s statistics and goes back to the list', async () => {
    await openDunePage();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Statistics' }));
    fireEvent.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Delete' }),
    );

    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Dune/ })).toBeNull();
    // with no row to return to, focus is on the list's heading
    const heading = document.activeElement as HTMLElement;
    expect(heading.hasAttribute('data-subpage-heading')).toBe(true);
    expect(heading.textContent).toContain('Statistics by Book');
    expect(sync.deleteBookStats.mock.calls[0]![2]).toEqual([
      { bookMd5: 'dune', title: 'Dune', authors: 'Frank Herbert' },
    ]);
  });

  it('lists each book as a row that opens its page, with no menu of its own', async () => {
    const show = await renderDialog();
    await act(async () => show(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Statistics by Book' }));
    await screen.findByRole('button', { name: /^Dune/ });
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });
});

describe('Book Details: Reading Statistics', () => {
  const renderSection = async (hash: string) => {
    const show = await renderDialog();
    render(
      <BookStatsSection
        book={{ hash, title: 'Dune', author: 'Frank Herbert' }}
        gridColumns='grid-cols-2'
      />,
    );
    return show;
  };

  it('shows the figures and opens the book’s page for the rest', async () => {
    await renderSection('dune');
    expect(await screen.findByText('6m')).toBeTruthy();
    // merging and deleting are on the book's page, not here
    expect(screen.queryByRole('button', { name: 'Merge Statistics' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Statistics' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'More Statistics' }));

    const dialog = await screen.findByRole('dialog', { name: 'Reading Statistics' });
    expect(await within(dialog).findByText('1.5 min/page')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Statistics by Book' })).toBeTruthy();
  });

  it('shows a deletion made on the book’s page', async () => {
    await renderSection('dune');
    fireEvent.click(await screen.findByRole('button', { name: 'More Statistics' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reading Statistics' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Delete Statistics' }));
    fireEvent.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Delete' }),
    );

    // Book Details, under the dialog, reads its figures again
    await waitFor(() => expect(screen.getAllByText('No reading statistics yet')).toHaveLength(1));
    expect(screen.queryByText('6m')).toBeNull();
  });

  it('opens the page of a book with no statistics, to merge others into it', async () => {
    await renderSection('reimported');
    expect(await screen.findByText('No reading statistics yet')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'More Statistics' }));

    const dialog = await screen.findByRole('dialog', { name: 'Reading Statistics' });
    expect(await within(dialog).findByRole('button', { name: 'Merge Statistics' })).toBeTruthy();
    expect(within(dialog).getByText('No reading statistics yet')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Delete Statistics' })).toBeNull();
  });
});
