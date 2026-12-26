// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Book } from '@/types/book';

// #9672: in a browser, Ctrl/Cmd+click and a middle click open a book in a new
// tab, as they do on a link. The apps have no tabs: a click stays a click there.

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
vi.mock('@/app/library/components/BookItem', () => ({
  default: () => <button type='button'>Details</button>,
}));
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

const toggleSelection = vi.fn();

const renderBook = (isSelectMode = false) => {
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
  return screen.getByRole('button', { name: 'Test Book' });
};

const click = (card: HTMLElement, keys: { ctrlKey?: boolean; metaKey?: boolean } = {}) => {
  const init = { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 50, clientY: 50, ...keys };
  fireEvent.pointerDown(card, init);
  fireEvent.pointerUp(card, init);
};

const middleClick = (card: HTMLElement) => {
  const init = { pointerId: 1, pointerType: 'mouse', button: 1, clientX: 50, clientY: 50 };
  fireEvent.pointerDown(card, init);
  const autoscrolls = fireEvent.mouseDown(card, init);
  fireEvent.pointerUp(card, init);
  fireEvent(card, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
  return { autoscrolls };
};

const inNewTab = [book, undefined, { newTab: true }];

describe('a book in the library (#9672)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it.each([
    { ctrlKey: true },
    { metaKey: true },
  ])('opens in a new tab on a click with %o', (keys) => {
    click(renderBook(), keys);
    expect(openBook.mock.calls).toEqual([inNewTab]);
  });

  it('opens in a new tab on a middle click, which does not scroll the shelf', () => {
    expect(middleClick(renderBook()).autoscrolls).toBe(false);
    expect(openBook.mock.calls).toEqual([inNewTab]);
  });

  it('stays closed on a middle click on a button in its card', () => {
    renderBook();
    middleClick(screen.getByRole('button', { name: 'Details' }));
    expect(openBook).not.toHaveBeenCalled();
  });

  it('opens here on a plain click', () => {
    click(renderBook());
    expect(openBook.mock.calls).toEqual([[book]]);
  });

  it('is selected by Ctrl+click while selecting, and ignores a middle click', () => {
    const card = renderBook(true);
    middleClick(card);
    expect(toggleSelection).not.toHaveBeenCalled();
    click(card, { ctrlKey: true });
    expect(toggleSelection).toHaveBeenCalledOnce();
    expect(openBook).not.toHaveBeenCalled();
  });

  it('opens as usual in the apps', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
    const card = renderBook();
    middleClick(card);
    expect(openBook).not.toHaveBeenCalled();
    click(card, { ctrlKey: true });
    expect(openBook.mock.calls).toEqual([[book]]);
  });
});
