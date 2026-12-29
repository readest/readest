/**
 * On an upright phone or tablet a book's toolbar spans the screen, so with two
 * books open it lies over the bottom of the other one too. What that book has
 * there took the taps meant for the toolbar's icons (#9300).
 *
 * Needs real stacking and hit testing, so it runs as a browser test.
 */
import { cloneElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import type { RSVPController } from '@/services/rsvp';
import type { SystemSettings } from '@/types/settings';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';

const { reader, view, progress, handwriting } = vi.hoisted(() => {
  const noop = () => {};
  const history = Object.assign(new EventTarget(), { canGoBack: true, canGoForward: false });
  const view = Object.assign(new EventTarget(), {
    history,
    renderer: Object.assign(new EventTarget(), { page: 1, pages: 4, getContents: () => [] }),
    getSectionFractions: () => [],
  });
  return {
    view,
    reader: {
      hoveredBookKey: 'other-book' as string | null,
      setHoveredBookKey: noop,
      viewStates: { book: {} } as { book: object },
      getView: () => view,
      getViewState: () => null,
      getProgress: () => null,
      getViewSettings: (): unknown => null,
    },
    progress: {
      section: { current: 2, total: 5 },
      pageinfo: { current: 2, total: 5 },
      timeinfo: { section: 0, total: 0 },
    },
    handwriting: {
      visible: true,
      editable: true,
      enabled: true,
      tool: 'pen',
      penColor: '#1a1a1a',
      penWidth: 0.004,
      layers: [],
      outer: null,
      cellRect: { left: 0, top: 0, width: 400, height: 380 },
      refreshObstructions: noop,
      containerRef: noop,
      attach: noop,
      detach: noop,
      setErasing: noop,
      selection: null as unknown,
    },
  };
});

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { isMobile: true } }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select?: (state: typeof reader) => unknown) =>
    select ? select(reader) : reader,
}));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => progress,
  getBookProgress: () => progress,
  usePagePreview: () => null,
}));
vi.mock('@/store/bookDataStore', () => {
  const state = { getConfig: () => null, getBookData: () => ({ book: { title: 'A Book' } }) };
  return bookDataStoreHooks((select?: (store: typeof state) => unknown) =>
    select ? select(state) : state,
  );
});
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({ useMedianPageDurationSecs: () => null }));
vi.mock('@/app/reader/hooks/useHandwriting', () => ({ useHandwriting: () => handwriting }));

const { panelRenderers } = await import('@/app/reader/utils/pageOverflow');
const { useVimFindStore } = await import('@/store/vimFindStore');
const { useSettingsStore } = await import('@/store/settingsStore');
const { default: JumpReturn } = await import('@/app/reader/components/JumpReturn');
const { default: WholePageButton } = await import('@/app/reader/components/WholePageButton');
const { default: VimCommandLine } = await import('@/app/reader/components/VimCommandLine');
const { default: ContentNavBar } = await import('@/app/reader/components/sidebar/ContentNavBar');
const { default: ProgressBar } = await import('@/app/reader/components/ProgressBar');
const { default: AutoScrollControl } = await import('@/app/reader/components/AutoScrollControl');
const { default: RSVPInPage } = await import('@/app/reader/components/rsvp/RSVPInPage');
const { default: TTSMiniPlayer } = await import('@/app/reader/components/tts/TTSMiniPlayer');
const { default: HandwritingOverlay } = await import(
  '@/app/reader/components/handwriting/HandwritingOverlay'
);

// Ink near the bottom of the page: its bar shows there, just above the drawing bar.
const selection = {
  ids: ['ink'],
  rect: { left: 150, top: 280, width: 100, height: 30 },
  marker: false,
};

const CELL = { width: 400, height: 380 };
const insets = { top: 0, right: 0, bottom: 0, left: 0 };
const noop = () => {};
const speedReading = Object.assign(new EventTarget(), {
  currentState: { wpm: 300, words: [], currentIndex: 0 },
  currentChunkIndices: [],
  currentCountdown: null,
}) as unknown as RSVPController;

