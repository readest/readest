import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { Book, BooksGroup } from '@/types/book';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { DEFAULT_SYSTEM_SETTINGS as partialSettings } from '@/services/constants';
import type { SystemSettings } from '@/types/settings';
import { defaultBookshelves } from '@/services/bookshelves/definitions';
import { applyBookshelfDraft } from '@/services/bookshelves/state';
import { HlcGenerator } from '@/libs/crdt';
import Bookshelf from '@/app/library/components/Bookshelf';

// #6632: in select mode, Shift+click selects a range and a mouse drag draws a
// box that selects every book it touches.

const DEFAULT_SYSTEM_SETTINGS = partialSettings as SystemSettings;
// Stable across renders, as the real hooks are: a new object per render
// re-runs the shelf's effects without end.
const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  env: {},
  servers: [],
  translate: (s: string) => s,
  open: () => {},
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => mocks.params,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: mocks.env, appService: null }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => mocks.translate }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/app/library/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook: mocks.open }),
}));
vi.mock('@/store/absServerStore', () => ({
  useABSServerStore: () => mocks.servers,
  isAbsBookOrphaned: () => false,
}));
vi.mock('@/app/library/components/ShareBookDialog', () => ({ default: () => null }));
vi.mock('@/app/library/components/SelectModeActions', () => ({ default: () => null }));
vi.mock('@/app/library/components/BookshelfItem', () => ({
  default: ({
    item,
    toggleSelection,
  }: {
    item: Book | BooksGroup;
    toggleSelection: (id: string, extend?: boolean) => void;
  }) => (
    <div
      role='button'
      style={{ height: 100 }}
      onClick={(event) => toggleSelection('hash' in item ? item.hash : item.id, event.shiftKey)}
    >
      {'hash' in item ? item.title : item.name}
      {/* Like the list view's group scroll arrows, which keep pointer events to themselves. */}
      <button
        type='button'
        aria-label='Scroll'
        style={{ display: 'block', width: 40, height: 40 }}
        onPointerMove={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
      />
    </div>
  ),
}));

const books: Book[] = Array.from({ length: 30 }, (_, index) => ({
  hash: `${index}`,
  title: `Book ${index}`,
  author: 'Writer',
  format: 'EPUB',
  createdAt: index,
  updatedAt: index,
  progress: [1, 100],
}));
const noop = () => {};
const props = {
  libraryBooks: books,
  isSelectMode: true,
  isSelectAll: false,
  isSelectNone: false,
  onScrollerRef: noop,
  handleImportBooks: noop,
  handleBookDownload: async () => true,
  handleBookUpload: async () => true,
  handleBookDelete: async () => true,
  handleBookPurge: async () => true,
  handleBookDeleteLocalCopy: async () => true,
  handleSetSelectMode: noop,
  handleShowDetailsBook: noop,
  handleLibraryNavigation: noop,
  handlePushLibrary: async () => {},
  booksTransferProgress: {},
  contentSearch: null,
  onSearchContents: noop,
};

await import('@/styles/globals.css');
await import('overlayscrollbars/overlayscrollbars.css');
beforeEach(() => {
  useSettingsStore.setState({
    settings: {
      ...DEFAULT_SYSTEM_SETTINGS,
      libraryGroupBy: 'none',
      libraryRecentShelfEnabled: false,
      libraryAutoColumns: false,
      libraryColumns: 5,
    },
  });
  useLibraryStore.setState({ library: books, selectedBooks: new Set() });
});
afterEach(cleanup);

const tiles = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-bookshelf-drag-id] [role="button"]')].map(
    (tile) => ({ tile, hash: books.find((book) => book.title === tile.textContent)!.hash }),
  );
const selected = () => [...useLibraryStore.getState().selectedBooks].sort();
const sorted = (hashes: string[]) => [...hashes].sort();
const renderShelf = async (height = 900, isSelectMode = true) => {
  const view = render(
    <div style={{ width: 1000, height, display: 'flex' }}>
      <Bookshelf {...props} isSelectMode={isSelectMode} />
    </div>,
  );
  await waitFor(() => expect(tiles(view.container).length).toBeGreaterThan(10));
  return view;
};
const pointer = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
  (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      ...init,
    }),
  );
