// @vitest-environment happy-dom
import { createRef } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BookshelvesDialog, {
  BookshelvesEditor,
  type BookshelvesEditorHandle,
} from '@/app/library/components/BookshelvesDialog';
import { DropdownProvider } from '@/context/DropdownContext';
import { eventDispatcher } from '@/utils/event';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useOPDSShelfStore } from '@/store/opdsShelfStore';
import { DEFAULT_SYSTEM_SETTINGS as partialSettings } from '@/services/constants';
import type { SystemSettings } from '@/types/settings';
const DEFAULT_SYSTEM_SETTINGS = partialSettings as SystemSettings;
import type { Book } from '@/types/book';
import type { BookshelfDefinition } from '@/types/bookshelf';
import {
  createBookshelf,
  createOPDSBookshelf,
  defaultBookshelves,
} from '@/services/bookshelves/definitions';
import { applyBookshelfDraft } from '@/services/bookshelves/state';
import {
  createBookshelfOrderModeRow,
  createBookshelfOrderRows,
} from '@/services/bookshelves/orderRecords';
import { HlcGenerator } from '@/libs/crdt';

const save = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const pace = vi.hoisted(() => ({
  appService: null as object | null,
  load: vi.fn<() => Promise<Record<string, number>>>().mockResolvedValue({}),
}));
const searchParamsRef = vi.hoisted(() => ({ current: new URLSearchParams() }));
// Mirrors the real router.replace: updates the same searchParamsRef the app
// reads, so a test can verify a "later reopen" doesn't see cleared params.
const routerReplaceMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    searchParamsRef.current = new URLSearchParams(url.split('?')[1] ?? '');
  }),
);
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: routerReplaceMock }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock('@/utils/nav', () => ({ navigateToLibrary: vi.fn() }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: pace.appService }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/services/bookshelves/persistence', () => ({ saveBookshelfDraft: save }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, values?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key] ?? '')),
}));
vi.mock('@/services/statistics/statisticsDb', () => ({
  StatisticsDb: { open: async () => ({ getMedianPageDurationsSecs: pace.load }) },
}));
vi.mock('@/app/library/components/BookshelfItem', () => ({
  default: ({ item, showTimeRemaining }: { item: Book; showTimeRemaining: boolean }) => (
    <span data-show-time-remaining={showTimeRemaining}>{item.title}</span>
  ),
}));
vi.mock('@/app/library/components/GroupItem', () => ({ default: () => null }));
vi.mock('@/app/library/components/BookshelfStream', () => ({
  default: ({
    sections,
    renderItem,
  }: React.ComponentProps<typeof import('@/app/library/components/BookshelfStream').default>) => (
    <div data-testid='preview'>
      {sections.map((s) => (
        <div key={s.definition.id} data-layout={s.definition.layout}>
          {s.items.map((b) =>
            'hash' in b ? <div key={b.hash}>{renderItem(b, 'grid', s.definition)}</div> : null,
          )}
        </div>
      ))}
    </div>
  ),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({
    isOpen,
    title,
    header,
    children,
    onClose,
  }: {
    isOpen: boolean;
    title: string;
    header?: React.ReactNode;
    children: React.ReactNode;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div role='dialog' aria-label={title}>
        {header && <div data-testid='dialog-header'>{header}</div>}
        <button type='button' aria-label={`Close ${title}`} onClick={onClose}>
          Close
        </button>
        {children}
      </div>
    ) : null,
}));
vi.mock('@/store/absServerStore', () => ({
  useABSServerStore: () => [],
  isAbsBookOrphaned: () => false,
}));

const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: DropdownProvider });
const addBookshelf = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Add bookshelf' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /^New bookshelf/ }));
};

