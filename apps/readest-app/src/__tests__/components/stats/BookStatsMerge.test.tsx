import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DropdownProvider } from '@/context/DropdownContext';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { BookStats, StatBook } from '@/types/statistics';
import { eventDispatcher } from '@/utils/event';

// Merging two statistics entries of the same book (#7494), from Reading
// Statistics → Statistics by Book and from Book Details.

const env = vi.hoisted(() => ({ appService: {}, envConfig: {} }));
const db = vi.hoisted(() => ({ open: vi.fn() }));
const sync = vi.hoisted(() => ({
  user: null as object | null,
  pullStats: vi.fn(),
  deleteBookStats: vi.fn(),
  mergeBookStats: vi.fn(),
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

const entry = (md5: string, title: string, seconds: number, lastRead: number): BookStats => ({
  md5,
  title,
  authors: 'Author',
  seconds,
  pages: 12,
  lastRead,
});

// A fake StatisticsDb that mergeBookStats really merges.
const fakeDb = (books: BookStats[]) => {
  let left = books;
  sync.mergeBookStats.mockImplementation(
    async (_db, _client, sources: StatBook[], target: StatBook) => {
      const from = left.filter((b) => sources.some((s) => s.bookMd5 === b.md5));
      const into = left.find((b) => b.md5 === target.bookMd5);
      left = left.filter((b) => !from.includes(b) && b !== into);
      left.unshift({
        ...(into ?? entry(target.bookMd5, target.title, 0, from[0]!.lastRead)),
        seconds: from.reduce((s, b) => s + b.seconds, into?.seconds ?? 0),
      });
    },
  );
  const fake = {
    getQuarterHourDurations: async () => [],
    getBookQuarterHourDurations: async () => [],
    getReadingSpeedSamples: async () => [],
    getReadingSpeedTotals: async () => [],
    getReadingSpeedQuarters: async () => [],
    getBookReadingSpeeds: async () => [],
    getReadingTotals: async () => ({ seconds: 0, books: left.length, pages: 0 }),
    getBookStats: vi.fn(async (md5?: string) => left.filter((b) => !md5 || b.md5 === md5)),
  };
  db.open.mockResolvedValue(fake);
  return fake;
};

// "Dune" read under two files, plus a book read more recently than either.
const LIBRARY = () => [
  entry('emma', 'Emma', 60, 3000),
  entry('new', 'Dune', 12_000, 2000),
  entry('old', 'Dune', 600, 1000),
];

beforeEach(() => {
  sync.user = null;
  sync.pullStats.mockReset().mockResolvedValue(undefined);
  sync.mergeBookStats.mockReset();
  useLibraryStore.setState({ library: [], libraryLoaded: false });
});
afterEach(() => cleanup());

// The library holds the newer Dune file and Emma; the older Dune file is gone.
const setLibrary = (hashes: string[]) =>
  useLibraryStore.setState({
    library: hashes.map((hash) => ({ hash }) as Book),
    libraryLoaded: true,
  });

const mergeDialog = () => screen.getByRole('dialog', { name: 'Merge Statistics' });
const mergeButton = () =>
  within(mergeDialog()).getByRole('button', { name: 'Merge' }) as HTMLButtonElement;

describe('Statistics by Book: Merge', () => {
  const openBooksPage = async () => {
    const { default: ReadingStatsDialog, setReadingStatsDialogVisible } = await import(
      '@/components/stats/ReadingStatsDialog'
    );
    render(
      <DropdownProvider>
        <ReadingStatsDialog />
      </DropdownProvider>,
    );
    await act(async () => setReadingStatsDialogVisible(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Statistics by Book' }));
    await screen.findAllByText('Dune');
  };
  // Each entry's actions are in its own menu, not icons on every row.
  const openMenu = (row: number, item: string) => {
    fireEvent.click(screen.getAllByRole('button', { name: 'More actions' })[row]!);
    fireEvent.click(screen.getByRole('menuitem', { name: item }));
  };

  it('merges entries into the one whose menu it is opened from, same title first', async () => {
    const fake = fakeDb(LIBRARY());
    setLibrary(['emma', 'new']);
    await openBooksPage();
    // the duplicate whose file is no longer in the library says so
    expect(screen.getByText(/^10m · .+ · Not in Library$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Merge statistics of Dune' })).toBeNull();
    openMenu(1, 'Merge Statistics');
    // the row's menu closed behind the dialog
    expect(screen.queryByRole('menuitem')).toBeNull();

    const dialog = mergeDialog();
    // the entry kept, then the ones that can merge into it
    expect(within(dialog).getByText(/^3h 20m · /)).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')!.textContent),
    ).toEqual([expect.stringMatching(/^Dune10m · /), expect.stringMatching(/^Emma1m · /)]);
    expect(within(dialog).getByText('Same Title')).toBeTruthy();
    expect(within(dialog).getByText('Other Books')).toBeTruthy();
    expect(mergeButton().disabled).toBe(true);
    // named by the whole row, so copies of one title can be told apart
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Dune.+Not in Library$/ }));
    expect(within(dialog).getByText(/^Its reading time moves .+ on this device\./)).toBeTruthy();
    fireEvent.click(mergeButton());

    // no second confirmation: the dialog was it
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(screen.getAllByText('Dune')).toHaveLength(1));
    expect(sync.mergeBookStats).toHaveBeenCalledWith(
      fake,
      null,
      [{ bookMd5: 'old', title: 'Dune', authors: 'Author' }],
      { bookMd5: 'new', title: 'Dune', authors: 'Author' },
    );
    expect(screen.getByText(/^3h 30m · /)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Merge Statistics' })).toBeNull();
  });

  it('merges several selected entries into the one picked to keep (#7812)', async () => {
    const fake = fakeDb([...LIBRARY(), entry('oldest', 'Dune', 300, 500)]);
    setLibrary(['emma', 'old']);
    await openBooksPage();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    const merge = screen.getByRole('button', { name: 'Merge' });
    const [, , dune2, dune3] = screen.getAllByRole('checkbox');
    fireEvent.click(dune2!);
    // merging needs two entries
    expect((merge as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dune3!);
    fireEvent.click(screen.getAllByRole('checkbox', { name: /^Dune/ })[0]!);
    fireEvent.click(merge);

    // only the selected entries are offered, Emma is not; the one still in
    // the library is kept unless another is picked
    const radios = within(mergeDialog()).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([false, true, false]);
    expect(within(mergeDialog()).queryByText('Emma')).toBeNull();
    expect(within(mergeDialog()).getByText(/^Their reading time moves/)).toBeTruthy();
    fireEvent.click(radios[0]!);
    fireEvent.click(mergeButton());

    await waitFor(() => expect(screen.getAllByText('Dune')).toHaveLength(1));
    expect(sync.mergeBookStats).toHaveBeenCalledTimes(1);
    expect(sync.mergeBookStats).toHaveBeenCalledWith(
      fake,
      null,
      [
        { bookMd5: 'old', title: 'Dune', authors: 'Author' },
        { bookMd5: 'oldest', title: 'Dune', authors: 'Author' },
      ],
      { bookMd5: 'new', title: 'Dune', authors: 'Author' },
    );
    expect(screen.getByText(/^3h 35m · /)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('keeps the entry in the library once the library has loaded, unless one was picked', async () => {
    fakeDb(LIBRARY());
    await openBooksPage();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    for (const box of screen.getAllByRole('checkbox', { name: /^Dune/ })) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    const checked = () =>
      (within(mergeDialog()).getAllByRole('radio') as HTMLInputElement[]).map((r) => r.checked);
    // the library hasn't loaded: the entry read last
    expect(checked()).toEqual([true, false]);
    act(() => setLibrary(['emma', 'old']));
    expect(checked()).toEqual([false, true]);
    fireEvent.click(within(mergeDialog()).getAllByRole('radio')[0]!);
    act(() => setLibrary(['emma', 'old', 'other']));
    expect(checked()).toEqual([true, false]);
  });

  it('cancels back to the list without merging', async () => {
    fakeDb(LIBRARY());
    await openBooksPage();
    openMenu(1, 'Merge Statistics');
    fireEvent.click(within(mergeDialog()).getByRole('checkbox', { name: /^Dune/ }));
    fireEvent.click(within(mergeDialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Merge Statistics' })).toBeNull();
    expect(sync.mergeBookStats).not.toHaveBeenCalled();
    expect(screen.getAllByText('Dune')).toHaveLength(2);
  });

  it('keeps both entries and the dialog open when the merge fails', async () => {
    fakeDb(LIBRARY());
    sync.mergeBookStats.mockRejectedValue(new Error('offline'));
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await openBooksPage();
    openMenu(2, 'Merge Statistics');
    fireEvent.click(within(mergeDialog()).getByRole('checkbox', { name: /^Dune/ }));
    fireEvent.click(mergeButton());
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('toast', {
        type: 'error',
        message: 'Failed to merge reading statistics',
      }),
    );
    // still open, to retry or cancel; both entries are as they were
    await waitFor(() => expect(mergeButton().disabled).toBe(false));
    fireEvent.click(within(mergeDialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.getAllByText('Dune')).toHaveLength(2);
  });
});

describe('Book Details: Merge', () => {
  const renderSection = async (books: BookStats[], hash = 'new') => {
    fakeDb(books);
    const { default: BookStatsSection } = await import('@/components/stats/BookStatsSection');
    render(<BookStatsSection book={{ hash, title: 'Dune', author: 'Frank Herbert' }} />);
  };

  it('merges other entries into this book', async () => {
    sync.user = { id: 'u' };
    await renderSection(LIBRARY());
    fireEvent.click(await screen.findByRole('button', { name: 'Merge Statistics' }));

    const dialog = await screen.findByRole('dialog', { name: 'Merge Statistics' });
    expect(within(dialog).getByText(/^3h 20m · /)).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')!.textContent),
    ).toEqual([expect.stringMatching(/^Dune10m · /), expect.stringMatching(/^Emma1m · /)]);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Dune/ }));
    expect(within(dialog).getByText(/on all your devices/)).toBeTruthy();
    fireEvent.click(mergeButton());

    expect(await screen.findByText('3h 30m')).toBeTruthy();
    const [, client, sources, target] = sync.mergeBookStats.mock.calls[0]!;
    expect(client.constructor.name).toBe('SyncClient');
    expect(sources).toEqual([{ bookMd5: 'old', title: 'Dune', authors: 'Author' }]);
    // the target keeps its statistics' title and authors
    expect(target).toEqual({ bookMd5: 'new', title: 'Dune', authors: 'Author' });
  });

  it('merges into a book that has no statistics yet, under its library title', async () => {
    await renderSection([entry('old', 'Dune', 600, 1000)], 'reimported');
    expect(await screen.findByText('No reading statistics yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Merge Statistics' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge Statistics' });
    // the book kept has nothing of its own yet
    expect(within(dialog).getByText('No reading statistics yet')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Dune/ }));
    fireEvent.click(mergeButton());

    expect(await screen.findByText('10m')).toBeTruthy();
    expect(sync.mergeBookStats.mock.calls[0]![3]).toEqual({
      bookMd5: 'reimported',
      title: 'Dune',
      authors: 'Frank Herbert',
    });
  });

  it('says when there is nothing to merge', async () => {
    await renderSection([entry('new', 'Dune', 600, 1000)]);
    fireEvent.click(await screen.findByRole('button', { name: 'Merge Statistics' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge Statistics' });
    expect(within(dialog).getByText('No other books have reading statistics')).toBeTruthy();
    expect(mergeButton().disabled).toBe(true);
  });
});
