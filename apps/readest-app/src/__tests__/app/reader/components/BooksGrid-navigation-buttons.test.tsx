// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Insets } from '@/types/misc';

/**
 * Android's navigation buttons (#9231) cover one edge of the screen, so of
 * several open books only those on that edge have anything to keep clear.
 */

const h = vi.hoisted(() => {
  const view = Object.assign(new EventTarget(), {
    renderer: { columnCount: 1 },
    history: new EventTarget(),
  });
  const viewState = { viewSettings: { columnGapPx: 24, gapPercent: 5 }, inited: true, view };
  return {
    view,
    viewState,
    hoveredBookKey: null as string | null,
    footer: vi.fn(() => null),
    annotator: vi.fn(() => null),
    footnote: vi.fn(() => null),
    handwriting: vi.fn(() => null),
    stub: { default: () => null },
  };
});

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (select: (state: { settings: { alwaysShowStatusBar: boolean } }) => unknown) =>
    select({ settings: { alwaysShowStatusBar: false } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (state: Record<string, unknown>) => unknown) =>
    select({
      hoveredBookKey: h.hoveredBookKey,
      setGridInsets: () => {},
      viewStates: { a: h.viewState, b: h.viewState, c: h.viewState, d: h.viewState },
      getView: () => h.view,
    }),
}));
vi.mock('@/store/sidebarStore', () => ({ useSidebarStore: () => null }));
vi.mock('@/store/bookDataStore', () => {
  const data = { book: { title: 'Book', format: 'EPUB' }, bookDoc: { toc: [] } };
  const state = { getConfig: () => ({ location: 'cfi' }), getBookData: () => data };
  return { useBookDataStore: (select: (s: typeof state) => unknown) => select(state) };
});
vi.mock('@/utils/window', () => ({ tauriSetWindowTitle: vi.fn() }));
vi.mock('@/app/reader/hooks/useContentInsets', () => {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  return { useContentInsets: () => ({ viewInsets: none, contentInsets: none }) };
});
vi.mock('@/app/reader/hooks/usePageOverflow', () => ({ usePageOverflow: () => false }));
vi.doMock('@/app/reader/components/footerbar/FooterBar', () => ({ default: h.footer }));
vi.doMock('@/app/reader/components/annotator/Annotator', () => ({ default: h.annotator }));
vi.doMock('@/app/reader/components/FootnotePopup', () => ({ default: h.footnote }));
vi.doMock('@/app/reader/components/handwriting/HandwritingOverlay', () => ({
  default: h.handwriting,
}));
for (const path of [
  '@/app/reader/components/HeaderBar',
  '@/app/reader/components/SectionInfo',
  '@/app/reader/components/HintInfo',
  '@/app/reader/components/sidebar/SearchResultsNav',
  '@/app/reader/components/sidebar/BooknotesNav',
  '@/app/reader/components/VimCommandLine',
  '@/app/reader/components/FoliateViewer',
  '@/app/reader/components/PageNavigationButtons',
  '@/app/reader/components/ProgressBar',
  '@/app/reader/components/BookmarkPullDown',
  '@/app/reader/components/ReadingRuler',
  '@/app/reader/components/DoubleBorder',
  '@/app/reader/components/ReadingStatsTracker',
]) {
  vi.doMock(path, () => h.stub);
}

const { useThemeStore } = await import('@/store/themeStore');
const { default: BooksGrid } = await import('@/app/reader/components/BooksGrid');

const none = { top: 0, right: 0, bottom: 0, left: 0 };
const renderGrid = (bookKeys: string[]) => {
  render(<BooksGrid bookKeys={bookKeys} onCloseBook={vi.fn()} onGoToLibrary={vi.fn()} />);
  return bookKeys.map((key) => {
    const { style } = document.getElementById(`gridcell-${key}`)!;
    return ['right', 'bottom', 'left'].map((side) =>
      style.getPropertyValue(`--cell-navigation-bar-${side}`),
    );
  });
};

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  h.hoveredBookKey = null;
  h.footer.mockClear();
  useThemeStore.setState({ safeAreaInsets: none, navigationBarInsets: null });
});
afterEach(cleanup);

describe('BooksGrid with Android navigation buttons', () => {
  it('gives a bottom bar to the books in the bottom row only', () => {
    useThemeStore.setState({ navigationBarInsets: { ...none, bottom: 48 } });
    expect(renderGrid(['a', 'b', 'c', 'd'])).toEqual([
      ['0px', '0px', '0px'],
      ['0px', '0px', '0px'],
      ['0px', '48px', '0px'],
      ['0px', '48px', '0px'],
    ]);
  });

  it('gives a side bar to the book on that side only', () => {
    useThemeStore.setState({ navigationBarInsets: { ...none, right: 48 } });
    expect(renderGrid(['a', 'b'])).toEqual([
      ['0px', '0px', '0px'],
      ['48px', '0px', '0px'],
    ]);
  });

  it('sets nothing with gesture navigation', () => {
    expect(renderGrid(['a'])).toEqual([['', '', '']]);
  });

  // Selecting text keeps the toolbars open: the last tool stood on the Home
  // button.
  it('keeps popups clear of the buttons while the toolbars show them', () => {
    const cutout = { ...none, left: 40, right: 20 };
    useThemeStore.setState({
      safeAreaInsets: cutout,
      navigationBarInsets: { ...none, right: 48 },
    });
    const popupInsets = () =>
      [h.annotator, h.footnote].map(
        (popup) => (popup.mock.lastCall as unknown as [{ gridInsets: Insets }])[0].gridInsets,
      );
    renderGrid(['a']);
    expect(popupInsets()).toEqual([cutout, cutout]);
    cleanup();
    h.hoveredBookKey = 'a';
    renderGrid(['a']);
    const clear = { ...cutout, right: 48 };
    expect(popupInsets()).toEqual([clear, clear]);
  });

  // Another book's toolbar shows the buttons while this one is drawn in (#9294).
  it.each([
    'right',
    'bottom',
  ] as const)('gives the drawing bar the buttons at the %s only while they show', (side) => {
    const cutout = { ...none, left: 40 };
    const buttons = { ...none, [side]: 48 };
    useThemeStore.setState({ safeAreaInsets: cutout, navigationBarInsets: buttons });
    const insets = () => {
      const [{ bookKey, gridInsets, buttonInsets }] = h.handwriting.mock.lastCall as unknown as [
        { bookKey: string; gridInsets: Insets; buttonInsets?: Insets },
      ];
      return { bookKey, gridInsets, buttonInsets };
    };
    renderGrid(['a', 'b']);
    expect(insets()).toEqual({ bookKey: 'b', gridInsets: none, buttonInsets: undefined });
    cleanup();
    h.hoveredBookKey = 'a';
    renderGrid(['a', 'b']);
    expect(insets()).toEqual({ bookKey: 'b', gridInsets: buttons, buttonInsets: buttons });
  });

  // Speed Reading fills the screen and hides the buttons: it needs the camera
  // cutout's side, which the toolbars trade for the buttons'.
  it('keeps the camera cutout for Speed Reading', () => {
    const cutout = { ...none, left: 40 };
    useThemeStore.setState({
      safeAreaInsets: cutout,
      navigationBarInsets: { ...none, right: 48 },
    });
    renderGrid(['a']);
    expect(h.footer).toHaveBeenLastCalledWith(
      expect.objectContaining({ gridInsets: { ...none, right: 48 }, overlayInsets: cutout }),
      undefined,
    );
  });
});
