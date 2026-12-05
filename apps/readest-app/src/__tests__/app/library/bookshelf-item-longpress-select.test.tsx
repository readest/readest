// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Book, BooksGroup } from '@/types/book';

/**
 * Issue #5596 — long-pressing a book on Android selected it and then
 * deselected it again ~100ms later, while the finger was still down.
 *
 * A long press produces two independent signals: our own 500ms timer and the
 * WebView's native `contextmenu` event, and on Android both are wired to the
 * same "select this item" action. Whichever arrives first cancels the other,
 * so on most devices only one of them runs — but when the WebView fires
 * `contextmenu` *after* our timer has already fired, the item is toggled
 * twice by a single press.
 */

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: { new: vi.fn(async () => ({ popup: vi.fn(), close: vi.fn() })) },
  MenuItem: { new: vi.fn(async (options: { text: string }) => ({ ...options, close: vi.fn() })) },
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  revealItemInDir: vi.fn(),
}));

const appService = vi.hoisted(() => ({
  hasContextMenu: false,
  appPlatform: 'tauri',
  isLinuxApp: false,
  isAndroidApp: true,
  isMobileApp: true,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { localBooksDir: '/books' } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string) => text,
}));

const openBook = vi.hoisted(() => vi.fn());

vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook }),
}));

vi.mock('@/app/library/components/BookItem', () => ({
  default: () => null,
}));

vi.mock('@/app/library/components/GroupItem', () => ({
  default: () => null,
}));

const BookshelfItem = (await import('@/app/library/components/BookshelfItem')).default;

const book: Book = {
  hash: 'hash-1',
  format: 'EPUB',
  title: 'Test Book',
  author: 'Test Author',
  createdAt: 0,
  updatedAt: 0,
  downloadedAt: 1,
};

/**
 * Mirrors the library page: select mode and the selected set live above the
 * item, so every toggle re-renders it with new props.
 */
const Harness = ({
  onToggle,
  dragEnabled = false,
}: {
  onToggle: (id: string) => void;
  dragEnabled?: boolean;
}) => {
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selected, setSelected] = useState(false);
  return (
    <BookshelfItem
      mode='grid'
      dragEnabled={dragEnabled}
      item={book}
      coverFit='crop'
      isSelectMode={isSelectMode}
      itemSelected={selected}
      transferProgress={null}
      setLoading={vi.fn()}
      toggleSelection={(id: string) => {
        setSelected((prev) => !prev);
        onToggle(id);
      }}
      handleGroupBooks={vi.fn()}
      handleBookDownload={vi.fn(async () => true)}
      handleBookUpload={vi.fn(async () => true)}
      handleBookDelete={vi.fn(async () => true)}
      handleSetSelectMode={setIsSelectMode}
      handleShowDetailsBook={vi.fn()}
      handleLibraryNavigation={vi.fn()}
      handleUpdateReadingStatus={vi.fn()}
      showTimeRemaining={false}
    />
  );
};

const getItem = () => screen.getByRole('button', { name: 'Test Book' });