const drag = (from: { x: number; y: number }, to: { x: number; y: number }, init = {}) => {
  pointer('pointerdown', from.x, from.y, init);
  pointer('pointermove', (from.x + to.x) / 2, (from.y + to.y) / 2, init);
  pointer('pointermove', to.x, to.y, init);
};
const center = (tile: HTMLElement) => {
  const rect = tile.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
};

describe('Shift+click range selection', () => {
  it('selects every book from the last clicked one to the Shift+clicked one', async () => {
    const { container } = await renderShelf();
    const items = tiles(container);
    fireEvent.click(items[2]!.tile);
    fireEvent.click(items[6]!.tile, { shiftKey: true });
    expect(selected()).toEqual(sorted(items.slice(2, 7).map((item) => item.hash)));
    // The range runs from the same anchor, either way.
    fireEvent.click(items[0]!.tile, { shiftKey: true });
    expect(selected()).toEqual(sorted(items.slice(0, 7).map((item) => item.hash)));
  });

  it('toggles one book on Shift+click before any plain click', async () => {
    const { container } = await renderShelf();
    const items = tiles(container);
    fireEvent.click(items[6]!.tile, { shiftKey: true });
    expect(selected()).toEqual([items[6]!.hash]);
  });

  it('forgets the last clicked book when select mode ends', async () => {
    const { container, rerender } = await renderShelf();
    fireEvent.click(tiles(container)[2]!.tile);
    for (const isSelectMode of [false, true])
      rerender(
        <div style={{ width: 1000, height: 900, display: 'flex' }}>
          <Bookshelf {...props} isSelectMode={isSelectMode} />
        </div>,
      );
    const items = tiles(container);
    fireEvent.click(items[6]!.tile, { shiftKey: true });
    expect(selected()).toEqual([items[6]!.hash]);
  });
});

