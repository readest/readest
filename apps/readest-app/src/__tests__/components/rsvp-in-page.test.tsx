// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import RSVPInPage, { RSVP_IN_PAGE_HIGHLIGHT_KEY } from '@/app/reader/components/rsvp/RSVPInPage';
import type { RSVPController, RsvpWord } from '@/services/rsvp';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  view: null as unknown,
  visibleRange: null as Range | null,
  isEink: false,
  vertical: false,
  autoScroll: false,
}));

vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: vi.fn() } }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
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
      vertical: h.vertical,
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

const paginatedView = () => ({
  book: { rendition: { layout: 'reflowable' } },
  renderer: {
    scrolled: false,
    scrollToAnchor,
    getContents: () => [
      { doc: document, index: 2, overlayer: otherOverlayer },
      { doc: document, index: 3, overlayer },
    ],
  },
});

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
  h.isEink = false;
  h.vertical = false;
  h.autoScroll = false;
  // happy-dom lays nothing out: give every range a box on the page.
  vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
    { width: 8, height: 12, x: 4, y: 4 },
  ] as unknown as DOMRectList);
});

afterEach(() => {
  cleanup();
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
    document.body.scrollIntoView = scrollIntoView;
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
  });

  test('holds a scrolled book still while the word is on screen', () => {
    controller.words = makeWords(['One', 'two']);
    const renderer = {
      scrolled: true,
      sideProp: 'height',
      start: 0,
      end: 500,
      containerPosition: 1000,
      hasAttribute: () => false,
      getContents: () => [{ doc: document, index: 3, overlayer }],
    };
    h.view = { book: { rendition: { layout: 'reflowable' } }, renderer };
    // The word is on the last line on screen, the one after it below.
    const { getClientRects, getBoundingClientRect } = Range.prototype;
    const rectOf = (range: Range) =>
      ({ x: 40, y: `${range}` === 'One' ? 470 : 500, width: 50, height: 20 }) as DOMRect;
    Range.prototype.getClientRects = function () {
      return [rectOf(this)] as unknown as DOMRectList;
    };
    Range.prototype.getBoundingClientRect = function () {
      return rectOf(this);
    };
    try {
      mount();
      expect(renderer.containerPosition).toBe(1000);
      act(() => controller.moveTo([1]));
      expect(renderer.containerPosition).toBeGreaterThan(1000);
    } finally {
      Object.assign(Range.prototype, { getClientRects, getBoundingClientRect });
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

  test('passes vertical: true to Overlayer.highlight in vertical-rl documents', () => {
    controller.words = makeWords(['One', 'two']);
    showFirstWords(controller.words, 2);
    const spy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      writingMode: 'vertical-rl',
    } as CSSStyleDeclaration);
    try {
      mount();
      expect(overlayer.add.mock.calls[0]![3]).toEqual({ color: '#808080', vertical: true });
    } finally {
      spy.mockRestore();
    }
  });

  test('falls back to viewSettings.vertical when computed writingMode is empty', () => {
    h.vertical = true;
    controller.words = makeWords(['One', 'two']);
    showFirstWords(controller.words, 2);
    mount();

    expect(overlayer.add.mock.calls[0]![3]).toEqual({ color: '#808080', vertical: true });
  });
});