describe('long-press selection on Android (issue #5596)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  // The library hands each cover a new toggleSelection callback on every
  // render (a transfer progress tick, a library update), as the harness does.
  it('selects when the library re-renders during the hold', () => {
    const onToggle = vi.fn();
    const { rerender } = render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(300));
    rerender(<Harness onToggle={onToggle} />);
    act(() => void vi.advanceTimersByTime(200));

    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');
  });

  it('selects once when a second finger lands on the cover during the hold', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(200));
    fireEvent.pointerDown(item, { pointerId: 2, pointerType: 'touch', clientX: 60, clientY: 60 });
    // The first finger's hold ends and the library re-renders, as a browser
    // would, before the second finger's timer would be due.
    act(() => void vi.advanceTimersByTime(300));
    act(() => void vi.advanceTimersByTime(500));

    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');
  });

  it('keeps a touch long press through a small drift', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();
    const start = { pointerId: 1, clientX: 50, clientY: 50, pointerType: 'touch' };
    const drift = { ...start, clientX: 62 };

    fireEvent.pointerDown(item, start);
    fireEvent.pointerMove(item, drift);
    act(() => void vi.advanceTimersByTime(499));
    expect(onToggle).not.toHaveBeenCalled();

    act(() => void vi.advanceTimersByTime(1));
    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');

    fireEvent.pointerUp(item, drift);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: 'opens a book on a touch tap', path: [] as number[], opens: true },
    {
      name: 'does not open a book when a touch drifts out of the tap range and returns',
      path: [62, 50],
      opens: false,
    },
  ])('$name', ({ path, opens }) => {
    render(<Harness onToggle={vi.fn()} />);
    const item = getItem();
    const start = { pointerId: 1, clientX: 50, clientY: 50, pointerType: 'touch' };

    fireEvent.pointerDown(item, start);
    for (const clientX of path) fireEvent.pointerMove(item, { ...start, clientX });
    fireEvent.pointerUp(item, start);

    expect(openBook).toHaveBeenCalledTimes(opens ? 1 : 0);
  });

  it.each([
    { pointerType: 'touch', clientX: 67 },
    { pointerType: 'mouse', clientX: 62 },
  ])('cancels a $pointerType long press outside its movement tolerance', (movement) => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();
    const start = { pointerId: 1, clientX: 50, clientY: 50, pointerType: movement.pointerType };

    fireEvent.pointerDown(item, start);
    fireEvent.pointerMove(item, { ...start, ...movement });
    act(() => void vi.advanceTimersByTime(500));
    fireEvent.pointerUp(item, start);

    expect(onToggle).not.toHaveBeenCalled();
  });

  it('selects once when the WebView fires contextmenu after the long-press timer', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, { pointerId: 1, clientX: 50, clientY: 50 });
    // Our own long-press timer wins the race and selects the book.
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(1);

    // The WebView's native long-press callout lands a moment later, still
    // within the same press.
    fireEvent.contextMenu(item, { clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));

    expect(onToggle).toHaveBeenCalledTimes(1);

    // Lifting the finger must not count as a tap either.
    fireEvent.pointerUp(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('selects once when the WebView fires contextmenu before the long-press timer', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(300));
    fireEvent.contextMenu(item, { clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));

    expect(onToggle).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('still toggles on a plain tap once select mode is on', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    fireEvent.pointerUp(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(item, { pointerId: 2, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(item, { pointerId: 2, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it.each(['added', 'removed'])('selects current group members after a book is %s', (change) => {
    const secondBook = { ...book, hash: 'hash-2' };
    const onSelection = vi.fn();
    const groupCard = (books: Book[]) => {
      const group: BooksGroup = {
        id: 'fiction',
        name: 'Fiction',
        displayName: 'Fiction',
        books,
        updatedAt: 0,
      };
      return (
        <BookshelfItem
          mode='grid'
          item={group}
          coverFit='crop'
          isSelectMode
          itemSelected={false}
          transferProgress={null}
          setLoading={vi.fn()}
          toggleSelection={() => onSelection(group.books.map((member) => member.hash))}
          handleGroupBooks={vi.fn()}
          handleBookDownload={vi.fn(async () => true)}
          handleBookUpload={vi.fn(async () => true)}
          handleBookDelete={vi.fn(async () => true)}
          handleSetSelectMode={vi.fn()}
          handleShowDetailsBook={vi.fn()}
          handleLibraryNavigation={vi.fn()}
          handleUpdateReadingStatus={vi.fn()}
          showTimeRemaining={false}
        />
      );
    };
    const initial = change === 'added' ? [book] : [book, secondBook];
    const current = change === 'added' ? [book, secondBook] : [book];
    const { rerender } = render(groupCard(initial));
    const card = screen.getByRole('button', { name: 'Fiction' });
    rerender(groupCard(current));
    expect(screen.getByRole('button', { name: 'Fiction' })).toBe(card);

    fireEvent.click(card);

    expect(onSelection).toHaveBeenCalledExactlyOnceWith(current.map((member) => member.hash));
  });
});

describe('web bookshelf touch context menu', () => {
  const touch = { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 50 };
  const touchContextMenu = (item: HTMLElement) =>
    fireEvent(item, new PointerEvent('contextmenu', { ...touch, bubbles: true, cancelable: true }));

  beforeEach(() => {
    appService.appPlatform = 'web';
    appService.isAndroidApp = false;
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    appService.appPlatform = 'tauri';
    appService.isAndroidApp = true;
  });

  it.each([
    'before the timer',
    'after the timer',
    'after release',
  ])('selects once when the touch context menu arrives %s', (when) => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, touch);
    act(() => void vi.advanceTimersByTime(300));
    if (when === 'before the timer') expect(touchContextMenu(item)).toBe(false);
    expect(onToggle).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(200));
    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');
    if (when === 'after the timer') expect(touchContextMenu(item)).toBe(false);
    fireEvent.pointerUp(item, touch);
    if (when === 'after release') expect(touchContextMenu(item)).toBe(false);
    fireEvent.click(item, { detail: 1 });
    act(() => void vi.advanceTimersByTime(500));

    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');
  });

  it('keeps the existing context-menu behavior for a MouseEvent without pointerType', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, touch);
    act(() => void vi.advanceTimersByTime(300));
    expect(
      fireEvent(item, new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
    ).toBe(false);
    act(() => void vi.advanceTimersByTime(300));

    expect(onToggle).not.toHaveBeenCalled();
  });

  it('does not select when dragging is enabled', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} dragEnabled />);
    const item = getItem();

    fireEvent.pointerDown(item, touch);
    act(() => void vi.advanceTimersByTime(300));
    expect(touchContextMenu(item)).toBe(false);
    act(() => void vi.advanceTimersByTime(300));

    expect(onToggle).not.toHaveBeenCalled();
  });
});