describe('drag box selection', () => {
  it('selects the books the box touches and keeps what was selected', async () => {
    const { container } = await renderShelf();
    const items = tiles(container);
    fireEvent.click(items[9]!.tile);
    const first = items[0]!.tile.getBoundingClientRect();
    const end = center(items[6]!.tile);
    drag({ x: first.left + 4, y: first.top + 4 }, end);
    // Columns 0-1 of rows 0-1, plus the book clicked before.
    const expected = [0, 1, 5, 6, 9].map((index) => items[index]!.hash);
    expect(selected()).toEqual(sorted(expected));
    const box = container.querySelector<HTMLElement>('[data-testid="bookshelf-selection-box"]')!;
    expect(box.hidden).toBe(false);
    expect(box.getBoundingClientRect().right).toBeCloseTo(end.x, 0);
    // Shrinking the box drops what it no longer touches.
    pointer('pointermove', first.left + 8, first.top + 8);
    expect(selected()).toEqual(sorted([items[0]!.hash, items[9]!.hash]));
    pointer('pointerup', first.left + 8, first.top + 8);
    expect(box.hidden).toBe(true);
    expect(selected()).toEqual(sorted([items[0]!.hash, items[9]!.hash]));
  });

  it('selects every book of a group the box touches', async () => {
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, libraryGroupBy: 'author' },
    });
    const { container, findByText } = render(
      <div style={{ width: 1000, height: 900, display: 'flex' }}>
        <Bookshelf {...props} />
      </div>,
    );
    const group = await findByText('Writer');
    const start = group.getBoundingClientRect();
    drag({ x: start.left + 4, y: start.top + 4 }, { x: start.left + 30, y: start.top + 30 });
    pointer('pointerup', start.left + 30, start.top + 30);
    expect(container.querySelectorAll('[data-bookshelf-drag-id]')).toHaveLength(1);
    expect(selected()).toEqual(sorted(books.map((book) => book.hash)));
  });

  it('ends the box when the button is released over a control that keeps the event', async () => {
    const { container } = await renderShelf();
    const items = tiles(container);
    const first = items[0]!.tile.getBoundingClientRect();
    const control = items[6]!.tile.querySelector('button')!.getBoundingClientRect();
    const end = { x: control.left + 5, y: control.top + 5 };
    drag({ x: first.left + 4, y: first.top + 4 }, end);
    pointer('pointerup', end.x, end.y);
    const box = container.querySelector<HTMLElement>('[data-testid="bookshelf-selection-box"]')!;
    expect(box.hidden).toBe(true);
    const afterDrag = selected();
    // Moving on without the button held changes nothing.
    pointer('pointermove', center(items[14]!.tile).x, center(items[14]!.tile).y, { buttons: 0 });
    expect(selected()).toEqual(afterDrag);
  });

  it('skips the carousel books hidden past its edge', async () => {
    const base = defaultBookshelves(DEFAULT_SYSTEM_SETTINGS);
    const clock = new HlcGenerator('test');
    const state = applyBookshelfDraft(
      { rows: {} },
      base,
      base.map((s) => (s.id === 'default' ? { ...s, layout: 'carousel' as const } : s)),
      { userId: '', deviceId: 'test', next: () => clock.next() },
    ).state;
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, bookshelves: state },
    });
    const { container } = await renderShelf();
    // The carousel's horizontal scroller, which clips its row.
    const viewport = container
      .querySelector('[data-shelf-layout="carousel"]')!
      .firstElementChild!.getBoundingClientRect();
    const items = tiles(container);
    const shown = items.filter(({ tile }) => tile.getBoundingClientRect().left < viewport.right);
    // Mounted past the edge, clipped from view.
    expect(items.length).toBeGreaterThan(shown.length);
    const first = items[0]!.tile.getBoundingClientRect();
    const scroller = container
      .querySelector<HTMLElement>('[data-virtuoso-scroller]')!
      .getBoundingClientRect();
    // Past the shelf's right edge, where the box stops.
    drag({ x: first.left + 4, y: first.top + 4 }, { x: scroller.right + 20, y: first.top + 50 });
    pointer('pointerup', scroller.right + 20, first.top + 50);
    expect(selected()).toEqual(sorted(shown.map((item) => item.hash)));
  });

  it('does not select on a short mouse move or a touch drag', async () => {
    const { container } = await renderShelf();
    const items = tiles(container);
    const start = center(items[0]!.tile);
    drag(start, { x: start.x + 6, y: start.y + 6 });
    pointer('pointerup', start.x + 6, start.y + 6);
    drag(start, center(items[6]!.tile), { pointerType: 'touch' });
    pointer('pointerup', start.x, start.y, { pointerType: 'touch' });
    expect(selected()).toEqual([]);
  });

  it('does not draw a box outside select mode', async () => {
    const { container } = await renderShelf(900, false);
    const items = tiles(container);
    drag(center(items[0]!.tile), center(items[6]!.tile));
    expect(container.querySelector('[data-testid="bookshelf-selection-box"]')).toBeNull();
    expect(selected()).toEqual([]);
  });

  it('scrolls the shelf while the pointer is past its bottom edge', async () => {
    const { container } = await renderShelf(300);
    const scroller = container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
    const bounds = scroller.getBoundingClientRect();
    const items = tiles(container);
    // The shelf lists the newest book first.
    expect(items.slice(0, 5).map((item) => item.hash)).toEqual(['29', '28', '27', '26', '25']);
    const first = items[0]!.tile.getBoundingClientRect();
    drag({ x: first.left + 4, y: first.top + 4 }, { x: first.right - 4, y: bounds.bottom + 40 });
    await waitFor(
      () => {
        expect(scroller.scrollTop + scroller.clientHeight).toBeGreaterThanOrEqual(
          scroller.scrollHeight - 1,
        );
        // The first column all the way down, including rows scrolled out of view.
        expect(selected()).toEqual(sorted(['29', '24', '19', '14', '9', '4']));
      },
      { timeout: 5000 },
    );
    pointer('pointerup', first.right - 4, bounds.bottom + 40);
  });
});