beforeEach(() => {
  localStorage.removeItem('lastBookshelfTab');
  searchParamsRef.current = new URLSearchParams();
  routerReplaceMock.mockClear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  save.mockReset().mockResolvedValue(undefined);
  pace.appService = null;
  pace.load.mockReset().mockResolvedValue({});
  // version: real settings always have one; its absence is what
  // useEnsureSettingsLoaded (BookshelvesDialog) treats as "not hydrated yet".
  useSettingsStore.setState({
    settings: { ...DEFAULT_SYSTEM_SETTINGS, version: 1, libraryGroupBy: 'none' },
  });
  useLibraryStore.setState({
    library: Array.from({ length: 20 }, (_, i) => ({
      hash: `${i}`,
      title: `Book ${i}`,
      author: 'Writer',
      format: 'EPUB',
      createdAt: i,
      updatedAt: i,
    })),
  });
});
afterEach(async () => {
  cleanup();
  await act(async () => {});
  localStorage.removeItem('i18nextLng');
  localStorage.removeItem('lastBookshelfTab');
  vi.unstubAllGlobals();
});
describe('bookshelf editor', () => {
  it.each([
    'primary',
    'secondary',
  ] as const)('loads reading pace for custom order with a time-remaining %s fallback', async (key) => {
    pace.appService = {};
    pace.load.mockResolvedValue({ slow: 60, fast: 1, pinned: 30 });
    useLibraryStore.setState({
      library: [
        { hash: 'slow', title: 'Slow', progress: [1, 51] as [number, number] },
        { hash: 'fast', title: 'Fast', progress: [1, 101] as [number, number] },
        { hash: 'pinned', title: 'Pinned', progress: [1, 11] as [number, number] },
      ].map((book) => ({
        ...book,
        author: 'Writer',
        format: 'EPUB' as const,
        createdAt: 0,
        updatedAt: 0,
      })),
    });
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('pace');
    const draft = base.map((shelf) =>
      shelf.id === 'default'
        ? {
            ...shelf,
            useGlobalSort: false,
            sort: {
              by: 'custom' as const,
              ascending: true,
              thenBy: 'none' as const,
              thenAscending: true,
            },
            customSortFallback: {
              by: key === 'primary' ? ('timeRemaining' as const) : ('author' as const),
              ascending: true,
              thenBy: key === 'primary' ? ('none' as const) : ('timeRemaining' as const),
              thenAscending: true,
            },
            manualOrder: { 'none:': ['b:pinned'] },
          }
        : { ...shelf, enabled: false },
    );
    const state = applyBookshelfDraft({ rows: {} }, base, draft, {
      userId: '',
      deviceId: 'pace',
      next: () => clock.next(),
    }).state;
    const orderClock = { userId: '', deviceId: 'pace', next: () => clock.next() };
    const records = [
      ...createBookshelfOrderRows('default', 'none:', ['b:pinned'], orderClock),
      createBookshelfOrderModeRow(
        'default',
        true,
        state.rows['default']!.fields_jsonb['definition']!.t,
        orderClock,
      ),
    ];
    for (const row of records) state.rows[row.replica_id] = row;
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SYSTEM_SETTINGS,
        version: 1,
        libraryGroupBy: 'none',
        bookshelves: state,
      },
    });
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    await waitFor(() => expect(pace.load).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        Array.from(screen.getByTestId('preview').querySelectorAll('span')).map(
          (node) => node.textContent,
        ),
      ).toEqual(['Pinned', 'Fast', 'Slow']),
    );
    expect(
      Array.from(
        screen.getByTestId('preview').querySelectorAll('[data-show-time-remaining]'),
      ).every((card) => card.getAttribute('data-show-time-remaining') === 'true'),
    ).toBe(true);
  });

  it('shows the shelf tabs in the dialog header in place of a title', async () => {
    render(<BookshelvesDialog />);
    await act(async () => {
      await eventDispatcher.dispatch('show-bookshelves');
    });

    const header = screen.getByTestId('dialog-header');
    expect(within(header).getByRole('group', { name: 'Bookshelves' })).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Default' })).toBeTruthy();
    expect(within(header).queryByText('Manage Bookshelves')).toBeNull();
    // The title still names the dialog for assistive technology.
    expect(screen.getByRole('dialog', { name: 'Manage Bookshelves' })).toBeTruthy();
  });

  it('remembers the selected shelf when the dialog is reopened after a remount', async () => {
    const { unmount } = render(<BookshelvesDialog />);
    await act(async () => {
      await eventDispatcher.dispatch('show-bookshelves');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Close Manage Bookshelves'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    unmount();

    render(<BookshelvesDialog />);
    await act(async () => {
      await eventDispatcher.dispatch('show-bookshelves');
    });
    expect(screen.getByRole('button', { name: 'Default' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(save).not.toHaveBeenCalled();
  });
  it('waits for settings to hydrate before mounting the editor, so a cold widget deep link still sees custom shelves', async () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('test');
    const custom = createBookshelf('My custom shelf');
    const state = applyBookshelfDraft({ rows: {} }, base, [...base, custom], {
      userId: '',
      deviceId: 'test',
      next: () => clock.next(),
    }).state;

    // A cold navigation: settings haven't hydrated yet (no `version`), unlike
    // the normal in-app trigger, which can't fire before the Library page -
    // and its settings load - already has.
    useSettingsStore.setState({ settings: {} as SystemSettings });
    searchParamsRef.current = new URLSearchParams(`editBookshelf=${custom.id}&t=1`);
    render(<BookshelvesDialog />);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'My custom shelf' })).toBeNull();

    // Settings finish hydrating, now including the custom shelf.
    await act(async () => {
      useSettingsStore.setState({
        settings: { ...DEFAULT_SYSTEM_SETTINGS, version: 1, bookshelves: state },
      });
    });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'My custom shelf' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    );
  });
  it('closes immediately when clicked before the editor has mounted (still waiting on settings to hydrate)', async () => {
    useSettingsStore.setState({ settings: {} as SystemSettings });
    render(<BookshelvesDialog />);
    await act(async () => {
      await eventDispatcher.dispatch('show-bookshelves');
    });
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Default' })).toBeNull();

    fireEvent.click(screen.getByLabelText('Close Manage Bookshelves'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('clears editBookshelf/t on close when the editor never mounted, so a later normal open does not replay it', async () => {
    useSettingsStore.setState({ settings: {} as SystemSettings }); // not hydrated
    searchParamsRef.current = new URLSearchParams('editBookshelf=default&t=1');
    render(<BookshelvesDialog />);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Close Manage Bookshelves'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(searchParamsRef.current.get('editBookshelf')).toBeNull();
    expect(searchParamsRef.current.get('t')).toBeNull();
  });
  it('opens directly to the shelf named by an editBookshelf query param (widget Edit button)', async () => {
    searchParamsRef.current = new URLSearchParams('editBookshelf=default');
    render(<BookshelvesDialog />);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Default' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });
  it('reselects the requested shelf on a second Edit tap for a different shelf, even while already open', async () => {
    searchParamsRef.current = new URLSearchParams('editBookshelf=default&t=1');
    const { rerender } = render(<BookshelvesDialog />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Default' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );

    searchParamsRef.current = new URLSearchParams('editBookshelf=recent&t=2');
    rerender(<BookshelvesDialog />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^Recently read/ }).getAttribute('aria-pressed'),
      ).toBe('true'),
    );
  });
  it('keeps the current tab when an Edit tap names a shelf deleted in the open editor', async () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('test');
    const custom = createBookshelf('My custom shelf');
    const state = applyBookshelfDraft({ rows: {} }, base, [...base, custom], {
      userId: '',
      deviceId: 'test',
      next: () => clock.next(),
    }).state;
    useSettingsStore.setState({
      settings: { ...DEFAULT_SYSTEM_SETTINGS, version: 1, bookshelves: state },
    });
    searchParamsRef.current = new URLSearchParams(`editBookshelf=${custom.id}&t=1`);
    const { rerender } = render(<BookshelvesEditor />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'My custom shelf' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    // Deleted from the draft; the saved settings (base) still have it until the save lands.
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete bookshelf?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    expect(screen.queryByRole('button', { name: 'My custom shelf' })).toBeNull();

    searchParamsRef.current = new URLSearchParams(`editBookshelf=${custom.id}&t=2`);
    rerender(<BookshelvesEditor />);
    await waitFor(() => expect(searchParamsRef.current.get('editBookshelf')).toBeNull());
    expect(document.querySelector('[aria-pressed="true"]')).toBeTruthy();
  });
  it('reopens for a repeated Edit tap on the same shelf after being closed', async () => {
    searchParamsRef.current = new URLSearchParams('editBookshelf=default&t=1');
    const { rerender } = render(<BookshelvesDialog />);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Close Manage Bookshelves'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Same shelf id as before, but a fresh tap (a new nonce).
    searchParamsRef.current = new URLSearchParams('editBookshelf=default&t=2');
    rerender(<BookshelvesDialog />);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  });
  it('falls back to the first shelf when the remembered shelf no longer exists', () => {
    localStorage.setItem('lastBookshelfTab', 'deleted-shelf');
    render(<BookshelvesEditor />);
    expect(
      screen.getByRole('button', { name: /^Recently read/ }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(localStorage.getItem('lastBookshelfTab')).toBe('recent');
  });
  it('previews Finished books ahead of an earlier exclusive shelf', () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('test');
    const audio: BookshelfDefinition = {
      ...createBookshelf('Audio shelf'),
      exclusive: true,
      filters: {
        type: 'group',
        match: 'all',
        children: [
          { type: 'rule', field: 'audio', kind: 'boolean', operator: 'equals', value: true },
        ],
      },
    };
    const state = applyBookshelfDraft(
      { rows: {} },
      base,
      [
        audio,
        ...base.map((s) => (s.id === 'finished' ? { ...s, enabled: true, exclusive: true } : s)),
      ],
      { userId: '', deviceId: 'test', next: () => clock.next() },
    ).state;
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, bookshelves: state },
    });
    useLibraryStore.setState({
      library: [
        {
          ...useLibraryStore.getState().library[0]!,
          format: 'ABS',
          readingStatus: 'finished',
        },
      ],
    });
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Audio shelf' }));
    expect(screen.getByTestId('preview').textContent).toBe('');
    expect(screen.getByText('0 displayed · 1 matching · 1 excluded')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Finished books' }));
    expect(screen.getByTestId('preview').textContent).toBe('Book 0');
    expect(screen.getByText('1 displayed · 1 matching · 0 excluded')).toBeTruthy();
  });
  it('saves a relative date range and clears incompatible values when switching back to an exact date', async () => {
    const ref = createRef<BookshelvesEditorHandle>();
    render(<BookshelvesEditor ref={ref} />);
    addBookshelf();
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.change(screen.getByLabelText('Filter field'), { target: { value: 'published' } });
    expect(screen.getByRole('option', { name: 'Within the last' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter comparison'), {
      target: { value: 'withinLast' },
    });
    fireEvent.change(screen.getByLabelText('Time period'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Time unit'), { target: { value: 'months' } });
    await act(async () => {
      await ref.current!.flush();
    });
    expect(save.mock.calls.at(-1)?.[2][1].filters.children[0]).toMatchObject({
      field: 'published',
      operator: 'withinLast',
      value: 6,
      unit: 'months',
    });
    fireEvent.change(screen.getByLabelText('Time period'), { target: { value: '' } });
    await act(async () => {
      await ref.current!.flush();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toContain('Complete every filter condition.');
    fireEvent.change(screen.getByLabelText('Filter comparison'), { target: { value: 'gte' } });
    expect(screen.queryByLabelText('Time unit')).toBeNull();
    const date = screen.getByLabelText('Filter value') as HTMLInputElement;
    expect(date.type).toBe('date');
    expect(date.value).toBe('');
    fireEvent.change(date, { target: { value: '2025-01-01' } });
    await act(async () => {
      await ref.current!.flush();
    });
    expect(save.mock.calls.at(-1)?.[2][1].filters.children[0]).toMatchObject({
      operator: 'gte',
      value: '2025-01-01',
      unit: undefined,
    });
  });
  it('suggests filter values only from books still in the library', () => {
    const [first] = useLibraryStore.getState().library;
    act(() =>
      useLibraryStore.setState({
        library: [
          { ...first!, hash: 'live', author: 'Live Author' },
          { ...first!, hash: 'gone', author: 'Removed Author', deletedAt: 1 },
        ],
      }),
    );
    render(<BookshelvesEditor />);
    addBookshelf();
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.change(screen.getByLabelText('Filter field'), { target: { value: 'author' } });
    const suggested = Array.from(document.querySelectorAll('datalist option'), (o) =>
      o.getAttribute('value'),
    );
    expect(suggested).toEqual(['Live Author']);
  });
  it('inherits grouping and retains each shelf’s independent choice', async () => {
    render(<BookshelvesEditor />);
    const grouping = screen.getByRole('group', { name: 'Grouping' });
    const inherit = within(grouping).getByLabelText('Use global grouping') as HTMLInputElement;
    const groupBy = within(grouping).getByLabelText('Group by') as HTMLSelectElement;
    // The first shelf, Recently read, lists books on its own by default.
    expect(inherit.checked).toBe(false);
    expect(groupBy.disabled).toBe(false);
    expect(groupBy.value).toBe('none');
    expect(Array.from(groupBy.options, (option) => option.text)).toEqual([
      'Authors',
      'Books',
      'Groups',
      'Series',
      'Tags',
      'Subjects',
      'Status',
    ]);
    fireEvent.change(groupBy, { target: { value: 'author' } });
    fireEvent.click(inherit);
    act(() =>
      useSettingsStore.setState({
        settings: { ...useSettingsStore.getState().settings, libraryGroupBy: 'status' },
      }),
    );
    expect(groupBy.value).toBe('status');
    expect(groupBy.disabled).toBe(true);
    fireEvent.click(inherit);
    expect(groupBy.value).toBe('author');
    expect(groupBy.disabled).toBe(false);
    await waitFor(() =>
      expect(save.mock.calls.at(-1)?.[2][0]).toMatchObject({
        useGlobalGrouping: false,
        groupBy: 'author',
      }),
    );
  });
  it('shows an inherited Calibre column grouping by name, but offers only built-ins to save (#8706)', () => {
    // Older versions reject a shelf whose groupBy they don't know, and hide it.
    useLibraryStore.setState({
      library: [
        {
          hash: 'c',
          title: 'Calibre book',
          author: 'Writer',
          format: 'EPUB',
          createdAt: 0,
          updatedAt: 0,
          metadata: {
            calibreColumns: [{ label: 'shelf', name: 'Shelves', datatype: 'text', value: 'A' }],
          },
        } as Book,
      ],
    });
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, libraryGroupBy: 'calibre:shelf' },
    });
    render(<BookshelvesEditor />);
    const grouping = screen.getByRole('group', { name: 'Grouping' });
    const inherit = within(grouping).getByLabelText('Use global grouping') as HTMLInputElement;
    const groupBy = within(grouping).getByLabelText('Group by') as HTMLSelectElement;
    fireEvent.click(inherit);
    expect(groupBy.disabled).toBe(true);
    expect(groupBy.selectedOptions[0]?.text).toBe('Shelves');
    fireEvent.click(inherit);
    expect(groupBy.disabled).toBe(false);
    expect(Array.from(groupBy.options, (option) => option.text)).not.toContain('Shelves');
  });
  it('saves cover sizing independently for the selected shelf', async () => {
    render(<BookshelvesEditor />);
    fireEvent.change(screen.getByLabelText('Book covers'), { target: { value: 'fit' } });
    await waitFor(() => expect(save.mock.calls.at(-1)?.[2][0]).toMatchObject({ coverFit: 'fit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    expect((screen.getByLabelText('Book covers') as HTMLSelectElement).value).toBe('crop');
    fireEvent.click(screen.getByRole('button', { name: /^Recently read/ }));
    expect((screen.getByLabelText('Book covers') as HTMLSelectElement).value).toBe('fit');
  });
  it('saves skeuomorphic covers independently while preserving the previous appearance', async () => {
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, librarySkeuomorphicCovers: true },
    });
    render(<BookshelvesEditor />);
    expect((screen.getByLabelText('Skeuomorphic covers') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText('Skeuomorphic covers'));
    await waitFor(() =>
      expect(save.mock.calls.at(-1)?.[2][0]).toMatchObject({ skeuomorphicCovers: false }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    expect((screen.getByLabelText('Skeuomorphic covers') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^Recently read/ }));
    expect((screen.getByLabelText('Skeuomorphic covers') as HTMLInputElement).checked).toBe(false);
    expect(useSettingsStore.getState().settings.librarySkeuomorphicCovers).toBe(true);
  });
  it('inherits global sorting by default and retains independent settings when toggled', async () => {
    render(<BookshelvesEditor />);
    addBookshelf();
    const sorting = screen.getByRole('group', { name: 'Sorting' });
    const inherit = within(sorting).getByLabelText('Use global sorting') as HTMLInputElement;
    expect(inherit.checked).toBe(true);
    for (const label of ['Sort by', 'Ascending', 'Then by', 'Secondary sort ascending']) {
      expect((within(sorting).getByLabelText(label) as HTMLInputElement).disabled).toBe(true);
    }
    fireEvent.click(inherit);
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('updated');
    expect((screen.getByLabelText('Ascending') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Then by') as HTMLSelectElement).value).toBe('none');
    expect((screen.getByLabelText('Secondary sort ascending') as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'title' } });
    fireEvent.change(screen.getByLabelText('Then by'), { target: { value: 'author' } });
    expect((screen.getByLabelText('Secondary sort ascending') as HTMLInputElement).disabled).toBe(
      false,
    );
    fireEvent.click(inherit);
    act(() =>
      useSettingsStore.setState({
        settings: {
          ...useSettingsStore.getState().settings,
          librarySortBy: 'created',
          librarySortAscending: true,
          libraryThenSortBy: 'progress',
          libraryThenSortAscending: false,
        },
      }),
    );
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('created');
    expect((screen.getByLabelText('Then by') as HTMLSelectElement).value).toBe('progress');
    expect((screen.getByLabelText('Ascending') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Secondary sort ascending') as HTMLInputElement).checked).toBe(
      false,
    );
    await waitFor(() =>
      expect(screen.getByTestId('preview').querySelector('span')?.textContent).toBe('Book 0'),
    );
    fireEvent.click(inherit);
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('title');
    expect((screen.getByLabelText('Then by') as HTMLSelectElement).value).toBe('author');
    expect((screen.getByLabelText('Ascending') as HTMLInputElement).checked).toBe(false);
    await waitFor(() =>
      expect(save.mock.calls.at(-1)?.[2][1]).toMatchObject({
        useGlobalSort: false,
        sort: { by: 'title', thenBy: 'author', ascending: false },
      }),
    );
  });
  it('automatically saves valid changes without Save or Cancel actions', async () => {
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByLabelText('Hide covers'));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect((save.mock.calls.at(-1)![2] as BookshelfDefinition[])[0]!.hideCovers).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
  it('starts Default without Carousel and inserts numbered carousel shelves after Recently read', async () => {
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    expect((screen.getByLabelText('Carousel layout') as HTMLInputElement).checked).toBe(false);
    for (const number of [1, 2]) {
      addBookshelf();
      expect(
        screen
          .getByRole('button', { name: `New bookshelf ${number}` })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect((screen.getByLabelText('Carousel layout') as HTMLInputElement).checked).toBe(true);
    }
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const draft = save.mock.calls.at(-1)![2] as BookshelfDefinition[];
    expect(draft.map((s) => s.name || s.id)).toEqual([
      'recent',
      'New bookshelf 2',
      'New bookshelf 1',
      'audiobooks',
      'podcasts',
      'default',
      'finished',
    ]);
  });
  it('continues numbering existing shelves and inserts after Recently read even when renamed and moved', async () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('test');
    const existing = createBookshelf('New bookshelf 1');
    const state = applyBookshelfDraft(
      { rows: {} },
      base,
      [
        base.find((s) => s.id === 'default')!,
        existing,
        { ...base[0]!, name: 'Reading now' },
        ...base.filter((s) => !['recent', 'default'].includes(s.id)),
      ],
      { userId: '', deviceId: 'test', next: () => clock.next() },
    ).state;
    useSettingsStore.setState({ settings: { ...DEFAULT_SYSTEM_SETTINGS, bookshelves: state } });
    render(<BookshelvesEditor />);
    addBookshelf();
    expect(screen.getByRole('button', { name: 'New bookshelf 2' })).toBeTruthy();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const draft = save.mock.calls.at(-1)![2] as BookshelfDefinition[];
    expect(draft.map((s) => s.name || s.id)).toEqual([
      'default',
      'New bookshelf 1',
      'Reading now',
      'New bookshelf 2',
      'audiobooks',
      'podcasts',
      'finished',
    ]);
  });
  it('confirms deletion before automatically persisting its removal', async () => {
    render(<BookshelvesEditor />);
    addBookshelf();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirmation = screen.getByRole('dialog', { name: 'Delete bookshelf?' });
    expect(screen.getByRole('button', { name: 'New bookshelf 1' })).toBeTruthy();
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Delete bookshelf?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New bookshelf 1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete bookshelf?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    expect(screen.queryByRole('button', { name: 'New bookshelf 1' })).toBeNull();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect((save.mock.calls.at(-1)![2] as BookshelfDefinition[]).map((s) => s.id)).toEqual([
      'recent',
      'audiobooks',
      'podcasts',
      'default',
      'finished',
    ]);
  });
  it('confirms reset and restores only the selected shelf, preserving its name and position', async () => {
    const ref = createRef<BookshelvesEditorHandle>();
    render(<BookshelvesEditor ref={ref} />);
    addBookshelf();
    fireEvent.click(screen.getByLabelText('Hide covers'));
    fireEvent.click(screen.getByLabelText('Carousel layout'));
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.change(screen.getByLabelText('Filter value'), { target: { value: 'Book' } });
    fireEvent.click(screen.getByLabelText(/^Exclusive/));
    await act(async () => {
      await ref.current!.flush();
    });
    const edited = save.mock.calls.at(-1)![2] as BookshelfDefinition[];
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Reset bookshelf?' })).getByRole('button', {
        name: 'Cancel',
      }),
    );
    expect((screen.getByLabelText('Hide covers') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Reset bookshelf?' })).getByRole('button', {
        name: 'Reset',
      }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    const reset = save.mock.calls.at(-1)![2] as BookshelfDefinition[];
    expect(reset[1]).toEqual({
      ...createBookshelf(edited[1]!.name, edited[1]!.id),
      filters: edited[1]!.filters,
      exclusive: true,
      includeExclusiveBooks: false,
    });
    expect(reset.filter((s) => s.id !== edited[1]!.id)).toEqual(
      edited.filter((s) => s.id !== edited[1]!.id),
    );
  });
  it('keeps autosaving other shelves while one shelf has an incomplete condition', async () => {
    render(<BookshelvesEditor />);
    addBookshelf();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const added = (save.mock.calls.at(-1)![2] as BookshelfDefinition[])[1]!;
    fireEvent.click(screen.getByRole('button', { name: 'Add filter group' }));
    expect(screen.getByRole('alert').textContent).toContain('Complete every filter condition.');
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Hide covers'));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    const draft = save.mock.calls.at(-1)![2] as BookshelfDefinition[];
    expect(draft.find((s) => s.id === 'default')?.hideCovers).toBe(true);
    expect(draft.find((s) => s.id === added.id)).toEqual(added);
    expect(screen.getByRole('alert').textContent).toContain('Complete every filter condition.');
  });
  it('restores the previous include setting when Exclusive is turned back off', async () => {
    render(<BookshelvesEditor />);
    const include = screen.getByLabelText(
      'Include books from exclusive shelves',
    ) as HTMLInputElement;
    expect(include.checked).toBe(true);
    fireEvent.click(screen.getByLabelText(/^Exclusive/));
    expect(include.checked).toBe(false);
    expect(include.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/^Exclusive/));
    expect(include.checked).toBe(true);
    expect(include.disabled).toBe(false);
    fireEvent.click(screen.getByLabelText('Hide covers'));
    await waitFor(() =>
      expect(save.mock.calls.at(-1)?.[2][0]).toMatchObject({
        exclusive: false,
        includeExclusiveBooks: true,
      }),
    );
  });
  it('moves focus to Add condition after removing a condition', () => {
    render(<BookshelvesEditor />);
    addBookshelf();
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove condition' })[0]!);
    expect(screen.getAllByRole('button', { name: 'Remove condition' })).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add condition' }));
  });
  it('describes each shelf tab as a whole sentence', () => {
    render(<BookshelvesEditor />);
    expect(screen.getByRole('button', { name: 'Default' }).title).toBe('Default · Drag to reorder');
    expect(screen.getByRole('button', { name: /^Finished books/ }).title).toBe(
      'Finished books (disabled) · Drag to reorder',
    );
  });
  it('focuses the newly selected tab after a confirmed deletion', async () => {
    render(<BookshelvesEditor />);
    addBookshelf();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete bookshelf?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Default' })),
    );
    expect(localStorage.getItem('lastBookshelfTab')).toBe('default');
  });
  it('stays open until an edit made while closing has been saved', async () => {
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    save
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)))
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishSecond = resolve)));
    render(<BookshelvesDialog />);
    await act(async () => {
      await eventDispatcher.dispatch('show-bookshelves');
    });
    fireEvent.click(screen.getByLabelText('Hide covers'));
    fireEvent.click(screen.getByLabelText('Close Manage Bookshelves'));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByLabelText('Carousel layout'));
    await act(async () => {
      finishFirst();
    });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]![2][0]).toMatchObject({ hideCovers: true, layout: 'grid' });
    expect(screen.getByRole('dialog', { name: 'Manage Bookshelves' })).toBeTruthy();
    await act(async () => {
      finishSecond();
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Manage Bookshelves' })).toBeNull(),
    );
  });
  it('restores builtin filters without disabling the last enabled shelf', async () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('test');
    const state = applyBookshelfDraft(
      { rows: {} },
      base,
      base.map((s) => ({
        ...s,
        enabled: s.id === 'finished',
        exclusive: false,
        filters: { type: 'group', match: 'all', children: [] },
      })),
      { userId: '', deviceId: 'test', next: () => clock.next() },
    ).state;
    useSettingsStore.setState({ settings: { ...DEFAULT_SYSTEM_SETTINGS, bookshelves: state } });
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Finished books' }));
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Reset bookshelf?' })).getByRole('button', {
        name: 'Reset',
      }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(
      (save.mock.calls.at(-1)![2] as BookshelfDefinition[]).find((s) => s.id === 'finished'),
    ).toMatchObject({
      enabled: true,
      filters: defaultBookshelves({}).find((s) => s.id === 'finished')!.filters,
    });
  });
  it('renames inside the tab, supports cancelling edits, and saves the final name', async () => {
    render(<BookshelvesEditor />);
    expect(screen.queryByLabelText('Bookshelf name')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename bookshelf' }));
    const input = screen.getByLabelText('Bookshelf name');
    expect(screen.getByRole('group', { name: 'Bookshelves' }).contains(input)).toBe(true);
    fireEvent.change(input, { target: { value: 'My library' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Default' })).toBeTruthy();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Default' }));
    fireEvent.change(screen.getByLabelText('Bookshelf name'), { target: { value: 'My library' } });
    fireEvent.keyDown(screen.getByLabelText('Bookshelf name'), { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'My library' })).toBeTruthy();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(
      (save.mock.calls.at(-1)![2] as BookshelfDefinition[]).find((s) => s.id === 'default')?.name,
    ).toBe('My library');
  });
  it('saves cover visibility for the selected shelf independently', async () => {
    render(<BookshelvesEditor />);
    addBookshelf();
    fireEvent.click(screen.getByLabelText('Hide covers'));
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    expect((screen.getByLabelText('Hide covers') as HTMLInputElement).checked).toBe(false);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const draft = save.mock.calls.at(-1)![2] as BookshelfDefinition[];
    expect(draft.find((s) => s.name === 'New bookshelf 1')?.hideCovers).toBe(true);
    expect(draft.find((s) => s.id === 'default')?.hideCovers).toBe(false);
  });
  it('saves the page count badge for the selected shelf independently (#6909)', async () => {
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Show page count'));
    await waitFor(() =>
      expect(
        save.mock.calls.at(-1)?.[2].find((s: BookshelfDefinition) => s.id === 'default'),
      ).toMatchObject({
        showPageCount: true,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Recently read/ }));
    expect((screen.getByLabelText('Show page count') as HTMLInputElement).checked).toBe(false);
  });
  it('drops the page count key when the switch is turned off, so older clients still parse the shelf (#6909)', async () => {
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Show page count'));
    await waitFor(() => expect(save).toHaveBeenCalled());
    fireEvent.click(screen.getByLabelText('Show page count'));
    await waitFor(() => {
      const saved = save.mock.calls
        .at(-1)?.[2]
        .find((s: BookshelfDefinition) => s.id === 'default');
      expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty('showPageCount');
    });
  });
  it('saves plain placeholder covers for the selected shelf and drops the key when off (#7549)', async () => {
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Plain placeholder covers'));
    await waitFor(() =>
      expect(
        save.mock.calls.at(-1)?.[2].find((s: BookshelfDefinition) => s.id === 'default'),
      ).toMatchObject({ plainPlaceholderCovers: true }),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Recently read/ }));
    expect((screen.getByLabelText('Plain placeholder covers') as HTMLInputElement).checked).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Plain placeholder covers'));
    await waitFor(() => {
      const saved = save.mock.calls
        .at(-1)?.[2]
        .find((s: BookshelfDefinition) => s.id === 'default');
      expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty('plainPlaceholderCovers');
    });
  });
  it('saves Cover only for the selected shelf and drops the key when off (#7746)', async () => {
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Cover only'));
    await waitFor(() =>
      expect(
        save.mock.calls.at(-1)?.[2].find((s: BookshelfDefinition) => s.id === 'default'),
      ).toMatchObject({ coverOnly: true }),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Recently read/ }));
    expect((screen.getByLabelText('Cover only') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    fireEvent.click(screen.getByLabelText('Cover only'));
    await waitFor(() => {
      const saved = save.mock.calls
        .at(-1)?.[2]
        .find((s: BookshelfDefinition) => s.id === 'default');
      expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty('coverOnly');
    });
  });
  it('offers to share X-Ray on custom shelves alone and drops the key when off (#8432)', async () => {
    render(<BookshelvesEditor />);
    expect(screen.queryByLabelText(/^Share X-Ray across bookshelf/)).toBeNull();
    addBookshelf();
    const custom = () => (save.mock.calls.at(-1)?.[2] as BookshelfDefinition[] | undefined)?.[1];
    const toggle = () => fireEvent.click(screen.getByLabelText(/^Share X-Ray across bookshelf/));
    toggle();
    await waitFor(() => expect(custom()).toMatchObject({ shareXRay: true }));
    toggle();
    await waitFor(() =>
      expect(JSON.parse(JSON.stringify(custom()))).not.toHaveProperty('shareXRay'),
    );
  });
  it('uses the library language for preview sorting', async () => {
    localStorage.setItem('i18nextLng', 'sv');
    useLibraryStore.setState({
      library: useLibraryStore
        .getState()
        .library.slice(0, 3)
        .map((book, index) => ({
          ...book,
          title: ['Äpple', 'Zebra', 'Apple'][index]!,
        })),
    });
    render(<BookshelvesEditor />);
    addBookshelf();
    fireEvent.click(screen.getByLabelText('Use global sorting'));
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'title' } });
    fireEvent.click(screen.getByLabelText('Ascending'));
    await waitFor(() =>
      expect(
        Array.from(screen.getByTestId('preview').querySelectorAll('span'), (el) => el.textContent),
      ).toEqual(['Apple', 'Zebra', 'Äpple']),
    );
  });
  it('includes all books when switching layouts and saves automatically', async () => {
    render(<BookshelvesEditor />);
    addBookshelf();
    expect(screen.queryByLabelText('Book limit')).toBeNull();
    expect(screen.queryByLabelText('Layout')).toBeNull();
    fireEvent.click(screen.getByLabelText('Carousel layout'));
    expect(screen.queryByLabelText('Book limit')).toBeNull();
    await waitFor(() =>
      expect(screen.getByText('20 displayed · 20 matching · 0 excluded')).toBeTruthy(),
    );
    for (const mode of ['grid', 'list'] as const) {
      act(() =>
        useSettingsStore.setState({
          settings: { ...useSettingsStore.getState().settings, libraryViewMode: mode },
        }),
      );
      await waitFor(() =>
        expect(screen.getByTestId('preview').firstElementChild?.getAttribute('data-layout')).toBe(
          mode,
        ),
      );
    }
    fireEvent.click(screen.getByLabelText('Carousel layout'));
    await waitFor(() =>
      expect(screen.getByTestId('preview').firstElementChild?.getAttribute('data-layout')).toBe(
        'carousel',
      ),
    );
    await waitFor(() =>
      expect(screen.getByText('20 displayed · 20 matching · 0 excluded')).toBeTruthy(),
    );
    expect(screen.queryByLabelText('Book limit')).toBeNull();
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
  it('retains the last valid state when an exclusive condition is removed', async () => {
    const ref = createRef<BookshelvesEditorHandle>();
    render(<BookshelvesEditor ref={ref} />);
    addBookshelf();
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.change(screen.getByLabelText('Filter value'), { target: { value: 'Book' } });
    fireEvent.click(screen.getByLabelText(/^Exclusive/));
    await act(async () => {
      await ref.current!.flush();
    });
    expect(save).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Remove condition' }));
    expect(screen.getByRole('alert').textContent).toContain(
      'Exclusive shelves need a complete filter',
    );
    expect(
      screen.getByRole('group', { name: 'Bookshelves' }).contains(screen.getByRole('alert')),
    ).toBe(true);
    await act(async () => {
      await ref.current!.flush();
    });
    expect(save).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText(/^Exclusive/));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(save.mock.calls.at(-1)![2][1].exclusive).toBe(false);
  });
  it('previews disabled shelves as enabled and refuses empty nested groups', async () => {
    const ref = createRef<BookshelvesEditorHandle>();
    render(<BookshelvesEditor ref={ref} />);
    addBookshelf();
    fireEvent.click(screen.getByLabelText('Enabled'));
    expect(screen.queryByText('Previewing this shelf as enabled')).toBeNull();
    await waitFor(() =>
      expect(screen.getByText('20 displayed · 20 matching · 0 excluded')).toBeTruthy(),
    );
    await act(async () => {
      await ref.current!.flush();
    });
    expect(save).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Add filter group' }));
    expect(screen.getByRole('alert').textContent).toContain('Complete every filter condition.');
    await act(async () => {
      await ref.current!.flush();
    });
    expect(save).toHaveBeenCalledOnce();
  });
  it('serializes changes made during saving against the last persisted version', async () => {
    const ref = createRef<BookshelvesEditorHandle>();
    let finish!: () => void;
    save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(<BookshelvesEditor ref={ref} />);
    fireEvent.click(screen.getByLabelText('Hide covers'));
    let first!: Promise<boolean>;
    await act(async () => {
      first = ref.current!.flush();
    });
    expect(screen.getByRole('status', { name: 'Bookshelf status' }).textContent).toBe('Saving...');
    fireEvent.click(screen.getByLabelText('Carousel layout'));
    let second!: Promise<boolean>;
    await act(async () => {
      second = ref.current!.flush();
    });
    expect(save).toHaveBeenCalledOnce();
    await act(async () => {
      finish();
      await first;
      await second;
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![1]).toEqual(save.mock.calls[0]![2]);
    expect(save.mock.calls[1]![2][0]).toMatchObject({ hideCovers: true, layout: 'grid' });
    expect(screen.getByRole('status', { name: 'Bookshelf status' }).textContent).toBe('Saved');
    await waitFor(
      () => expect(screen.getByRole('status', { name: 'Bookshelf status' }).textContent).toBe(''),
      { timeout: 3000 },
    );
  });
  it('keeps failed changes for retry and flushes edits before the debounce expires', async () => {
    const ref = createRef<BookshelvesEditorHandle>();
    save.mockRejectedValueOnce(new Error('Storage unavailable'));
    render(<BookshelvesEditor ref={ref} />);
    fireEvent.click(screen.getByLabelText('Hide covers'));
    await act(async () => {
      expect(await ref.current!.flush()).toBe(false);
    });
    expect(screen.getByRole('alert').textContent).toBe('Storage unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Bookshelf status' }).textContent).toBe('Saved'),
    );
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]!.slice(1)).toEqual(save.mock.calls[0]!.slice(1));
  });
  it('does not publish untouched defaults when opened or closed', async () => {
    const ref = createRef<BookshelvesEditorHandle>();
    const { unmount } = render(<BookshelvesEditor ref={ref} />);
    await act(async () => {
      expect(await ref.current!.flush()).toBe(true);
    });
    unmount();
    await act(async () => {});
    expect(save).not.toHaveBeenCalled();
  });
  it('disables the last enabled switch and never offers deletion of built-ins', () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('test');
    const state = applyBookshelfDraft(
      { rows: {} },
      base,
      base.map((s) => ({ ...s, enabled: s.id === 'default' })),
      { userId: '', deviceId: 'test', next: () => clock.next() },
    ).state;
    useSettingsStore.setState({ settings: { ...DEFAULT_SYSTEM_SETTINGS, bookshelves: state } });
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    expect((screen.getByLabelText('Enabled') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move up' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move down' })).toBeNull();
  });
});

