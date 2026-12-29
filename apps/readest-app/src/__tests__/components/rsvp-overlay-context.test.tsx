// @vitest-environment happy-dom
'use client';

import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

import RSVPOverlay from '@/app/reader/components/rsvp/RSVPOverlay';
import type { RSVPController, RsvpState } from '@/services/rsvp';
import type { Insets } from '@/types/misc';

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

const { mockEnv, setSelectionSuppressed } = vi.hoisted(() => ({
  mockEnv: { appService: { isAndroidApp: false } },
  setSelectionSuppressed: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => mockEnv }));

vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  setSelectionSuppressed,
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    themeCode: { primary: '#000', bg: '#fff', fg: '#111' },
    isDarkMode: false,
  }),
}));

// Stub the dictionary popup/sheet so the overlay test does not pull in the
// whole dictionary provider/registry stack — we only assert it opens with the
// word. The overlay uses the sheet below `sm` and the popup otherwise.
vi.mock('@/app/reader/components/annotator/DictionarySheet', () => ({
  default: ({ word, onDismiss }: { word: string; onDismiss: () => void }) => (
    <div data-testid='rsvp-dict-sheet' data-word={word}>
      <button aria-label='close-dict' onClick={onDismiss}>
        x
      </button>
    </div>
  ),
}));

vi.mock('@/app/reader/components/annotator/DictionaryPopup', () => ({
  default: ({
    word,
    capture,
    onDismiss,
  }: {
    word: string;
    capture?: unknown;
    onDismiss: () => void;
  }) => (
    <div data-testid='rsvp-dict-popup' data-word={word} data-capture={JSON.stringify(capture)}>
      <button aria-label='close-dict' onClick={onDismiss}>
        x
      </button>
    </div>
  ),
}));

const buildState = (overrides: Partial<RsvpState> = {}): RsvpState => ({
  active: true,
  playing: false,
  words: [],
  currentIndex: 0,
  currentPartIndex: 0,
  wpm: 300,
  punctuationPauseMs: 100,
  splitHyphens: false,
  cjkCharMode: false,
  startDelaySeconds: 3,
  hasCJK: false,
  progress: 0,
  chunkSize: 1,
  warmup: false,
  longWordDelay: false,
  ...overrides,
});

const buildController = (state: RsvpState) => {
  const listeners = new Map<string, EventListener[]>();
  const controller = {
    get currentState() {
      return state;
    },
    get currentDisplayWord() {
      return state.words[state.currentIndex] ?? null;
    },
    get currentChunkIndices() {
      return [state.currentIndex];
    },
    get currentCountdown() {
      return null;
    },
    seekToIndex: vi.fn(),
    seekToPosition: vi.fn(),
    skipBackward: vi.fn(),
    skipForward: vi.fn(),
    nextWord: vi.fn(),
    prevWord: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    togglePlayPause: vi.fn(),
    decreaseSpeed: vi.fn(),
    increaseSpeed: vi.fn(),
    setWpm: vi.fn(),
    setPunctuationPause: vi.fn(),
    setSplitHyphens: vi.fn(),
    setCjkCharMode: vi.fn(),
    setStartDelay: vi.fn(),
    setResumeDelay: vi.fn(),
    getWpmOptions: vi.fn(() => [100, 200, 300]),
    getPunctuationPauseOptions: vi.fn(() => [25, 50, 100]),
    getStartDelayOptions: vi.fn(() => [0, 1, 2, 3]),
    getChunkSizeOptions: vi.fn(() => [1, 2, 3, 4, 5]),
    setChunkSize: vi.fn(),
    setWarmup: vi.fn(),
    setLongWordDelay: vi.fn(),
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(listener);
    }),
    removeEventListener: vi.fn(),
  };
  return controller;
};

const renderOverlay = (
  state: RsvpState,
  fontFamily?: string,
  gridInsets: Insets = { top: 0, bottom: 0, left: 0, right: 0 },
  extra: Partial<React.ComponentProps<typeof RSVPOverlay>> = {},
) => {
  const controller = buildController(state);
  const onClose = vi.fn();
  const result = render(
    <RSVPOverlay
      gridInsets={gridInsets}
      controller={controller as unknown as RSVPController}
      chapters={[]}
      currentChapterHref={null}
      fontFamily={fontFamily}
      onClose={onClose}
      onChapterSelect={vi.fn()}
      onRequestNextPage={vi.fn()}
      {...extra}
    />,
  );
  return { ...result, controller, onClose };
};

describe('RSVPOverlay — capture lifecycle', () => {
  afterEach(() => cleanup());

  test('marks its mounted full-screen surface as capture-blocking', () => {
    const state = buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
    });

    const { getByTestId } = renderOverlay(state);

    expect(getByTestId('rsvp-overlay').getAttribute('data-capture-blocking-overlay')).toBe('true');
  });
});

