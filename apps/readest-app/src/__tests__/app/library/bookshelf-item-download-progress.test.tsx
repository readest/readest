// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { Book } from '@/types/book';
import { useTransferStore } from '@/store/transferStore';

// A queued download's progress ticks ~10 times a second. Each card reads its own
// book's progress, so a tick redraws the downloading card and no other (#8489).

const bookItem = vi.hoisted(() =>
  vi.fn((_props: { book: Book; transferProgress: number | null }) => null),
);
vi.mock('@tauri-apps/api/menu', () => ({ Menu: { new: vi.fn() }, MenuItem: { new: vi.fn() } }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn() }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook: vi.fn() }) }));
vi.mock('@/app/library/components/BookItem', () => ({ default: bookItem }));
vi.mock('@/app/library/components/GroupItem', () => ({ default: () => null }));

const BookshelfItem = (await import('@/app/library/components/BookshelfItem')).default;

const books: Book[] = ['a', 'b', 'c'].map((hash) => ({
  hash,
  format: 'EPUB',
  title: `Book ${hash}`,
  author: 'Writer',
  createdAt: 0,
  updatedAt: 0,
}));
const noop = vi.fn();
const renderShelf = (direct: Record<string, number> = {}) =>
  render(
    <>
      {books.map((book) => (
        <BookshelfItem
          key={book.hash}
          mode='grid'
          item={book}
          coverFit='crop'
          isSelectMode={false}
          itemSelected={false}
          transferProgress={direct[book.hash] ?? null}
          setLoading={noop}
          toggleSelection={noop}
          handleGroupBooks={noop}
          handleBookUpload={noop}
          handleBookDownload={noop}
          handleBookDelete={noop}
          handleSetSelectMode={noop}
          handleShowDetailsBook={noop}
          handleLibraryNavigation={noop}
          handleUpdateReadingStatus={noop}
          showTimeRemaining={false}
        />
      ))}
    </>,
  );
const callsFor = (hash: string) =>
  bookItem.mock.calls.filter(([props]) => props.book.hash === hash).map(([props]) => props);
const startDownload = (hash: string) => {
  const id = useTransferStore.getState().addTransfer(hash, `Book ${hash}`, 'download');
  act(() => useTransferStore.getState().setTransferStatus(id, 'in_progress'));
  return id;
};

beforeEach(() => {
  bookItem.mockClear();
  useTransferStore.setState({ transfers: {}, isQueuePaused: false, activeCount: 0 });
});
afterEach(cleanup);

describe('queued download progress on a card (#8489)', () => {
  it('reaches the downloading card and redraws no other', () => {
    renderShelf();
    const id = startDownload('b');
    const others = callsFor('a').length + callsFor('c').length;
    for (let p = 1; p <= 30; p += 1) {
      act(() => useTransferStore.getState().updateTransferProgress(id, p, p, 100, p));
    }
    expect(callsFor('b').at(-1)?.transferProgress).toBe(30);
    expect(callsFor('a').length + callsFor('c').length).toBe(others);

    act(() => useTransferStore.getState().setTransferStatus(id, 'completed'));
    expect(callsFor('b').at(-1)?.transferProgress).toBeNull();
  });

  it('scans the transfers once per store write, not once per card', () => {
    renderShelf();
    // Every scan of the transfers enumerates their keys.
    let scans = 0;
    const transfers = new Proxy(
      {},
      {
        ownKeys: (target) => {
          scans += 1;
          return Reflect.ownKeys(target);
        },
      },
    );
    act(() => useTransferStore.setState({ transfers }));
    expect(scans).toBe(1);
  });

  it("lets a direct download's progress win over a queued one", () => {
    const id = startDownload('a');
    act(() => useTransferStore.getState().updateTransferProgress(id, 30, 30, 100, 30));
    renderShelf({ a: 60 });
    expect(callsFor('a').at(-1)?.transferProgress).toBe(60);
  });
});
