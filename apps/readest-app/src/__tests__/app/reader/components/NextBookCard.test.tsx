// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book } from '@/types/book';
import type { FoliateView } from '@/types/view';

const h = vi.hoisted(() => ({
  appService: { isBookAvailable: vi.fn(async () => true), hasSafeAreaInset: false },
  download: vi.fn(async () => true),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: h.appService }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, unknown>) =>
    key.replace(/{{(\w+)}}/g, (_match, name) => String(options?.[name])),
}));
vi.mock('@/app/library/hooks/useBookTransferActions', () => ({
  useBookTransferActions: () => ({ handleBookDownload: h.download }),
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));

import NextBookCard from '@/app/reader/components/NextBookCard';
import { viewPagination } from '@/app/reader/hooks/usePagination';
import { dispatchTouchInterceptors } from '@/app/reader/hooks/useTouchInterceptor';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { eventDispatcher } from '@/utils/event';

const KEY = 'b8-k1';
const chapter = (index: number, title: string, overrides: Partial<Book> = {}): Book => ({
  hash: `b${index}`,
  format: 'EPUB',
  title,
  author: '',
  createdAt: 1,
  updatedAt: 1,
  downloadedAt: 1,
  metadata: { title, author: '', language: 'en', series: 'Harbour Stories', seriesIndex: index },
  ...overrides,
});

const settings = {
  scrolled: false,
  vertical: false,
  rtl: false,
  disableSwipe: false,
  marginBottomPx: 0,
};
type Settings = typeof settings;
const readNext = vi.fn();
let view: FoliateView;

const open = (library: Book[], overrides: Partial<Settings> = {}, bookKeys = [KEY]) => {
  const viewSettings = { ...settings, ...overrides };
  view = Object.assign(new EventTarget(), {
    book: { dir: 'ltr' },
    renderer: Object.assign(document.createElement('div'), {
      atEnd: true,
      scrolled: viewSettings.scrolled,
      size: 800,
      getContents: () => [],
    }),
    next: vi.fn(async () => {}),
    prev: vi.fn(async () => {}),
  }) as unknown as FoliateView;
  useLibraryStore.getState().setLibrary(library);
  useBookDataStore.setState({
    booksData: { b8: { book: library[0], isFixedLayout: false } },
  } as unknown as Parameters<typeof useBookDataStore.setState>[0]);
  useReaderStore.setState({
    bookKeys,
    hoveredBookKey: null,
    viewStates: { [KEY]: { view, viewSettings } },
  } as unknown as Parameters<typeof useReaderStore.setState>[0]);
  render(<NextBookCard bookKey={KEY} gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
};

const turn = (side: 'left' | 'right') =>
  act(async () => {
    const viewSettings = useReaderStore.getState().getViewSettings(KEY);
    void viewPagination(view, viewSettings, side, 'page', undefined, true);
  });
const card = () => screen.queryByRole('dialog');
const pause = () => vi.setSystemTime(Date.now() + 1000);
const swipe = (deltaX: number, deltaY: number, beforeEnd?: () => void) =>
  act(async () => {
    const at = { screenX: 0, screenY: 0 };
    const detail = { touch: at, touchStart: at, deltaT: 100 };
    dispatchTouchInterceptors(KEY, { ...detail, phase: 'start', deltaX: 0, deltaY: 0 });
    beforeEnd?.();
    dispatchTouchInterceptors(KEY, { ...detail, phase: 'end', deltaX, deltaY });
  });

const openWater = chapter(8, 'Open Water');
const stormGlass = chapter(10, 'Storm Glass');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  h.appService.isBookAvailable.mockResolvedValue(true);
  h.download.mockResolvedValue(true);
  eventDispatcher.on('read-next-book', readNext);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  eventDispatcher.off('read-next-book', readNext);
});

