// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import RSVPInPage, {
  RSVP_AHEAD_MASK_KEY,
  RSVP_IN_PAGE_HIGHLIGHT_KEY,
} from '@/app/reader/components/rsvp/RSVPInPage';
import { useThemeStore } from '@/store/themeStore';
import type { RSVPController, RsvpWord } from '@/services/rsvp';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  view: null as unknown,
  visibleRange: null as Range | null,
  isEink: false,
  autoScroll: false,
  storeHideTextAhead: false,
  applyThemeToPDF: false,
  overrideColor: false,
  invertImgColorInDark: false,
  supportsCanvasContext2DFilter: true as boolean,
}));

vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: vi.fn() } }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { supportsCanvasContext2DFilter: h.supportsCanvasContext2DFilter },
  }),
}));
vi.mock('@/store/readerStore', () => {
  const state = {
    hoveredBookKey: '',
    get viewStates() {
      return { 'book-1': { autoScrollEnabled: h.autoScroll } };
    },
    getView: () => h.view,
    getViewState: () => ({ autoScrollEnabled: h.autoScroll }),
    getProgress: () => ({ range: h.visibleRange }),
    getViewSettings: () => ({
      showHeader: false,
      showFooter: false,
      marginTopPx: 0,
      marginBottomPx: 0,
      scrollingOverlap: 0,
      isEink: h.isEink,
      isColorEink: false,
      ttsHideTextAhead: h.storeHideTextAhead,
      applyThemeToPDF: h.applyThemeToPDF,
      overrideColor: h.overrideColor,
      invertImgColorInDark: h.invertImgColorInDark,
    }),
  };
  return {
    useReaderStore: (select?: (s: typeof state) => unknown) => (select ? select(state) : state),
  };
});

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

// One text node, one word per entry, in the window's own document so ranges
// compare with each other.
const makeWords = (texts: string[]) => {
  document.body.innerHTML = '';
  const text = document.createTextNode(texts.join(' '));
  document.body.append(text);
  let offset = 0;
  return texts.map((word): RsvpWord => {
    const range = document.createRange();
    range.setStart(text, offset);
    range.setEnd(text, offset + word.length);
    offset += word.length + 1;
    return { text: word, orpIndex: 0, pauseMultiplier: 1, range, docIndex: 3 };
  });
};

class FakeController extends EventTarget {
  words: RsvpWord[] = [];
  indices = [0];
  wpm = 300;
  countdown: number | null = null;
  decreaseSpeed = vi.fn();
  increaseSpeed = vi.fn();
  skipBackward = vi.fn();
  get currentState() {
    return { words: this.words, currentIndex: this.indices[0], wpm: this.wpm };
  }
  get currentChunkIndices() {
    return this.indices;
  }
  get currentCountdown() {
    return this.countdown;
  }
  moveTo(indices: number[]) {
    this.indices = indices;
    this.emit();
  }
  emit() {
    this.dispatchEvent(new CustomEvent('rsvp-state-change', { detail: this.currentState }));
  }
}

const overlayer = { add: vi.fn(), remove: vi.fn() };
const otherOverlayer = { add: vi.fn(), remove: vi.fn() };
const scrollToAnchor = vi.fn();
let controller: FakeController;
type Handler = ReturnType<typeof vi.fn<() => void>>;
let props: {
  onTogglePlay: Handler;
  onClose: Handler;
  onRequestNextPage: Handler;
  onShowOverlay: Handler;
};

const paginatedView = () => {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    book: { rendition: { layout: 'reflowable' } },
    renderer: {
      scrolled: false,
      scrollToAnchor,
      getContents: () => [
        { doc: document, index: 2, overlayer: otherOverlayer },
        { doc: document, index: 3, overlayer },
      ],
    },
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach((fn) => fn(event));
      return true;
    },
  };
};

const mount = () =>
  render(
    <RSVPInPage
      bookKey='book-1'
      controller={controller as unknown as RSVPController}
      gridInsets={insets}
      playing={true}
      {...props}
    />,
  );

