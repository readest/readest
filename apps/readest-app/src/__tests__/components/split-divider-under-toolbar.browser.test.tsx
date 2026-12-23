import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import type { BookProgress } from '@/types/book';
import type { FoliateView } from '@/types/view';
import '@/styles/globals.css';

/**
 * Two books side by side on a phone in landscape: the footer toolbar is wider
 * than its book, so it scrolls and its last buttons reach the seam, where the
 * divider's 32px drag area took their taps (#9306).
 */

const h = vi.hoisted(() => ({ stub: { default: () => null } }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/app/reader/hooks/usePageOverflow', () => ({ usePageOverflow: () => false }));
vi.mock('@/app/reader/hooks/useFirstPageShown', () => ({ useFirstPageShown: () => false }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/reader/components/FoliateViewer', () => h.stub);
vi.mock('@/app/reader/components/HeaderBar', () => h.stub);
vi.mock('@/app/reader/components/SectionInfo', () => h.stub);
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => h.stub);
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => h.stub);
vi.mock('@/app/reader/components/footerbar/PageJumpInput', () => h.stub);

import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { clearBookProgress, setBookProgress } from '@/store/readerProgressStore';
import { useThemeStore } from '@/store/themeStore';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import BooksGrid from '@/app/reader/components/BooksGrid';

const none = { top: 0, right: 0, bottom: 0, left: 0 };
const bookKeys = ['a-1', 'b-1'];
const view = Object.assign(new EventTarget(), {
  renderer: Object.assign(new EventTarget(), { columnCount: 1, getContents: () => [] }),
  history: Object.assign(new EventTarget(), { canGoBack: false, canGoForward: false }),
  getSectionFractions: () => [],
}) as unknown as FoliateView;

const initial = { reader: useReaderStore.getState(), books: useBookDataStore.getState() };

const divider = () => screen.getByRole('slider', { name: 'Resize Books' });

/** What takes a tap at each of nine points across the element. */
const hitsAcross = (element: Element, y?: number) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return Array.from({ length: 9 }, (_, i) => {
    const hit = document.elementFromPoint(left + ((i + 0.5) * width) / 9, y ?? top + height / 2);
    if (divider().contains(hit)) return 'divider';
    return hit?.closest('button') ? 'button' : `${hit?.className}`;
  });
};

const renderBooks = (hoveredBookKey: string | null, vertical = false, keys = bookKeys) => {
  const viewSettings = {
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
    vertical,
    // With these margins a horizontal book's page info reaches above the toolbar
    // and up to the seam.
    ...(!vertical && { marginBottomPx: 100, marginLeftPx: 0, marginRightPx: 0, gapPercent: 0 }),
  };
  const viewState = { viewSettings, view, inited: true, viewerKey: 'v' };
  useReaderStore.setState({
    hoveredBookKey,
    viewStates: Object.fromEntries(bookKeys.map((key) => [key, { key, ...viewState }])),
  } as unknown as Partial<ReturnType<typeof useReaderStore.getState>>);
  render(
    <div className='flex h-screen'>
      <BooksGrid bookKeys={keys} onCloseBook={vi.fn()} onGoToLibrary={vi.fn()} />
    </div>,
  );
};

beforeEach(async () => {
  await page.viewport(640, 411);
  useThemeStore.setState({ safeAreaInsets: none, navigationBarInsets: null, isIPhoneDuo: false });
  const data = { book: { title: 'Book', format: 'EPUB' }, bookDoc: { toc: [], sections: [] } };
  useBookDataStore.setState({
    getBookData: () => data,
    getConfig: () => ({ location: 'cfi' }),
  } as unknown as Partial<ReturnType<typeof useBookDataStore.getState>>);
  const progress = {
    section: { current: 2, total: 5 },
    pageinfo: { current: 2, total: 5 },
    timeinfo: { section: 0, total: 0 },
  } as unknown as BookProgress;
  bookKeys.forEach((key) => setBookProgress(key, progress));
});

afterEach(() => {
  cleanup();
  bookKeys.forEach(clearBookProgress);
  document.documentElement.dir = '';
  act(() => {
    useReaderStore.setState(initial.reader, true);
    useBookDataStore.setState(initial.books, true);
  });
});

describe('the divider between two books side by side (#9306)', () => {
  it.each([
    'ltr',
    'rtl',
  ])('leaves the whole of the buttons at the seam to the toolbar (%s)', (dir) => {
    document.documentElement.dir = dir;
    for (const bookKey of bookKeys) {
      renderBooks(bookKey);
      const cell = document.getElementById(`gridcell-${bookKey}`)!;
      const seam = divider().getBoundingClientRect();
      const x = seam.left + seam.width / 2;
      const onLeft = cell.getBoundingClientRect().left < x;
      const button = cell.querySelector(`[aria-label="${onLeft ? 'Next' : 'Previous'} Section"]`)!;
      // The row scrolls: bring the button to the seam.
      const row = button.parentElement!;
      const box = button.getBoundingClientRect();
      row.scrollLeft += (onLeft ? box.right : box.left) - x;
      const moved = button.getBoundingClientRect();
      expect(Math.abs((onLeft ? moved.right : moved.left) - x)).toBeLessThanOrEqual(1);
      expect(hitsAcross(button)).toEqual(Array(9).fill('button'));
      cleanup();
    }
  });

  // A vertical book's page info is a column down its left edge, at the seam.
  it.each([
    ['horizontal', false],
    ['vertical', true],
  ])('keeps its full width to drag, with or without a toolbar (%s text)', (_, vertical) => {
    for (const hovered of [null, ...bookKeys]) {
      renderBooks(hovered, vertical);
      expect(divider().getBoundingClientRect().width).toBe(32);
      expect(hitsAcross(divider())).toEqual(Array(9).fill('divider'));
      expect(hitsAcross(divider(), window.innerHeight - 80)).toEqual(Array(9).fill('divider'));
      cleanup();
    }
  });

  it('lowers the page info only with the divider', () => {
    const zIndex = (hovered: string | null, keys = bookKeys) => {
      renderBooks(hovered, false, keys);
      const info = document.querySelector(`#gridcell-${keys.at(-1)} .progressinfo`)!;
      const value = getComputedStyle(info).zIndex;
      cleanup();
      return value;
    };
    expect(zIndex('b-1')).toBe('9');
    expect(zIndex(null)).toBe('10');
    expect(zIndex('b-1', ['b-1'])).toBe('10');
  });
});