describe('NextBookCard', () => {
  it('comes up on a forward turn past the last page, which stays', async () => {
    open([openWater, chapter(9, 'Night Ferry')]);
    act(() => void view.dispatchEvent(new Event('relocate')));
    expect(card()).toBeNull();

    await turn('right');
    expect(card()?.textContent).toBe('Next in Harbour Stories#9 Night FerryRead');
    expect(view.next).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Read' }));
  });

  it('opens the book on another forward turn, but not on the rest of a double tap', async () => {
    open([openWater, stormGlass]);
    await turn('right');
    await turn('right');
    vi.setSystemTime(Date.now() + 300);
    await turn('right');
    expect(readNext).not.toHaveBeenCalled();

    pause();
    await turn('right');
    expect(readNext.mock.calls[0]![0].detail).toEqual({ bookHash: 'b10' });
  });

  it('goes away on a turn back without leaving the last page', async () => {
    open([openWater, stormGlass]);
    await turn('right');
    await turn('left');
    expect(card()).toBeNull();
    expect(view.prev).not.toHaveBeenCalled();

    await turn('left');
    expect(view.prev).toHaveBeenCalledOnce();
  });

  it('goes away on Escape', async () => {
    open([openWater, stormGlass]);
    await turn('right');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(card()).toBeNull();
  });

  it.each([
    [10, "#9 isn't in your library"],
    [12, "#9–#11 aren't in your library"],
  ])('says which numbers are missing before #%i', async (index, note) => {
    open([openWater, chapter(index, 'Later')]);
    await turn('right');
    expect(screen.getByText(note)).toBeTruthy();
  });

  it.each([
    ['translator', { translator: 'Ann' }, { translator: 'Bob' }, 'Translator: Bob'],
    ['publisher', { publisher: 'Quay' }, { publisher: 'Pier' }, 'Publisher: Pier'],
  ])('names the %s of the next book when that changes', async (_name, from, to, note) => {
    const by = (book: Book, edition: object) => ({
      ...book,
      metadata: { ...book.metadata!, ...edition },
    });
    open([by(openWater, from), by(stormGlass, to)]);
    await turn('right');
    expect(card()?.textContent).toBe(
      `Next in Harbour Stories#10 Storm Glass#9 isn't in your library${note}Read`,
    );
  });

  it.each([
    ['there is no next book', [openWater, chapter(7, 'Fog Bell')], [KEY]],
    ['another book is open beside it', [openWater, stormGlass], [KEY, 'x-k2']],
  ])('leaves the turn alone when %s', async (_name, library, bookKeys) => {
    open(library, {}, bookKeys);
    await turn('right');
    expect(card()).toBeNull();
    expect(view.next).toHaveBeenCalledOnce();
  });

  it('downloads a book that is only in the cloud, and stays when that fails', async () => {
    const cloud = { ...stormGlass, downloadedAt: null, uploadedAt: 1 };
    open([openWater, cloud]);
    h.appService.isBookAvailable.mockResolvedValue(false);
    h.download.mockResolvedValueOnce(false);
    await turn('right');
    expect(screen.getByText('In the cloud')).toBeTruthy();

    const button = screen.getByRole('button', { name: 'Download' });
    pause();
    await act(async () => fireEvent.click(button));
    expect(card()).not.toBeNull();
    expect(readNext).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(button));
    expect(h.download).toHaveBeenCalledTimes(2);
    expect(readNext).toHaveBeenCalledOnce();
  });

  it.each([
    ['it was put away', async () => turn('left')],
    [
      'it was put away and came up again',
      async () => {
        await turn('left');
        pause();
        await turn('right');
      },
    ],
    ['the reader was left', async () => cleanup()],
  ])('opens nothing after the download when %s', async (_when, meanwhile) => {
    open([openWater, { ...stormGlass, downloadedAt: null, uploadedAt: 1 }]);
    h.appService.isBookAvailable.mockResolvedValue(false);
    let finish = (_done: boolean) => {};
    h.download.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await turn('right');
    pause();
    await turn('right');
    expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('true');
    await meanwhile();
    await act(async () => finish(true));
    expect(readNext).not.toHaveBeenCalled();
  });

  it('comes up on a swipe from the last page, not on the one that gets there', async () => {
    open([openWater, stormGlass]);
    view.renderer.atEnd = false;
    await swipe(-200, 0, () => (view.renderer.atEnd = true));
    expect(card()).toBeNull();

    await swipe(200, 0);
    expect(card()).toBeNull();
    await swipe(-200, 0);
    expect(card()).not.toBeNull();
    expect(view.renderer.hasAttribute('no-swipe')).toBe(true);
    await swipe(200, 0);
    expect(card()).toBeNull();
    expect(view.renderer.hasAttribute('no-swipe')).toBe(false);
  });

  it('comes up on a new scroll past the bottom, not on the one that gets there', async () => {
    open([openWater, stormGlass], { scrolled: true });
    const wheel = () =>
      act(async () => {
        const data = { type: 'iframe-wheel', bookKey: KEY, deltaX: 0, deltaY: 120, deltaMode: 0 };
        window.dispatchEvent(new MessageEvent('message', { data }));
      });
    view.renderer.atEnd = false;
    await wheel();
    view.renderer.atEnd = true;
    vi.setSystemTime(Date.now() + 16);
    await wheel();
    expect(card()).toBeNull();

    pause();
    await wheel();
    expect(card()).not.toBeNull();
  });
});