describe('RSVPOverlay — safe area insets', () => {
  afterEach(() => cleanup());

  const wordState = () =>
    buildState({ words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }], currentIndex: 0 });

  test('pads the full-screen surface horizontally so landscape notches never clip it', () => {
    const { getByTestId } = renderOverlay(wordState(), undefined, {
      top: 0,
      right: 44,
      bottom: 21,
      left: 59,
    });

    const overlay = getByTestId('rsvp-overlay');
    expect(overlay.style.paddingLeft).toBe('59px');
    expect(overlay.style.paddingRight).toBe('44px');
  });

  test('keeps the existing vertical inset treatment', () => {
    const { getByTestId } = renderOverlay(wordState(), undefined, {
      top: 47,
      right: 0,
      bottom: 34,
      left: 0,
    });

    const overlay = getByTestId('rsvp-overlay');
    expect(overlay.style.paddingTop).toBe('47px');
    // Bottom bars only need a fraction of the home-indicator inset.
    expect(overlay.style.paddingBottom).toBe(`${34 * 0.33}px`);
  });
});

describe('RSVPOverlay — context panel performance', () => {
  afterEach(() => cleanup());

  test('renders a bounded number of word buttons for a large word list', () => {
    const words = Array.from({ length: 5000 }, (_, i) => ({
      text: `word${i}`,
      orpIndex: 0,
      pauseMultiplier: 1,
    }));
    const state = buildState({ words, currentIndex: 2500 });

    const { container } = renderOverlay(state);

    const buttons = container.querySelectorAll('[data-rsvp-word-button]');
    // Without windowing this would be 5000; with windowing it should be far fewer.
    expect(buttons.length).toBeLessThan(2000);
    expect(buttons.length).toBeGreaterThan(0);
  });

  test('clicking a windowed word seeks to that word', () => {
    const words = Array.from({ length: 200 }, (_, i) => ({
      text: `w${i}`,
      orpIndex: 0,
      pauseMultiplier: 1,
    }));
    const state = buildState({ words, currentIndex: 100 });

    const { container, controller } = renderOverlay(state);

    const target = container.querySelector('[data-rsvp-word-index="90"]');
    expect(target).not.toBeNull();
    fireEvent.click(target!);
    expect(controller.seekToIndex).toHaveBeenCalledWith(90);
  });

  test('the current word is rendered with the highlight ref', () => {
    const words = Array.from({ length: 100 }, (_, i) => ({
      text: `w${i}`,
      orpIndex: 0,
      pauseMultiplier: 1,
    }));
    const state = buildState({ words, currentIndex: 42 });

    const { container } = renderOverlay(state);

    const current = container.querySelector('[data-rsvp-word-index="42"]');
    expect(current).not.toBeNull();
    // current word should not be a button (not clickable)
    expect(current!.getAttribute('role')).toBeNull();
  });
});

describe('RSVPOverlay — reading font', () => {
  afterEach(() => cleanup());

  const wordState = () =>
    buildState({ words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }], currentIndex: 0 });

  test('applies the reader font family to the word display', () => {
    const { container } = renderOverlay(wordState(), '"Bitter", "Source Han Serif CN", serif');
    const word = container.querySelector('.rsvp-word') as HTMLElement;
    expect(word).not.toBeNull();
    expect(word.style.fontFamily).toContain('Bitter');
    // With a reading font supplied, the word no longer uses the monospace fallback.
    expect(word.classList.contains('font-mono')).toBe(false);
  });

  test('falls back to the monospace class when no font family is supplied', () => {
    const { container } = renderOverlay(wordState());
    const word = container.querySelector('.rsvp-word') as HTMLElement;
    expect(word).not.toBeNull();
    expect(word.classList.contains('font-mono')).toBe(true);
    expect(word.style.fontFamily).toBe('');
  });

  // #7467: the context text kept the app font while the word used the book's.
  test('applies the reader font family to the context text', () => {
    const { getByTestId } = renderOverlay(wordState(), '"Bitter", "Source Han Serif CN", serif');
    expect(getByTestId('rsvp-context-panel').style.fontFamily).toContain('Bitter');
  });

  test('keeps the app font on the context text when no font family is supplied', () => {
    const { getByTestId } = renderOverlay(wordState());
    expect(getByTestId('rsvp-context-panel').style.fontFamily).toBe('');
  });
});