// The visible page: the first `n` words.
const showFirstWords = (words: RsvpWord[], n: number) => {
  const range = words[0]!.range!.cloneRange();
  range.setEnd(words[n - 1]!.range!.endContainer, words[n - 1]!.range!.endOffset);
  h.visibleRange = range;
};

beforeEach(() => {
  vi.clearAllMocks();
  controller = new FakeController();
  props = {
    onTogglePlay: vi.fn<() => void>(),
    onClose: vi.fn<() => void>(),
    onRequestNextPage: vi.fn<() => void>(),
    onShowOverlay: vi.fn<() => void>(),
  };
  h.view = paginatedView();
  h.visibleRange = null;
  h.isEink = false;
  h.autoScroll = false;
  h.storeHideTextAhead = false;
  h.applyThemeToPDF = false;
  h.overrideColor = false;
  h.invertImgColorInDark = false;
  // happy-dom lays nothing out: give every range a box on the page.
  vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
    { width: 8, height: 12, x: 4, y: 4 },
  ] as unknown as DOMRectList);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.backgroundColor = '';
  vi.restoreAllMocks();
});

describe('RSVPInPage', () => {
  test('highlights the current word in its section, clearing the last one', () => {
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 3);
    mount();

    expect(otherOverlayer.remove).toHaveBeenCalledWith(RSVP_IN_PAGE_HIGHLIGHT_KEY);
    expect(otherOverlayer.add).not.toHaveBeenCalled();
    const [key, range, , options] = overlayer.add.mock.calls[0]!;
    expect(key).toBe(RSVP_IN_PAGE_HIGHLIGHT_KEY);
    expect((range as Range).toString()).toBe('One');
    expect(options).toEqual({ color: '#808080' });

    act(() => controller.moveTo([1]));
    expect((overlayer.add.mock.calls[1]![1] as Range).toString()).toBe('two');
    expect(overlayer.remove).toHaveBeenCalledTimes(2);
  });

  test('inverts the word on a black-and-white e-ink screen, as Read Aloud does', () => {
    h.isEink = true;
    controller.words = makeWords(['One', 'two']);
    showFirstWords(controller.words, 2);
    mount();

    expect(overlayer.add.mock.calls[0]![3]).toEqual({ color: '#ffffff' });
  });

  test('highlights a chunk from its first word to its last', () => {
    controller.words = makeWords(['One', 'two', 'three', 'four']);
    controller.indices = [1, 2];
    showFirstWords(controller.words, 4);
    mount();

    expect((overlayer.add.mock.calls[0]![1] as Range).toString()).toBe('two three');
  });

  test('turns the page once the word is past it, and leaves a word on it alone', () => {
    controller.words = makeWords(['One', 'two', 'three', 'four']);
    showFirstWords(controller.words, 2);
    mount();
    expect(scrollToAnchor).not.toHaveBeenCalled();

    act(() => controller.moveTo([1]));
    expect(scrollToAnchor).not.toHaveBeenCalled();

    act(() => controller.moveTo([2]));
    expect(scrollToAnchor).toHaveBeenCalledTimes(1);
    expect((scrollToAnchor.mock.calls[0]![0] as Range).toString()).toBe('three');
  });

  test('turns back to a word before the page', () => {
    controller.words = makeWords(['One', 'two', 'three', 'four']);
    const visible = controller.words[2]!.range!.cloneRange();
    visible.setEnd(controller.words[3]!.range!.endContainer, controller.words[3]!.range!.endOffset);
    h.visibleRange = visible;
    mount();

    expect((scrollToAnchor.mock.calls[0]![0] as Range).toString()).toBe('One');
  });

  test('changing the speed keeps the page the reader turned to', () => {
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 1);
    mount();
    act(() => controller.moveTo([2]));
    expect(scrollToAnchor).toHaveBeenCalledTimes(1);

    controller.wpm = 350;
    act(() => controller.emit());
    expect(scrollToAnchor).toHaveBeenCalledTimes(1);
    expect(screen.getByText('350')).toBeTruthy();
  });

  test('draws the same word again once its section reloads', () => {
    controller.words = makeWords(['One', 'two']);
    showFirstWords(controller.words, 2);
    mount();
    expect(overlayer.add).toHaveBeenCalledTimes(1);

    // A restart after the section reloaded: new ranges, same word index.
    controller.words = makeWords(['One', 'two']);
    showFirstWords(controller.words, 2);
    act(() => controller.moveTo([0]));
    expect(overlayer.add).toHaveBeenCalledTimes(2);
    expect(overlayer.add.mock.calls[1]![1]).not.toBe(overlayer.add.mock.calls[0]![1]);
  });

  test('scrolls a scrolled PDF page to centre the word once it leaves the view', () => {
    controller.words = makeWords(['One', 'two']);
    const scroller = {
      scrolled: true,
      scrollTop: 0,
      scrollLeft: 0,
      getContents: () => [{ doc: document, index: 3, overlayer }],
    };
    h.view = { book: { rendition: { layout: 'pre-paginated' } }, renderer: scroller };
    const scrollIntoView = vi.fn();
    const origScrollDesc = Object.getOwnPropertyDescriptor(document.body, 'scrollIntoView');
    document.body.scrollIntoView = scrollIntoView;
    try {
      mount();
      // Still in view: the nearest scroll moved nothing.
      expect(scrollIntoView.mock.calls).toEqual([[{ block: 'nearest', inline: 'nearest' }]]);

      scrollIntoView.mockImplementationOnce(() => {
        scroller.scrollTop = 600;
      });
      act(() => controller.moveTo([1]));
      expect(scrollIntoView.mock.calls.slice(1)).toEqual([
        [{ block: 'nearest', inline: 'nearest' }],
        [{ block: 'center', inline: 'center' }],
      ]);
    } finally {
      if (origScrollDesc) {
        Object.defineProperty(document.body, 'scrollIntoView', origScrollDesc);
      } else {
        delete (document.body as { scrollIntoView?: unknown }).scrollIntoView;
      }
    }
  });

  test('clears the highlight when it closes', () => {
    controller.words = makeWords(['One']);
    showFirstWords(controller.words, 1);
    const { unmount } = mount();
    overlayer.remove.mockClear();

    unmount();
    expect(overlayer.remove).toHaveBeenCalledWith(RSVP_IN_PAGE_HIGHLIGHT_KEY);
  });

  test('asks for the next section when the words run out', () => {
    controller.words = makeWords(['One']);
    mount();
    controller.dispatchEvent(new CustomEvent('rsvp-request-next-page'));
    expect(props.onRequestNextPage).toHaveBeenCalledTimes(1);
  });

  test('a tap on its page pauses, and Escape exits', () => {
    controller.words = makeWords(['One']);
    mount();

    expect(eventDispatcher.dispatchSync('iframe-single-click', { bookKey: 'book-2' })).toBe(false);
    expect(eventDispatcher.dispatchSync('iframe-single-click', { bookKey: 'book-1' })).toBe(true);
    expect(props.onTogglePlay).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'iframe-keydown', bookKey: 'book-1', key: 'Escape' },
        }),
      );
    });
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  test('the bar changes the speed, steps back and goes back to the overlay', () => {
    controller.words = makeWords(['One']);
    mount();

    fireEvent.click(screen.getByRole('button', { name: 'Decrease speed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase speed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip back 15 words' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit In-Page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close Speed Reading' }));

    expect(controller.decreaseSpeed).toHaveBeenCalledTimes(1);
    expect(controller.increaseSpeed).toHaveBeenCalledTimes(1);
    expect(controller.skipBackward).toHaveBeenCalledWith(15);
    expect(props.onTogglePlay).toHaveBeenCalledTimes(1);
    expect(props.onShowOverlay).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  // Auto Scroll moves the same page: one of them at a time.
  test('stops Auto Scroll when the words move into the page', () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    h.autoScroll = true;
    controller.words = makeWords(['One']);
    mount();

    expect(dispatch).toHaveBeenCalledWith('autoscroll-toggle', { bookKey: 'book-1' });
    expect(props.onClose).not.toHaveBeenCalled();
  });

  test('closes when Auto Scroll starts', () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    controller.words = makeWords(['One']);
    const { rerender } = mount();
    expect(dispatch).not.toHaveBeenCalledWith('autoscroll-toggle', expect.anything());

    h.autoScroll = true;
    rerender(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={true}
        {...props}
      />,
    );
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  test('masks unread text ahead when hideTextAhead is enabled and clears on unmount', () => {
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 3);
    const onToggleHideTextAhead = vi.fn();
    const { unmount } = render(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={true}
        hideTextAhead={true}
        onToggleHideTextAhead={onToggleHideTextAhead}
        {...props}
      />,
    );

    const aheadCall = overlayer.add.mock.calls.find((c) => c[0] === RSVP_AHEAD_MASK_KEY);
    expect(aheadCall).toBeTruthy();
    expect((aheadCall![1] as Range).toString()).toContain(' two three');

    const toggleBtn = screen.getByRole('button', { name: 'Hide text ahead' });
    fireEvent.click(toggleBtn);
    expect(onToggleHideTextAhead).toHaveBeenCalledTimes(1);

    unmount();
    expect(overlayer.remove).toHaveBeenCalledWith(RSVP_AHEAD_MASK_KEY);
  });

  test('clears ahead mask when hideTextAhead toggles from true to false and updates button label', () => {
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 3);
    const onToggleHideTextAhead = vi.fn();
    const { rerender } = render(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={true}
        hideTextAhead={true}
        onToggleHideTextAhead={onToggleHideTextAhead}
        {...props}
      />,
    );

    const btnBefore = screen.getByRole('button', { name: 'Hide text ahead' });
    expect(btnBefore.getAttribute('aria-pressed')).toBe('true');
    expect(btnBefore.getAttribute('title')).toBe('Show text ahead');
    expect(overlayer.add.mock.calls.some((c) => c[0] === RSVP_AHEAD_MASK_KEY)).toBe(true);

    overlayer.remove.mockClear();
    rerender(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={true}
        hideTextAhead={false}
        onToggleHideTextAhead={onToggleHideTextAhead}
        {...props}
      />,
    );

    expect(overlayer.remove).toHaveBeenCalledWith(RSVP_AHEAD_MASK_KEY);
    const btnAfter = screen.getByRole('button', { name: 'Hide text ahead' });
    expect(btnAfter.getAttribute('aria-pressed')).toBe('false');
    expect(btnAfter.getAttribute('title')).toBe('Hide text ahead');
  });

  test('keeps ahead mask on blank ISI frames and does not re-scroll when toggling hideTextAhead while paused', () => {
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 1);
    const { rerender } = render(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={false}
        hideTextAhead={true}
        onToggleHideTextAhead={vi.fn()}
        {...props}
      />,
    );

    scrollToAnchor.mockClear();
    overlayer.remove.mockClear();

    // Blank ISI frame (empty chunk indices): clears highlight but keeps ahead mask
    act(() => controller.moveTo([]));
    expect(overlayer.remove).toHaveBeenCalledWith(RSVP_IN_PAGE_HIGHLIGHT_KEY);
    expect(overlayer.remove).not.toHaveBeenCalledWith(RSVP_AHEAD_MASK_KEY);

    // Move to word 2 (outside visibleRange) -> triggers scrollToAnchor once
    act(() => controller.moveTo([2]));
    expect(scrollToAnchor).toHaveBeenCalledTimes(1);
    const scrollCallsAfterMove = scrollToAnchor.mock.calls.length;

    rerender(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={false}
        hideTextAhead={false}
        onToggleHideTextAhead={vi.fn()}
        {...props}
      />,
    );
    expect(scrollToAnchor.mock.calls.length).toBe(scrollCallsAfterMove);

    // Turning hideTextAhead off while on a blank ISI frame clears any lingering ahead mask
    rerender(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={false}
        hideTextAhead={true}
        onToggleHideTextAhead={vi.fn()}
        {...props}
      />,
    );
    act(() => controller.moveTo([]));
    overlayer.remove.mockClear();
    rerender(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={false}
        hideTextAhead={false}
        onToggleHideTextAhead={vi.fn()}
        {...props}
      />,
    );
    expect(overlayer.remove).toHaveBeenCalledWith(RSVP_AHEAD_MASK_KEY);
  });

  test('defers create-overlay redraw via queueMicrotask so the newly attached overlayer receives the mask', async () => {
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 3);
    render(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={true}
        hideTextAhead={true}
        onToggleHideTextAhead={vi.fn()}
        {...props}
      />,
    );

    const newOverlayer = { add: vi.fn(), remove: vi.fn() };
    const currentView = h.view as {
      renderer: { getContents: () => unknown[] };
      dispatchEvent: (e: Event) => boolean;
    };
    currentView.dispatchEvent(new Event('create-overlay'));
    // Simulate foliate-js attaching the new overlayer synchronously right after emitting create-overlay
    currentView.renderer.getContents = () => [{ index: 3, doc: document, overlayer: newOverlayer }];

    await act(async () => {
      await Promise.resolve();
    });
    expect(newOverlayer.add.mock.calls.some((c) => c[0] === RSVP_AHEAD_MASK_KEY)).toBe(true);
    expect(newOverlayer.add.mock.calls.some((c) => c[0] === RSVP_IN_PAGE_HIGHLIGHT_KEY)).toBe(true);
  });

  test('falls back to store ttsHideTextAhead when prop is omitted and skips create-overlay microtask after unmount', async () => {
    h.storeHideTextAhead = true;
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 3);

    const { unmount } = render(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={true}
        {...props}
      />,
    );
    expect(overlayer.add.mock.calls.some((c) => c[0] === RSVP_AHEAD_MASK_KEY)).toBe(true);

    // Unmount before queued create-overlay microtask runs -> disposed guard prevents drawing
    const newOverlayer = { add: vi.fn(), remove: vi.fn() };
    const currentView = h.view as {
      renderer: { getContents: () => unknown[] };
      dispatchEvent: (e: Event) => boolean;
    };
    currentView.dispatchEvent(new Event('create-overlay'));
    currentView.renderer.getContents = () => [{ index: 3, doc: document, overlayer: newOverlayer }];
    unmount();

    await act(async () => {
      await Promise.resolve();
    });
    expect(newOverlayer.add).not.toHaveBeenCalled();
  });

  test('uses #ffffff for #000000 luminosity PDF and overlay-blended bg for non-black dark overrideColor PDF', () => {
    const prevDark = useThemeStore.getState().isDarkMode;
    const prevThemeCode = useThemeStore.getState().themeCode;
    useThemeStore.setState({ isDarkMode: true, themeCode: { ...prevThemeCode, bg: '#000000' } });
    try {
      h.applyThemeToPDF = false;
      h.overrideColor = true;
      h.storeHideTextAhead = true;

      controller.words = makeWords(['One', 'two', 'three']);
      showFirstWords(controller.words, 3);

      const textLayer = document.createElement('div');
      textLayer.className = 'textLayer';
      textLayer.setAttribute('data-main-rotation', '0');
      document.body.append(textLayer);
      document.body.style.backgroundColor = 'rgb(30, 30, 30)';

      render(
        <RSVPInPage
          bookKey='book-1'
          controller={controller as unknown as RSVPController}
          gridInsets={insets}
          playing={true}
          {...props}
        />,
      );

      const lumCall = overlayer.add.mock.calls.filter((c) => c[0] === RSVP_AHEAD_MASK_KEY).at(-1);
      expect(lumCall![3].color).toBe('#ffffff');

      overlayer.add.mockClear();
      act(() => {
        useThemeStore.setState({ themeCode: { ...prevThemeCode, bg: '#1e1e1e' } });
      });
      const overlayCall = overlayer.add.mock.calls
        .filter((c) => c[0] === RSVP_AHEAD_MASK_KEY)
        .at(-1);
      expect(overlayCall![3].color).toBe('#3c3c3c');
    } finally {
      document.body.style.backgroundColor = '';
      useThemeStore.setState({ isDarkMode: prevDark, themeCode: prevThemeCode });
    }
  });

  test('adds in-page highlight to the chunk document containing chunk.range when a section is split', () => {
    controller.words = makeWords(['One', 'two', 'three']);
    showFirstWords(controller.words, 3);

    const firstOverlayer = { add: vi.fn(), remove: vi.fn() };
    const secondOverlayer = { add: vi.fn(), remove: vi.fn() };
    const otherDoc = document.implementation.createHTMLDocument('chunk-0');
    (h.view as { renderer: { getContents: () => unknown[] } }).renderer.getContents = () => [
      { index: 3, doc: otherDoc, overlayer: firstOverlayer },
      { index: 3, doc: document, overlayer: secondOverlayer },
    ];

    render(
      <RSVPInPage
        bookKey='book-1'
        controller={controller as unknown as RSVPController}
        gridInsets={insets}
        playing={true}
        hideTextAhead={true}
        {...props}
      />,
    );

    expect(firstOverlayer.add).not.toHaveBeenCalledWith(
      RSVP_IN_PAGE_HIGHLIGHT_KEY,
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(secondOverlayer.add).toHaveBeenCalledWith(
      RSVP_IN_PAGE_HIGHLIGHT_KEY,
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  test('redraws ahead mask when themeCode.bg changes while mounted', () => {
    const prevThemeCode = useThemeStore.getState().themeCode;
    useThemeStore.setState({ themeCode: { ...prevThemeCode, bg: '#faf4e6' } });
    try {
      controller.words = makeWords(['One', 'two', 'three']);
      showFirstWords(controller.words, 3);
      render(
        <RSVPInPage
          bookKey='book-1'
          controller={controller as unknown as RSVPController}
          gridInsets={insets}
          playing={true}
          hideTextAhead={true}
          {...props}
        />,
      );
      const firstAhead = overlayer.add.mock.calls
        .filter((c) => c[0] === RSVP_AHEAD_MASK_KEY)
        .at(-1);
      expect(firstAhead![3].color).toBe('#faf4e6');

      overlayer.add.mockClear();
      act(() => {
        useThemeStore.setState({ themeCode: { ...prevThemeCode, bg: '#1e1e1e' } });
      });
      const updatedAhead = overlayer.add.mock.calls
        .filter((c) => c[0] === RSVP_AHEAD_MASK_KEY)
        .at(-1);
      expect(updatedAhead).toBeDefined();
      expect(updatedAhead![3].color).toBe('#1e1e1e');
    } finally {
      useThemeStore.setState({ themeCode: prevThemeCode });
    }
  });

  test('uses #000000 mask for inverted PDF in dark mode when invertImgColorInDark is true', () => {
    const prevDark = useThemeStore.getState().isDarkMode;
    useThemeStore.setState({ isDarkMode: true });
    try {
      h.applyThemeToPDF = false;
      h.overrideColor = false;
      h.invertImgColorInDark = true;
      h.storeHideTextAhead = true;

      controller.words = makeWords(['One', 'two', 'three']);
      showFirstWords(controller.words, 3);

      const textLayer = document.createElement('div');
      textLayer.className = 'textLayer';
      textLayer.setAttribute('data-main-rotation', '0');
      document.body.append(textLayer);
      document.body.style.backgroundColor = 'rgb(34, 34, 34)';

      render(
        <RSVPInPage
          bookKey='book-1'
          controller={controller as unknown as RSVPController}
          gridInsets={insets}
          playing={true}
          {...props}
        />,
      );

      const aheadCall = overlayer.add.mock.calls.find((c) => c[0] === RSVP_AHEAD_MASK_KEY);
      expect(aheadCall).toBeDefined();
      expect(aheadCall![3].color).toBe('#000000');
    } finally {
      document.body.style.backgroundColor = '';
      useThemeStore.setState({ isDarkMode: prevDark });
    }
  });

  test('disables unstyledPdf, invertedPdf, and overlayDarkPdf when applyThemeToPDF is true', () => {
    const prevDark = useThemeStore.getState().isDarkMode;
    const prevThemeCode = useThemeStore.getState().themeCode;
    useThemeStore.setState({ isDarkMode: true, themeCode: { ...prevThemeCode, bg: '#1e1e1e' } });
    try {
      h.applyThemeToPDF = true;
      h.overrideColor = true;
      h.storeHideTextAhead = true;

      controller.words = makeWords(['One', 'two', 'three']);
      showFirstWords(controller.words, 3);

      const textLayer = document.createElement('div');
      textLayer.className = 'textLayer';
      textLayer.setAttribute('data-main-rotation', '0');
      document.body.append(textLayer);
      document.body.style.backgroundColor = 'rgb(30, 30, 30)';

      render(
        <RSVPInPage
          bookKey='book-1'
          controller={controller as unknown as RSVPController}
          gridInsets={insets}
          playing={true}
          {...props}
        />,
      );

      const call = overlayer.add.mock.calls.filter((c) => c[0] === RSVP_AHEAD_MASK_KEY).at(-1);
      expect(call![3].color).toBe('rgb(30, 30, 30)');
    } finally {
      document.body.style.backgroundColor = '';
      useThemeStore.setState({ isDarkMode: prevDark, themeCode: prevThemeCode });
    }
  });

  test('keeps overlayDarkPdf active when applyThemeToPDF is true but supportsCanvasContext2DFilter is false', () => {
    const prevDark = useThemeStore.getState().isDarkMode;
    const prevThemeCode = useThemeStore.getState().themeCode;
    useThemeStore.setState({ isDarkMode: true, themeCode: { ...prevThemeCode, bg: '#1e1e1e' } });
    try {
      h.supportsCanvasContext2DFilter = false;
      h.applyThemeToPDF = true;
      h.overrideColor = true;
      h.storeHideTextAhead = true;

      controller.words = makeWords(['One', 'two', 'three']);
      showFirstWords(controller.words, 3);

      const textLayer = document.createElement('div');
      textLayer.className = 'textLayer';
      textLayer.setAttribute('data-main-rotation', '0');
      document.body.append(textLayer);
      document.body.style.backgroundColor = 'rgb(30, 30, 30)';

      render(
        <RSVPInPage
          bookKey='book-1'
          controller={controller as unknown as RSVPController}
          gridInsets={insets}
          playing={true}
          {...props}
        />,
      );

      const call = overlayer.add.mock.calls.filter((c) => c[0] === RSVP_AHEAD_MASK_KEY).at(-1);
      expect(call![3].color).toBe('#3c3c3c');
    } finally {
      h.supportsCanvasContext2DFilter = true;
      document.body.style.backgroundColor = '';
      useThemeStore.setState({ isDarkMode: prevDark, themeCode: prevThemeCode });
    }
  });

  test('light-mode overrideColor disables unstyledPdf and uses themeCode.bg on PDFs', () => {
    const prevDark = useThemeStore.getState().isDarkMode;
    const prevThemeCode = useThemeStore.getState().themeCode;
    useThemeStore.setState({ isDarkMode: false, themeCode: { ...prevThemeCode, bg: '#faf4e6' } });
    try {
      h.overrideColor = true;
      h.applyThemeToPDF = false;
      h.storeHideTextAhead = true;

      controller.words = makeWords(['One', 'two', 'three']);
      showFirstWords(controller.words, 3);

      const textLayer = document.createElement('div');
      textLayer.className = 'textLayer';
      textLayer.setAttribute('data-main-rotation', '0');
      document.body.append(textLayer);

      render(
        <RSVPInPage
          bookKey='book-1'
          controller={controller as unknown as RSVPController}
          gridInsets={insets}
          playing={true}
          {...props}
        />,
      );

      const call = overlayer.add.mock.calls.filter((c) => c[0] === RSVP_AHEAD_MASK_KEY).at(-1);
      expect(call![3].color).toBe('#faf4e6');
    } finally {
      useThemeStore.setState({ isDarkMode: prevDark, themeCode: prevThemeCode });
    }
  });
});
