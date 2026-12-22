import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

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
vi.mock('@/app/reader/components/ProgressBar', () => h.stub);
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => h.stub);
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => h.stub);
vi.mock('@/app/reader/components/footerbar/PageJumpInput', () => h.stub);

import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useThemeStore } from '@/store/themeStore';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import BooksGrid from '@/app/reader/components/BooksGrid';

const none = { top: 0, right: 0, bottom: 0, left: 0 };
const bookKeys = ['a-1', 'b-1'];
const view = Object.assign(new EventTarget(), {
  renderer: Object.assign(new EventTarget(), { columnCount: 1, getContents: () => [] }),
  history: Object.assign(new EventTarget(), { canGoBack: false, canGoForward: false }),
}) as unknown as FoliateView;

const initial = { reader: useReaderStore.getState(), books: useBookDataStore.getState() };

const divider = () => screen.getByRole('slider', { name: 'Resize Books' });

/** What takes a tap at each of nine points across the button. */
const hitsAcross = (button: Element) => {
  const { left, top, width, height } = button.getBoundingClientRect();
  return Array.from({ length: 9 }, (_, i) => {
    const hit = document.elementFromPoint(left + ((i + 0.5) * width) / 9, top + height / 2);
    if (button.contains(hit)) return 'button';
    return divider().contains(hit) ? 'divider' : `${hit?.className}`;
  });
};

const renderBooks = (hoveredBookKey: string | null) => {
  const viewSettings = { ...DEFAULT_BOOK_LAYOUT, ...DEFAULT_BOOK_STYLE, ...DEFAULT_VIEW_CONFIG };
  const viewState = { viewSettings, view, inited: true, viewerKey: 'v' };
  useReaderStore.setState({
    hoveredBookKey,
    viewStates: Object.fromEntries(bookKeys.map((key) => [key, { key, ...viewState }])),
  } as unknown as Partial<ReturnType<typeof useReaderStore.getState>>);
  render(
    <div className='flex h-screen'>
      <BooksGrid bookKeys={bookKeys} onCloseBook={vi.fn()} onGoToLibrary={vi.fn()} />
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
});

afterEach(() => {
  cleanup();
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

  it('keeps its full width to drag, with or without a toolbar', () => {
    for (const hovered of [null, 'a-1']) {
      renderBooks(hovered);
      const { left, top, width, height } = divider().getBoundingClientRect();
      expect(width).toBe(32);
      for (const x of [left + 1, left + width - 1]) {
        expect(divider().contains(document.elementFromPoint(x, top + height / 2))).toBe(true);
      }
      cleanup();
    }
  });
});
