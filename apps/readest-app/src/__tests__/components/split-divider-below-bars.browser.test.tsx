/**
 * Two books side by side share a 32px divider, 16px of it over each book. A
 * toolbar's buttons reach that far, and the divider took their taps (#9306).
 *
 * Needs real layout, stacking and hit testing, so it runs as a browser test.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import '@/styles/globals.css';
import type { SystemSettings } from '@/types/settings';
import type { FoliateView } from '@/types/view';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';

const { nothing } = vi.hoisted(() => ({ nothing: { default: () => null } }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({ useMedianPageDurationSecs: () => null }));
vi.mock('@/app/reader/hooks/usePageOverflow', () => ({ usePageOverflow: () => false }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
// The books' bars, page info and grid are real; the page and its popups aren't.
vi.mock('@/app/reader/components/FoliateViewer', () => nothing);
vi.mock('@/app/reader/components/SectionInfo', () => nothing);
vi.mock('@/app/reader/components/HintInfo', () => nothing);
vi.mock('@/app/reader/components/ReadingStatsTracker', () => nothing);
vi.mock('@/app/reader/components/BookmarkPullDown', () => nothing);
vi.mock('@/app/reader/components/PageNavigationButtons', () => nothing);
vi.mock('@/app/reader/components/JumpReturn', () => nothing);
vi.mock('@/app/reader/components/NextBookCard', () => nothing);
vi.mock('@/app/reader/components/VimCommandLine', () => nothing);
vi.mock('@/app/reader/components/FootnotePopup', () => nothing);
vi.mock('@/app/reader/components/annotator/Annotator', () => nothing);
vi.mock('@/app/reader/components/sidebar/SearchResultsNav', () => nothing);
vi.mock('@/app/reader/components/sidebar/BooknotesNav', () => nothing);
vi.mock('@/app/reader/components/handwriting/HandwritingOverlay', () => nothing);
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => nothing);
vi.mock('@/app/reader/components/tts/TTSControl', () => nothing);
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));
vi.mock('@/app/reader/components/BookmarkToggler', () => nothing);
vi.mock('@/app/reader/components/NotebookToggler', () => nothing);
vi.mock('@/app/reader/components/TranslationToggler', () => nothing);
vi.mock('@/app/reader/components/DuoBookModeToggler', () => nothing);
vi.mock('@/app/reader/components/ViewMenu', () => nothing);

import { DropdownProvider } from '@/context/DropdownContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderProgressStore } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useThemeStore } from '@/store/themeStore';
import BooksGrid from '@/app/reader/components/BooksGrid';

const stores = [
  useBookDataStore,
  useReaderProgressStore,
  useReaderStore,
  useSettingsStore,
  useSidebarStore,
  useThemeStore,
].map((store) => ({ store, initial: store.getState() }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };
const FIRST = 'first-1';
const SECOND = 'second-1';

const view = Object.assign(new EventTarget(), {
  renderer: Object.assign(new EventTarget(), {
    page: 1,
    pages: 4,
    columnCount: 1,
    getContents: () => [],
  }),
  history: Object.assign(new EventTarget(), { canGoBack: false, canGoForward: false }),
  getSectionFractions: () => [],
}) as unknown as FoliateView;

/** Two books side by side, with the toolbars of one of them (or none) shown. */
const renderBooks = (toolbarsOf: string | null, { secondVertical = false } = {}) => {
  const viewState = (key: string) => ({
    key,
    view,
    inited: true,
    viewerKey: key,
    viewSettings: {
      ...DEFAULT_BOOK_LAYOUT,
      ...DEFAULT_BOOK_STYLE,
      ...DEFAULT_VIEW_CONFIG,
      vertical: secondVertical && key === SECOND,
    },
  });
  act(() => {
    useReaderStore.setState({
      hoveredBookKey: toolbarsOf,
      bookKeys: [FIRST, SECOND],
      viewStates: { [FIRST]: viewState(FIRST), [SECOND]: viewState(SECOND) },
    } as unknown as Partial<ReturnType<typeof useReaderStore.getState>>);
  });
  const { container } = render(
    <DropdownProvider>
      <div className='flex h-screen'>
        <BooksGrid bookKeys={[FIRST, SECOND]} onCloseBook={vi.fn()} onGoToLibrary={vi.fn()} />
      </div>
    </DropdownProvider>,
  );
  for (const animation of container.getAnimations({ subtree: true })) animation.finish();
};

const divider = () => screen.getByRole('slider', { name: 'Resize Books' });
const seam = () => {
  const { left, width } = divider().getBoundingClientRect();
  return left + width / 2;
};