describe('a shelf with a list from an OPDS catalog (#8688)', () => {
  const shelf = createOPDSBookshelf('New arrivals', {
    url: 'https://books.example/opds/new',
    title: 'Newest books',
    catalogName: 'My Books',
  });
  const openShelf = () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('opds');
    const { state } = applyBookshelfDraft({ rows: {} }, base, [...base, shelf], {
      userId: '',
      deviceId: 'opds',
      next: () => clock.next(),
    });
    useSettingsStore.setState({
      settings: { ...DEFAULT_SYSTEM_SETTINGS, version: 1, bookshelves: state },
    });
    const entry = { id: 'a', title: 'From the catalog', author: '', pageUrl: shelf.opds!.url };
    useOPDSShelfStore.setState({
      lists: { [shelf.id]: { checkedAt: Date.now(), entries: [entry] } },
    });
    render(<BookshelvesEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'New arrivals' }));
  };
  const lastSaved = () =>
    (save.mock.lastCall![2] as BookshelfDefinition[]).find((s) => s.id === shelf.id)!;

  it('starts from the catalogs, once the open changes are saved', async () => {
    const onShowCatalogs = vi.fn();
    render(<BookshelvesDialog onShowCatalogs={onShowCatalogs} />);
    await act(async () => {
      await eventDispatcher.dispatch('show-bookshelves');
    });
    fireEvent.click(screen.getByLabelText('Hide covers'));
    fireEvent.click(screen.getByRole('button', { name: 'Add bookshelf' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^From an OPDS catalog/ }));
    await waitFor(() => expect(onShowCatalogs).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('names the list and previews its books, without the settings that pick library books', () => {
    openShelf();
    expect(screen.getByText('My Books')).toBeTruthy();
    expect(screen.getByText('Newest books')).toBeTruthy();
    expect(
      within(screen.getByTestId('preview')).getByRole('button', { name: 'From the catalog' }),
    ).toBeTruthy();
    for (const name of ['Enabled', 'Carousel layout', 'Hide covers', 'Cover only'])
      expect(screen.getByLabelText(name)).toBeTruthy();
    for (const label of ['Grouping', 'Sorting', 'Exclusive', 'Show page count'])
      expect(screen.queryByText(label)).toBeNull();
  });

  it('keeps its list when it is reset', async () => {
    openShelf();
    fireEvent.click(screen.getByLabelText('Hide covers'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Reset' }).at(-1)!);
    fireEvent.click(screen.getByLabelText('Cover only'));
    await waitFor(() => expect(lastSaved()).toMatchObject({ coverOnly: true }));
    expect(lastSaved()).toMatchObject({ hideCovers: false, opds: shelf.opds });
    expect(lastSaved().filters).toEqual(shelf.filters);
  });
});