// What takes taps at the bottom of a book, and one place in it.
const controls: Record<string, [ReactElement, string]> = {
  'the page number': [
    <ProgressBar
      key='c'
      bookKey='book'
      horizontalGap={5}
      contentInsets={insets}
      gridInsets={insets}
      columnGap={24}
      cornerRadii={{ left: 0, right: 0 }}
    />,
    '.progress-strip',
  ],
  'the drawing bar': [
    <HandwritingOverlay key='c' bookKey='book' gridInsets={insets} />,
    '[aria-label="Eraser"]',
  ],
  'the bar beside selected ink': [
    <HandwritingOverlay key='c' bookKey='book' gridInsets={insets} />,
    '[aria-label="Delete"]',
  ],
  'the outline of selected ink': [
    <div key='c'>
      {/* It lets taps through, but would still be painted over the toolbar. */}
      <style>{'.border-dashed { pointer-events: auto !important; }'}</style>
      <HandwritingOverlay bookKey='book' gridInsets={insets} />
    </div>,
    '.border-dashed',
  ],
  'the Read Aloud player': [
    <TTSMiniPlayer
      key='c'
      bookKey='book'
      isPlaying
      buffering={false}
      isEink={false}
      visible
      hasTimeline={false}
      audioTransport={false}
      timeoutTimestamp={0}
      chapterRemainingSec={null}
      gridInsets={insets}
      onTogglePlay={noop}
      onBackward={noop}
      onForward={noop}
      onSeekRelative={noop}
      onStop={noop}
      onExpand={noop}
      onGetPlaybackInfo={() => null}
      onPointerHoverChange={noop}
    />,
    'button',
  ],
  'the Auto Scroll control': [
    <AutoScrollControl
      key='c'
      bookKey='book'
      paused
      speed={1}
      onTogglePause={noop}
      onAdjustSpeed={noop}
      onStop={noop}
      gridInsets={insets}
    />,
    'button',
  ],
  'the Speed Reading control': [
    <RSVPInPage
      key='c'
      bookKey='book'
      controller={speedReading}
      gridInsets={insets}
      playing={false}
      onTogglePlay={noop}
      onShowOverlay={noop}
      onClose={noop}
      onRequestNextPage={noop}
    />,
    'button',
  ],
  'the search results bar': [
    <ContentNavBar
      key='c'
      bookKey='book'
      gridInsets={insets}
      title='Title'
      section='Section'
      hasPrevious
      hasNext
      onClose={noop}
      onPrevious={noop}
      onNext={noop}
    />,
    'button',
  ],
  'the jump back button': [<JumpReturn key='c' bookKey='book' gridInsets={insets} />, 'button'],
  'the whole page button': [
    <WholePageButton key='c' bookKey='book' gridInsets={insets} />,
    'button',
  ],
  'the search line': [<VimCommandLine key='c' bookKey='book' gridInsets={insets} />, 'span'],
};

/** What a tap on the control hits. */
const hit = ([control, selector]: [ReactElement, string], underToolbar: boolean) => {
  useVimFindStore.setState({ bookKey: 'book', typing: false, term: 'word' });
  const { container } = render(
    <div style={{ position: 'fixed', left: 0, top: 0, ...CELL }}>
      {/* The other book's toolbar, one of its panels open. It comes first, as
          the upper book does. */}
      <div>
        <div data-testid='toolbar' className='bg-base-200 fixed bottom-0 z-10 h-60 w-full' />
      </div>
      <div
        className='book relative h-full w-full overflow-hidden'
        data-under-toolbar={underToolbar || undefined}
      >
        {/* The page, which the control stays above. */}
        <div className='bg-base-100 absolute inset-0'>
          <div className='absolute inset-0' />
        </div>
        {control}
      </div>
    </div>,
  );
  act(() => {
    view.dispatchEvent(new CustomEvent('reader-jump', { detail: { from: 'One', to: 'Two' } }));
  });
  const target = container.querySelector(`.book ${selector}`)!;
  for (const animation of container.getAnimations({ subtree: true })) animation.finish();
  const { left, top, width, height } = target.getBoundingClientRect();
  const at = () => document.elementFromPoint(left + width / 2, top + height / 2);
  const name = () =>
    target.contains(at()) ? 'the control' : (at() as HTMLElement).dataset['testid'];
  const found = name();
  // With the toolbar gone it is back on top of the page.
  container.querySelector('[data-testid=toolbar]')!.remove();
  return [found, name()];
};

beforeEach(async () => {
  panelRenderers.add(view.renderer);
  await page.viewport(CELL.width, CELL.height);
  reader.getViewSettings = () => ({
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
    marginBottomPx: 44,
  });
  useSettingsStore.setState({
    settings: { globalViewSettings: { isEink: false, isColorEink: false } } as SystemSettings,
  });
});
afterEach(cleanup);

describe("a book under another book's toolbar", () => {
  it.each(Object.keys(controls))('keeps %s under it', (name) => {
    handwriting.selection = name.endsWith('selected ink') ? selection : null;
    expect(hit(controls[name]!, true)).toEqual(['toolbar', 'the control']);
  });
});

// The player rides above the toolbar, where the jump back and whole page buttons rest.
describe("a book's own toolbar with Read Aloud on", () => {
  afterEach(() => {
    reader.hoveredBookKey = 'other-book';
    reader.viewStates = { book: {} };
  });

  it.each(['the jump back button', 'the whole page button'])('keeps %s off the player', (name) => {
    reader.hoveredBookKey = 'book';
    reader.viewStates = { book: { ttsEnabled: true, viewSettings: reader.getViewSettings() } };
    // Elements of its own each time, or React would keep what it has.
    const cell = () => (
      <div className='relative' style={CELL}>
        <div data-testid='player'>{cloneElement(controls['the Read Aloud player']![0])}</div>
        <div data-testid='control'>{cloneElement(controls[name]![0])}</div>
      </div>
    );
    const { container, rerender } = render(cell());
    act(() => {
      view.dispatchEvent(new CustomEvent('reader-jump', { detail: { from: 'One', to: 'Two' } }));
    });
    const animations = () => container.getAnimations({ subtree: true });
    for (const animation of animations()) animation.finish();
    const edges = (id: string) =>
      container.querySelector(`[data-testid=${id}] > div > *`)!.getBoundingClientRect();
    const gap = () => edges('player').top - edges('control').bottom;
    expect(gap()).toBeGreaterThanOrEqual(0);

    // The toolbar goes, and the player slides down.
    const raised = edges('player').top;
    reader.hoveredBookKey = null;
    rerender(cell());
    for (const time of [1, 100, 200]) {
      for (const animation of animations()) {
        animation.pause();
        animation.currentTime = time;
      }
      expect(gap(), `${time} ms`).toBeGreaterThanOrEqual(0);
    }
    expect(edges('player').top, 'the player moved').toBeGreaterThan(raised);
  });
});