/** How many pixels across the button, at its middle, tap the divider instead. */
const takenByDivider = (button: Element) => {
  const { left, right, top, height } = button.getBoundingClientRect();
  let taken = 0;
  for (let x = left + 0.5; x < right; x++) {
    if (divider().contains(document.elementFromPoint(x, top + height / 2))) taken++;
  }
  return taken;
};

/** The button of the book's footer that is next to the other book, scrolled to the seam. */
const footerButtonAtSeam = (bookKey: string) => {
  const cell = document.getElementById(`gridcell-${bookKey}`)!;
  const isLeft = cell.getBoundingClientRect().left < seam() - 1;
  const button = cell.querySelector(
    `.footer-bar [aria-label="${isLeft ? 'Next' : 'Previous'} Section"]`,
  )!;
  const { left, right } = button.getBoundingClientRect();
  button.parentElement!.scrollLeft += (isLeft ? right : left) - seam();
  const edge = button.getBoundingClientRect()[isLeft ? 'right' : 'left'];
  // Without this the buttons may be nowhere near the divider.
  expect(Math.abs(edge - seam())).toBeLessThanOrEqual(1);
  return button;
};

beforeEach(async () => {
  // A phone in landscape: each book is narrower than its footer's buttons.
  await page.viewport(700, 411);
  useThemeStore.setState({ safeAreaInsets: insets, isIPhoneDuo: false });
  useSettingsStore.setState({
    settings: {
      globalReadSettings: { highlightStyle: 'highlight', highlightStyles: {} },
      globalViewSettings: {},
    } as unknown as SystemSettings,
  });
  const data = { book: { title: 'Book', format: 'EPUB' }, bookDoc: { toc: [], sections: [] } };
  useBookDataStore.setState({
    getBookData: () => data,
    getConfig: () => ({ location: 'cfi' }),
  } as unknown as Partial<ReturnType<typeof useBookDataStore.getState>>);
  const progress = {
    section: { current: 2, total: 5 },
    pageinfo: { current: 2, total: 5 },
    timeinfo: { section: 0, total: 0 },
  };
  useReaderProgressStore.setState({
    progresses: { [FIRST]: progress, [SECOND]: progress },
  } as unknown as Partial<ReturnType<typeof useReaderProgressStore.getState>>);
});

afterEach(() => {
  cleanup();
  document.documentElement.dir = '';
  act(() => {
    for (const { store, initial } of stores) {
      (store.setState as (state: unknown, replace: true) => void)(initial, true);
    }
  });
});

describe('the divider between two books side by side (#9306)', () => {
  describe.each(['ltr', 'rtl'])('%s', (dir) => {
    beforeEach(() => {
      document.documentElement.dir = dir;
    });

    it.each([FIRST, SECOND])('leaves the footer button at the seam whole (%s)', (bookKey) => {
      renderBooks(bookKey);
      expect(takenByDivider(footerButtonAtSeam(bookKey))).toBe(0);
    });

    it.each([FIRST, SECOND])("leaves the header's buttons whole (%s)", (bookKey) => {
      renderBooks(bookKey);
      const buttons = [
        ...document.querySelectorAll(`#gridcell-${bookKey} .header-bar button`),
      ].filter((button) => button.getBoundingClientRect().width > 0);
      expect(buttons.length).toBeGreaterThan(1);
      expect(buttons.map(takenByDivider)).toEqual(buttons.map(() => 0));
    });
  });

  it.each([
    ['no toolbars', null, false],
    ['toolbars', FIRST, false],
    ['toolbars, beside a vertical book', FIRST, true],
    ["a vertical book's toolbars", SECOND, true],
  ])('can be grabbed across its 32px between the bars with %s', (_name, bookKey, vertical) => {
    renderBooks(bookKey, { secondVertical: vertical });
    if (vertical) {
      const info = document.querySelector(`#gridcell-${SECOND} .progress-strip`)!;
      expect(info.getBoundingClientRect().left).toBeLessThan(seam() + 16);
    }
    const { left, width, height } = divider().getBoundingClientRect();
    expect(width).toBe(32);
    const missed: string[] = [];
    for (let y = 60; y < height - 60; y += 8) {
      for (let x = left + 0.5; x < left + width; x += 3) {
        const hit = document.elementFromPoint(x, y);
        if (!divider().contains(hit)) missed.push(`${x},${y} ${hit?.className}`);
      }
    }
    expect(missed).toEqual([]);
  });
});