describe('RSVPOverlay — progress bar drag on mobile', () => {
  afterEach(() => cleanup());

  test('horizontal drag starting on the progress bar does not trigger a speed swipe', () => {
    const words = Array.from({ length: 100 }, (_, i) => ({
      text: `w${i}`,
      orpIndex: 0,
      pauseMultiplier: 1,
    }));
    const state = buildState({ words, currentIndex: 10 });

    const { container, controller } = renderOverlay(state);
    const slider = container.querySelector('[role="slider"]') as HTMLElement;
    expect(slider).not.toBeNull();

    // Simulate a horizontal touch drag long enough to clear SWIPE_THRESHOLD (50px).
    fireEvent.touchStart(slider, { touches: [{ clientX: 50, clientY: 400 }] });
    fireEvent.touchEnd(slider, {
      changedTouches: [{ clientX: 200, clientY: 400 }],
    });

    expect(controller.increaseSpeed).not.toHaveBeenCalled();
    expect(controller.decreaseSpeed).not.toHaveBeenCalled();
  });

  test('horizontal drag starting on a footer button does not trigger a speed swipe', () => {
    const state = buildState({
      words: [{ text: 'a', orpIndex: 0, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container, controller } = renderOverlay(state);
    // Pick any control inside `.rsvp-controls` (e.g. the play/pause button).
    const playButton = container.querySelector('[aria-label="Play"]') as HTMLElement;
    expect(playButton).not.toBeNull();

    fireEvent.touchStart(playButton, { touches: [{ clientX: 50, clientY: 400 }] });
    fireEvent.touchEnd(playButton, {
      changedTouches: [{ clientX: 200, clientY: 400 }],
    });

    expect(controller.increaseSpeed).not.toHaveBeenCalled();
    expect(controller.decreaseSpeed).not.toHaveBeenCalled();
  });

  // The Context toggle sits between the header and the footer (#8879).
  test('tapping the Context toggle does not toggle playback', () => {
    const state = buildState({
      words: [{ text: 'a', orpIndex: 0, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container, controller } = renderOverlay(state);
    const toggle = container.querySelector('[aria-label="Hide context"]') as HTMLElement;
    fireEvent.touchStart(toggle, { touches: [{ clientX: 512, clientY: 100 }] });
    fireEvent.touchEnd(toggle, { changedTouches: [{ clientX: 512, clientY: 100 }] });
    expect(controller.togglePlayPause).not.toHaveBeenCalled();
  });

  test('progress bar uses touch-action: none so pointer capture survives on mobile', () => {
    const state = buildState({
      words: [{ text: 'a', orpIndex: 0, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container } = renderOverlay(state);
    const slider = container.querySelector('[role="slider"]') as HTMLElement;
    expect(slider).not.toBeNull();
    expect(slider.style.touchAction).toBe('none');
  });
});

describe('RSVPOverlay — CJK reading options', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  const openSettings = (container: HTMLElement) => {
    fireEvent.click(container.querySelector('[aria-label="Settings"]') as HTMLElement);
  };

  test('shows Character Mode and Highlight Word toggles for CJK sections', () => {
    const state = buildState({
      words: [{ text: '喜欢', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
      hasCJK: true,
    });
    const { container } = renderOverlay(state);
    openSettings(container);

    expect(container.querySelector('[data-testid="rsvp-char-mode-toggle"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="rsvp-highlight-word-toggle"]')).not.toBeNull();
  });

  test('hides CJK toggles when the section has no CJK text', () => {
    const state = buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
      hasCJK: false,
    });
    const { container } = renderOverlay(state);
    openSettings(container);

    expect(container.querySelector('[data-testid="rsvp-char-mode-toggle"]')).toBeNull();
    expect(container.querySelector('[data-testid="rsvp-highlight-word-toggle"]')).toBeNull();
  });

  test('toggling Character Mode calls controller.setCjkCharMode', () => {
    const state = buildState({
      words: [{ text: '喜欢', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
      hasCJK: true,
    });
    const { container, controller } = renderOverlay(state);
    openSettings(container);

    fireEvent.click(
      container.querySelector('[data-testid="rsvp-char-mode-toggle"]') as HTMLElement,
    );
    expect(controller.setCjkCharMode).toHaveBeenCalledWith(true);
  });

  test('renders the focus-letter layout for a CJK word by default', () => {
    const state = buildState({
      words: [{ text: '喜欢', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
      hasCJK: true,
    });
    const { container } = renderOverlay(state);

    expect(container.querySelector('.rsvp-word-orp')).not.toBeNull();
    expect(container.querySelector('.rsvp-word-whole')).toBeNull();
  });

  test('renders a single centered span when Highlight Word is enabled', () => {
    localStorage.setItem('readest_rsvp_cjk_highlight_word', '1');
    const state = buildState({
      words: [{ text: '喜欢', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
      hasCJK: true,
    });
    const { container } = renderOverlay(state);

    const whole = container.querySelector('.rsvp-word-whole');
    expect(whole).not.toBeNull();
    expect(whole!.textContent).toBe('喜欢');
    expect(container.querySelector('.rsvp-word-orp')).toBeNull();
  });

  test('keeps the focus-letter layout for Latin words even with Highlight Word enabled', () => {
    localStorage.setItem('readest_rsvp_cjk_highlight_word', '1');
    const state = buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
      hasCJK: false,
    });
    const { container } = renderOverlay(state);

    expect(container.querySelector('.rsvp-word-orp')).not.toBeNull();
    expect(container.querySelector('.rsvp-word-whole')).toBeNull();
  });
});

describe('RSVPOverlay — RTL word display (#4630)', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  test('renders an Arabic word as a single RTL whole-word span, never split', () => {
    const state = buildState({
      words: [{ text: 'علم', orpIndex: 0, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container } = renderOverlay(state);

    // Splitting the word into before/orp/after spans breaks Arabic shaping and
    // reverses the visual order — RTL words must render whole instead.
    const whole = container.querySelector('.rsvp-word-whole');
    expect(whole).not.toBeNull();
    expect(whole!.textContent).toBe('علم');
    expect(whole!.getAttribute('dir')).toBe('rtl');
    expect(container.querySelector('.rsvp-word-orp')).toBeNull();
    expect(container.querySelector('.rsvp-word-before')).toBeNull();
    expect(container.querySelector('.rsvp-word-after')).toBeNull();
  });

  test('renders a Hebrew word whole as well', () => {
    const state = buildState({
      words: [{ text: 'שלום', orpIndex: 0, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container } = renderOverlay(state);

    const whole = container.querySelector('.rsvp-word-whole');
    expect(whole).not.toBeNull();
    expect(whole!.textContent).toBe('שלום');
    expect(container.querySelector('.rsvp-word-orp')).toBeNull();
  });

  test('keeps the focus-letter split for Latin words (no spurious dir)', () => {
    const state = buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container } = renderOverlay(state);

    expect(container.querySelector('.rsvp-word-orp')).not.toBeNull();
    expect(container.querySelector('.rsvp-word-whole')).toBeNull();
  });
});

describe('RSVPOverlay — manual word stepping (#4476)', () => {
  afterEach(() => cleanup());

  const wordsState = () =>
    buildState({
      words: Array.from({ length: 10 }, (_, i) => ({
        text: `w${i}`,
        orpIndex: 0,
        pauseMultiplier: 1,
      })),
      currentIndex: 5,
      playing: true,
    });

  test('the next-word button calls controller.nextWord', () => {
    const { container, controller } = renderOverlay(wordsState());
    const button = container.querySelector('[aria-label="Next word"]') as HTMLElement;
    expect(button).not.toBeNull();
    fireEvent.click(button);
    expect(controller.nextWord).toHaveBeenCalledTimes(1);
  });

  test('the previous-word button calls controller.prevWord', () => {
    const { container, controller } = renderOverlay(wordsState());
    const button = container.querySelector('[aria-label="Previous word"]') as HTMLElement;
    expect(button).not.toBeNull();
    fireEvent.click(button);
    expect(controller.prevWord).toHaveBeenCalledTimes(1);
  });

  test('the "." key steps to the next word and "," to the previous word', () => {
    const { controller } = renderOverlay(wordsState());
    fireEvent.keyDown(document, { key: '.' });
    expect(controller.nextWord).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: ',' });
    expect(controller.prevWord).toHaveBeenCalledTimes(1);
  });

  const tapOverlay = (container: HTMLElement, clientX: number) => {
    const overlay = container.querySelector('[data-testid="rsvp-overlay"]')!;
    fireEvent.touchStart(overlay, { touches: [{ clientX, clientY: 300 }] });
    fireEvent.touchEnd(overlay, { changedTouches: [{ clientX, clientY: 300 }] });
  };

  test('a tap on the right side steps to the next word', () => {
    const { container, controller } = renderOverlay(wordsState());
    tapOverlay(container, window.innerWidth * 0.9);
    expect(controller.nextWord).toHaveBeenCalledTimes(1);
    expect(controller.skipForward).not.toHaveBeenCalled();
    expect(controller.togglePlayPause).not.toHaveBeenCalled();
  });

  test('a tap on the left side steps to the previous word', () => {
    const { container, controller } = renderOverlay(wordsState());
    tapOverlay(container, window.innerWidth * 0.1);
    expect(controller.prevWord).toHaveBeenCalledTimes(1);
    expect(controller.skipBackward).not.toHaveBeenCalled();
    expect(controller.togglePlayPause).not.toHaveBeenCalled();
  });

  test('a tap in the middle still plays or pauses', () => {
    const { container, controller } = renderOverlay(wordsState());
    tapOverlay(container, window.innerWidth * 0.5);
    expect(controller.togglePlayPause).toHaveBeenCalledTimes(1);
    expect(controller.nextWord).not.toHaveBeenCalled();
    expect(controller.prevWord).not.toHaveBeenCalled();
  });
});

describe('RSVPOverlay — dictionary lookup (#4475)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const wordsState = () =>
    buildState({
      words: Array.from({ length: 10 }, (_, i) => ({
        text: `w${i}`,
        orpIndex: 0,
        pauseMultiplier: 1,
      })),
      currentIndex: 5,
      playing: true,
    });

  const mockSelection = (text: string, node: Node | null) => {
    const rect = { left: 20, top: 30, right: 60, bottom: 44, width: 40, height: 14 };
    const range = {
      getBoundingClientRect: () => rect,
      cloneRange() {
        return range;
      },
    };
    vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: text.length === 0,
      anchorNode: node,
      rangeCount: 1,
      toString: () => text,
      getRangeAt: () => range,
      removeAllRanges: vi.fn(),
    } as unknown as Selection);
  };

  test('the context panel is selectable', () => {
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    expect(panel.className).toContain('select-text');
  });

  test('selecting text in the context panel reveals a Look up action', () => {
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    expect(container.querySelector('[aria-label="Look up"]')).not.toBeNull();
  });

  // The theme mock is bg #fff, fg #111, accent #000. White on a green Focus
  // color reads at 2.3:1, so the pill takes the theme's text color there.
  test.each([
    ['Theme color', null, '#000', '#fff'],
    ['green Focus color', '3', '#22c55e', '#111111'],
  ])('the Look up pill text stays readable on the %s (#8709)', (_, focus, fill, text) => {
    if (focus) localStorage.setItem('readest_rsvp_orp_color', focus);
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    const pill = container.querySelector('[aria-label="Look up"]') as HTMLElement;
    localStorage.removeItem('readest_rsvp_orp_color');

    expect([pill.style.backgroundColor.toLowerCase(), pill.style.color.toLowerCase()]).toEqual([
      fill,
      text,
    ]);
  });

  test('tapping Look up pauses playback and opens the dictionary with the selected text', () => {
    const { container, controller } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    fireEvent.click(container.querySelector('[aria-label="Look up"]') as HTMLElement);

    expect(controller.pause).toHaveBeenCalled();
    // jsdom's default viewport is desktop-sized, so the anchored popup is used.
    const popup = container.querySelector('[data-testid="rsvp-dict-popup"]');
    expect(popup).not.toBeNull();
    expect(popup!.getAttribute('data-word')).toBe('serendipity');
  });

  test('saves the lookup to the vocabulary under the book (#789)', () => {
    const book = { lang: 'en', hash: 'b1', title: 'Dune', author: 'Herbert' };
    const { container } = renderOverlay(wordsState(), undefined, undefined, {
      vocabularyBook: book,
    });
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    fireEvent.click(container.querySelector('[aria-label="Look up"]') as HTMLElement);
    const popup = container.querySelector('[data-testid="rsvp-dict-popup"]')!;
    const capture = JSON.parse(popup.getAttribute('data-capture')!);
    expect(capture).toMatchObject({
      lang: 'en',
      occurrence: { sentence: 'serendipity', bookHash: 'b1', bookTitle: 'Dune' },
    });
  });

  test('clicking outside the popup dismisses it', () => {
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    fireEvent.click(container.querySelector('[aria-label="Look up"]') as HTMLElement);
    expect(container.querySelector('[data-testid="rsvp-dict-popup"]')).not.toBeNull();

    // The transparent full-screen catcher behind the popup dismisses on click.
    fireEvent.click(container.querySelector('.overlay') as HTMLElement);
    expect(container.querySelector('[data-testid="rsvp-dict-popup"]')).toBeNull();
  });

  test('uses the bottom sheet on small screens', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(420);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    fireEvent.click(container.querySelector('[aria-label="Look up"]') as HTMLElement);

    expect(container.querySelector('[data-testid="rsvp-dict-sheet"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="rsvp-dict-popup"]')).toBeNull();
  });

  // Android sends no touchend once a long press has selected a word: the page
  // gets touchcancel. The selection alone must bring up Look up.
  test('a selection made without a touchend reveals Look up', () => {
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent(document, new Event('selectionchange'));
    expect(container.querySelector('[aria-label="Look up"]')).not.toBeNull();
  });

  // A tap outside the panel (Play, the transport, Hide context) collapses the
  // selection without a touchend in the panel: the pill goes with it, and the
  // panel follows playback again.
  test('Look up goes when the selection leaves the panel', () => {
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent(document, new Event('selectionchange'));
    expect(container.querySelector('[aria-label="Look up"]')).not.toBeNull();
    mockSelection('', null);
    fireEvent(document, new Event('selectionchange'));
    expect(container.querySelector('[aria-label="Look up"]')).toBeNull();
  });

  // Hiding the context removes the selected text without a selectionchange.
  test('Hide context takes the pill and the Android menu suppression with it', () => {
    mockEnv.appService.isAndroidApp = true;
    try {
      const { container } = renderOverlay(wordsState());
      const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
      mockSelection('serendipity', panel);
      fireEvent(document, new Event('selectionchange'));
      expect(container.querySelector('[aria-label="Look up"]')).not.toBeNull();
      fireEvent.click(container.querySelector('[aria-label="Hide context"]') as HTMLElement);
      expect(container.querySelector('[aria-label="Look up"]')).toBeNull();
      expect(setSelectionSuppressed).toHaveBeenLastCalledWith({
        target: 'menu',
        suppressed: false,
      });
    } finally {
      mockEnv.appService.isAndroidApp = false;
      setSelectionSuppressed.mockClear();
      localStorage.clear();
    }
  });

  test('pressing Look up keeps the selection, so the tap reaches it', () => {
    const { container } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent(document, new Event('selectionchange'));
    const pill = container.querySelector('[aria-label="Look up"]') as HTMLElement;
    // fireEvent returns false when the default (collapsing the selection) is prevented.
    expect(fireEvent.mouseDown(pill)).toBe(false);
    fireEvent.click(pill);
    const popup = container.querySelector('[data-testid="rsvp-dict-popup"]');
    expect(popup?.getAttribute('data-word')).toBe('serendipity');
  });

  test("keeps Android's selection menu off a context selection, and only then", () => {
    mockEnv.appService.isAndroidApp = true;
    try {
      const { container, unmount } = renderOverlay(wordsState());
      const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
      mockSelection('serendipity', panel);
      fireEvent(document, new Event('selectionchange'));
      expect(setSelectionSuppressed).toHaveBeenLastCalledWith({ target: 'menu', suppressed: true });
      mockSelection('', null);
      fireEvent(document, new Event('selectionchange'));
      expect(setSelectionSuppressed).toHaveBeenLastCalledWith({
        target: 'menu',
        suppressed: false,
      });
      mockSelection('serendipity', panel);
      fireEvent(document, new Event('selectionchange'));
      unmount();
      expect(setSelectionSuppressed).toHaveBeenLastCalledWith({
        target: 'menu',
        suppressed: false,
      });
    } finally {
      mockEnv.appService.isAndroidApp = false;
      setSelectionSuppressed.mockClear();
    }
  });

  test('an active selection suppresses word-click seeking', () => {
    const { container, controller } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('w3 w4', panel);
    fireEvent.click(container.querySelector('[data-rsvp-word-index="3"]') as HTMLElement);
    expect(controller.seekToIndex).not.toHaveBeenCalled();
  });

  // The lookup UI renders inside the overlay, so React hands its touches to the
  // overlay's tap zones too (#8879).
  const tap = (el: Element, clientX: number) => {
    fireEvent.touchStart(el, { touches: [{ clientX, clientY: 300 }] });
    fireEvent.touchEnd(el, { changedTouches: [{ clientX, clientY: 300 }] });
  };

  test('a tap that closes the dictionary sheet leaves playback alone (#8879)', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(420);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
    const { container, controller } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    fireEvent.click(container.querySelector('[aria-label="Look up"]') as HTMLElement);
    tap(container.querySelector('[data-testid="rsvp-dict-sheet"]')!, 210);
    expect(controller.togglePlayPause).not.toHaveBeenCalled();
  });

  test('a tap that closes the dictionary popup leaves playback alone (#8879)', () => {
    const { container, controller } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent.mouseUp(panel);
    fireEvent.click(container.querySelector('[aria-label="Look up"]') as HTMLElement);
    tap(container.querySelector('.overlay')!, 512);
    tap(container.querySelector('[data-testid="rsvp-dict-popup"]')!, 512);
    expect(controller.togglePlayPause).not.toHaveBeenCalled();
  });

  test('tapping Look up near the edge does not step words (#8879)', () => {
    const { container, controller } = renderOverlay(wordsState());
    const panel = container.querySelector('[data-testid="rsvp-context-panel"]') as HTMLElement;
    mockSelection('serendipity', panel);
    fireEvent(document, new Event('selectionchange'));
    tap(container.querySelector('[aria-label="Look up"]')!, 40);
    expect(controller.prevWord).not.toHaveBeenCalled();
  });
});

describe('RSVPOverlay — playback control layout (#4585, regressed by #4589)', () => {
  afterEach(() => cleanup());

  // The audio (TTS) toggle and the settings gear must sit in the SAME flex row
  // as the transport buttons, flanking the centered play button in normal flow.
  // The earlier `absolute end-0` cluster overlaid them on top of the right end
  // of the transport, hiding the audio button behind "skip forward 15" on narrow
  // phones. Keeping all three as siblings of the play button is what prevents the
  // overlap, so assert the structure here (jsdom can't measure the overlap).
  test('audio toggle and settings flank the transport in the same flex row', () => {
    const state = buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container } = renderOverlay(state);

    const audioButton = container.querySelector('[aria-label="Play audio"]') as HTMLElement;
    const settingsButton = container.querySelector('[aria-label="Settings"]') as HTMLElement;
    const playButton = container.querySelector('[aria-label="Play"]') as HTMLElement;
    expect(audioButton).not.toBeNull();
    expect(settingsButton).not.toBeNull();
    expect(playButton).not.toBeNull();

    // All three share the play button's parent (the single flex row) — the audio
    // toggle and settings are not tucked into a separate absolute cluster.
    expect(audioButton.parentElement).toBe(playButton.parentElement);
    expect(settingsButton.parentElement).toBe(playButton.parentElement);
  });

  // On very narrow phones (< 350px) the row has no room for every control, so
  // the Faster/Slower speed buttons collapse to save space (speed is still
  // adjustable from the WPM dropdown). The core transport stays put.
  test('hides the Faster/Slower buttons below 350px to save space', () => {
    const state = buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container } = renderOverlay(state);

    const decrease = container.querySelector('[aria-label="Decrease speed"]') as HTMLElement;
    const increase = container.querySelector('[aria-label="Increase speed"]') as HTMLElement;
    const play = container.querySelector('[aria-label="Play"]') as HTMLElement;
    const audio = container.querySelector('[aria-label="Play audio"]') as HTMLElement;
    const settings = container.querySelector('[aria-label="Settings"]') as HTMLElement;

    expect(decrease.className).toContain('max-[350px]:hidden');
    expect(increase.className).toContain('max-[350px]:hidden');
    // Transport, audio toggle and settings must remain visible at any width.
    expect(play.className).not.toContain('max-[350px]:hidden');
    expect(audio.className).not.toContain('max-[350px]:hidden');
    expect(settings.className).not.toContain('max-[350px]:hidden');
  });

  // The previous fix relied on absolute positioning being gone; guard against it
  // sneaking back into the row that holds the transport controls.
  test('the playback control row is not absolutely positioned', () => {
    const state = buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
    });
    const { container } = renderOverlay(state);

    const playButton = container.querySelector('[aria-label="Play"]') as HTMLElement;
    const audioButton = container.querySelector('[aria-label="Play audio"]') as HTMLElement;
    expect(playButton.parentElement!.className).not.toContain('absolute');
    expect(audioButton.parentElement!.className).not.toContain('absolute');
  });
});

describe('RSVPOverlay — start delay setting (#4478)', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  const openSettings = (container: HTMLElement) => {
    fireEvent.click(container.querySelector('[aria-label="Settings"]') as HTMLElement);
  };

  test('changing the Start Delay select calls controller.setStartDelay', () => {
    const state = buildState({
      words: [{ text: 'a', orpIndex: 0, pauseMultiplier: 1 }],
      currentIndex: 0,
      startDelaySeconds: 3,
    });
    const { container, controller } = renderOverlay(state);
    openSettings(container);

    const select = container.querySelector(
      '[data-testid="rsvp-start-delay-select"]',
    ) as HTMLSelectElement;
    expect(select).not.toBeNull();
    fireEvent.change(select, { target: { value: '0' } });
    expect(controller.setStartDelay).toHaveBeenCalledWith(0);
  });

  test('the Resume Delay select shows Start Delay until set, and calls setResumeDelay (#8709)', () => {
    const state = buildState({
      words: [{ text: 'a', orpIndex: 0, pauseMultiplier: 1 }],
      currentIndex: 0,
      startDelaySeconds: 2,
    });
    const { container, controller } = renderOverlay(state);
    openSettings(container);

    const select = container.querySelector(
      '[data-testid="rsvp-resume-delay-select"]',
    ) as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.value).toBe('2');
    fireEvent.change(select, { target: { value: '0' } });
    expect(controller.setResumeDelay).toHaveBeenCalledWith(0);
  });
});

describe('RSVPOverlay — fine-grained WPM entry (#5820)', () => {
  afterEach(() => cleanup());

  const wordState = () =>
    buildState({
      words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
      currentIndex: 0,
      wpm: 300,
    });

  const openWpmDropdown = (container: HTMLElement) => {
    fireEvent.click(container.querySelector('[aria-label="Select reading speed"]') as HTMLElement);
    const dropdown = container.querySelector('[data-testid="rsvp-wpm-dropdown"]') as HTMLElement;
    const input = dropdown.querySelector('[aria-label="Words per minute"]') as HTMLInputElement;
    return { dropdown, input };
  };

  test('the dropdown offers a numeric field prefilled with the current speed', () => {
    const { container } = renderOverlay(wordState());
    const { input } = openWpmDropdown(container);

    expect(input).not.toBeNull();
    expect(input.value).toBe('300');
    // Digits-only soft keyboard on phones — the whole point of #5820.
    expect(input.inputMode).toBe('numeric');
  });

  test('typing an exact value and pressing Enter sets that speed', () => {
    const { container, controller } = renderOverlay(wordState());
    const { input } = openWpmDropdown(container);

    input.focus();
    fireEvent.change(input, { target: { value: '325' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(controller.setWpm).toHaveBeenCalledWith(325);
  });

  test('leaving the field commits the typed value', () => {
    const { container, controller } = renderOverlay(wordState());
    const { input } = openWpmDropdown(container);

    fireEvent.change(input, { target: { value: '380' } });
    fireEvent.blur(input);

    expect(controller.setWpm).toHaveBeenCalledWith(380);
  });

  test('Escape in the field discards the draft without committing', () => {
    const { container, controller } = renderOverlay(wordState());
    const { input } = openWpmDropdown(container);

    fireEvent.change(input, { target: { value: '999' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(input.value).toBe('300');
    expect(controller.setWpm).not.toHaveBeenCalled();
  });

  test('the fine +/- buttons nudge by 10 WPM rather than the 50 WPM coarse step', () => {
    const { container, controller } = renderOverlay(wordState());
    const { dropdown } = openWpmDropdown(container);

    fireEvent.click(dropdown.querySelector('[aria-label="Increase speed"]') as HTMLElement);
    expect(controller.setWpm).toHaveBeenLastCalledWith(310);
    fireEvent.click(dropdown.querySelector('[aria-label="Decrease speed"]') as HTMLElement);
    expect(controller.setWpm).toHaveBeenLastCalledWith(290);

    // The transport's coarse steppers were not what fired.
    expect(controller.increaseSpeed).not.toHaveBeenCalled();
    expect(controller.decreaseSpeed).not.toHaveBeenCalled();
  });

  // The overlay listens for its shortcuts on `document` in the capture phase,
  // which would otherwise steal arrows (speed), Space (play) and Escape (close
  // the whole session) from the caret while a speed is being typed.
  test('keys typed in the field never reach the RSVP shortcuts', () => {
    const { container, controller, onClose } = renderOverlay(wordState());
    const { input } = openWpmDropdown(container);

    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    fireEvent.keyDown(input, { key: ' ' });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(controller.decreaseSpeed).not.toHaveBeenCalled();
    expect(controller.increaseSpeed).not.toHaveBeenCalled();
    expect(controller.togglePlayPause).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('RSVPOverlay — accents follow the Focus color (#8709)', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  // The theme mock's primary is #000; Focus color 1 is red.
  const RED = '#ef4444';
  const THEME = '#000';
  const hex = (color: string) => color.toLowerCase();

  const renderWithFocusColor = (index: string | null) => {
    if (index !== null) localStorage.setItem('readest_rsvp_orp_color', index);
    const view = renderOverlay(
      buildState({
        words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
        currentIndex: 0,
        progress: 50,
      }),
    );
    const onCountdown = view.controller.addEventListener.mock.calls.find(
      ([type]) => type === 'rsvp-countdown-change',
    )![1] as EventListener;
    act(() => onCountdown(new CustomEvent('rsvp-countdown-change', { detail: 3 })));
    openSettings(view.container);
    return view;
  };
  const openSettings = (container: HTMLElement) => {
    fireEvent.click(container.querySelector('[aria-label="Settings"]') as HTMLElement);
  };

  const accents = (container: HTMLElement) => {
    const slider = container.querySelector('[role="slider"]') as HTMLElement;
    const [fill, thumb] = Array.from(slider.children) as HTMLElement[];
    const countdown = container.querySelector('.animate-pulse') as HTMLElement;
    const overlay = container.ownerDocument.querySelector(
      '[data-testid="rsvp-overlay"]',
    ) as HTMLElement;
    return {
      fill: hex(fill!.style.backgroundColor),
      thumb: hex(thumb!.style.backgroundColor),
      countdown: hex(countdown.style.color),
      menuHighlight: hex(overlay.style.getPropertyValue('--rsvp-accent')),
      themeSwatch: hex(
        (container.ownerDocument.querySelector('[aria-label="Theme color"]') as HTMLElement).style
          .backgroundColor,
      ),
    };
  };

  test('a picked Focus color colors the progress bar, countdown and menu highlights', () => {
    const { container } = renderWithFocusColor('1');

    expect(accents(container)).toEqual({
      fill: RED,
      thumb: RED,
      countdown: RED,
      menuHighlight: RED,
      themeSwatch: THEME,
    });
  });

  test('the Theme color Focus option keeps the theme accent', () => {
    const { container } = renderWithFocusColor(null);

    expect(accents(container)).toEqual({
      fill: THEME,
      thumb: THEME,
      countdown: THEME,
      menuHighlight: THEME,
      themeSwatch: THEME,
    });
  });
});
