// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Book } from '@/types/book';

// #6632: in select mode, Shift+click asks the shelf to extend the selection
// from the last clicked book; outside select mode a click still opens the book.

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: { new: vi.fn(async () => ({ popup: vi.fn(), close: vi.fn() })) },
  MenuItem: { new: vi.fn(async (options: { text: string }) => ({ ...options, close: vi.fn() })) },
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn() }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { hasContextMenu: false, appPlatform: 'web', isMobileApp: false },
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { localBooksDir: '/books' } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
const openBook = vi.hoisted(() => vi.fn());
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook }) }));
vi.mock('@/app/library/components/BookItem', () => ({ default: () => null }));
vi.mock('@/app/library/components/GroupItem', () => ({ default: () => null }));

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

const renderItem = (isSelectMode: boolean, toggleSelection = vi.fn()) => {
  render(
    <BookshelfItem
      mode='grid'
      dragEnabled={false}
      item={book}
      coverFit='crop'
      isSelectMode={isSelectMode}
      itemSelected={false}
      transferProgress={null}
      setLoading={vi.fn()}
      toggleSelection={toggleSelection}
      handleGroupBooks={vi.fn()}
      handleBookDownload={vi.fn(async () => true)}
      handleBookUpload={vi.fn(async () => true)}
      handleBookDelete={vi.fn(async () => true)}
      handleSetSelectMode={vi.fn()}
      handleShowDetailsBook={vi.fn()}
      handleLibraryNavigation={vi.fn()}
      handleUpdateReadingStatus={vi.fn()}
      showTimeRemaining={false}
    />,
  );
  return toggleSelection;
};

const click = (shiftKey: boolean) => {
  const item = screen.getByRole('button', { name: 'Test Book' });
  const init = {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    clientX: 50,
    clientY: 50,
    shiftKey,
  };
  fireEvent.pointerDown(item, init);
  fireEvent.pointerUp(item, init);
  act(() => void vi.advanceTimersByTime(300));
};

describe('Shift+click in select mode (#6632)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('asks for a range on Shift+click', () => {
    const toggle = renderItem(true);
    click(true);
    expect(toggle).toHaveBeenCalledExactlyOnceWith('hash-1', true);
  });

  it('toggles the one book on a plain click', () => {
    const toggle = renderItem(true);
    click(false);
    expect(toggle).toHaveBeenCalledExactlyOnceWith('hash-1', false);
  });

  it('asks for a range on Shift+Enter', () => {
    const toggle = renderItem(true);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Test Book' }), {
      key: 'Enter',
      shiftKey: true,
    });
    act(() => void vi.advanceTimersByTime(300));
    expect(toggle).toHaveBeenCalledExactlyOnceWith('hash-1', true);
  });

  it('toggles on an assistive-technology click after a Shift+Enter', () => {
    const toggle = renderItem(true);
    const item = screen.getByRole('button', { name: 'Test Book' });
    fireEvent.keyDown(item, { key: 'Enter', shiftKey: true });
    act(() => void vi.advanceTimersByTime(300));
    // A screen reader activates with a bare click: no pointer or key event first.
    fireEvent.click(item);
    act(() => void vi.advanceTimersByTime(300));
    expect(toggle).toHaveBeenLastCalledWith('hash-1', false);
  });

  it('still opens the book on Shift+click outside select mode', () => {
    const toggle = renderItem(false);
    click(true);
    expect(toggle).not.toHaveBeenCalled();
    expect(openBook).toHaveBeenCalledOnce();
  });
});
