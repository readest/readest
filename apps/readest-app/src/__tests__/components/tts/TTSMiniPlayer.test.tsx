// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? Object.entries(opts).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), key) : key,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { isMobile: false, hasSafeAreaInset: false },
  }),
}));

let resizeCallback: ResizeObserverCallback;
const disconnectObserver = vi.fn();

let viewSettingsOverride: Record<string, unknown> = {};
const readerState = {
  hoveredBookKey: '',
  bottomBarTab: '',
  setHoveredBookKey: vi.fn(),
  getViewSettings: () => ({
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_TTS_CONFIG,
    ...viewSettingsOverride,
  }),
};
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => readerState,
}));

const progressState: { sectionLabel: string | undefined } = { sectionLabel: 'Chapter 5' };
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => progressState,
}));

const getBookData = vi.fn();
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData })),
}));

import TTSMiniPlayer from '@/app/reader/components/tts/TTSMiniPlayer';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_TTS_CONFIG, DEFAULT_VIEW_CONFIG } from '@/services/constants';

const gridInsets = { top: 0, right: 0, bottom: 0, left: 0 };

const makeProps = (overrides: Record<string, unknown> = {}) => ({
  bookKey: 'b1',
  isPlaying: true,
  buffering: false,
  isEink: false,
  visible: true,
  hasTimeline: true,
  audioTransport: false,
  timeoutTimestamp: 0,
  chapterRemainingSec: null as number | null,
  gridInsets,
  onTogglePlay: vi.fn(),
  onBackward: vi.fn(),
  onForward: vi.fn(),
  onSeekRelative: vi.fn(),
  onStop: vi.fn(),
  onExpand: vi.fn(),
  onGetPlaybackInfo: vi
    .fn()
    .mockReturnValue({ position: 10, duration: 100, measuredFraction: 0.4 }),
  ...overrides,
});

describe('TTSMiniPlayer', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallback = callback;
        }
        observe = vi.fn();
        disconnect = disconnectObserver;
      },
    );
    viewSettingsOverride = {};
    readerState.hoveredBookKey = '';
    readerState.bottomBarTab = '';
    progressState.sectionLabel = 'Chapter 5';
    getBookData.mockReturnValue({ book: { title: 'Alice in Wonderland', coverImageUrl: null } });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  // #5310: the minimal card is down to one time. Elapsed is the half nobody
  // listens by, and carrying both got the pair chopped off at any UI font size
  // above 13px.
  test('minimal style shows only the remaining time, dropping elapsed, chapter, title and cover', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const { container } = render(<TTSMiniPlayer {...makeProps()} />);
    expect(screen.queryByText('Chapter 5')).toBeNull();
    expect(screen.queryByText('Alice in Wonderland')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByText(/0:10/)).toBeNull();
    expect(screen.getByText('-1:30')).toBeTruthy();
  });

  test('minimal style drops the seconds from the remaining time above an hour', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    // 2h01m30s left: the compact form keeps the row five columns wide.
    const info = { position: 100, duration: 7390, measuredFraction: 0.1 };
    render(<TTSMiniPlayer {...makeProps({ onGetPlaybackInfo: vi.fn().mockReturnValue(info) })} />);
    expect(screen.getByText('-2:01')).toBeTruthy();
  });

  test('full style keeps the elapsed and the long-form remaining time', () => {
    const info = { position: 100, duration: 7390, measuredFraction: 0.1 };
    render(<TTSMiniPlayer {...makeProps({ onGetPlaybackInfo: vi.fn().mockReturnValue(info) })} />);
    expect(screen.getByText('Chapter 5 · 0:01:40 · -2:01:30')).toBeTruthy();
  });

  test('minimal style stacks the sleep timer on a second line below the time', () => {
    vi.useFakeTimers();
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    render(<TTSMiniPlayer {...makeProps({ timeoutTimestamp: Date.now() + 90_000 })} />);
    const body = screen.getByLabelText('Open Read Aloud player');
    expect(body.className).toContain('flex-col');
    // Time row and timer chip are separate stacked children, so the timer
    // cannot squeeze the remaining time into truncation.
    const timer = screen.getByText(/^1:(2\d|30)$/);
    const remaining = screen.getByText('-1:30');
    expect(timer.parentElement).toBe(body);
    expect(remaining.parentElement).toBe(body);
    vi.useRealTimers();
  });

  test('minimal style centers the remaining time at full weight', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    render(<TTSMiniPlayer {...makeProps()} />);
    const body = screen.getByLabelText('Open Read Aloud player');
    expect(body.className).toContain('justify-center');
    const remaining = screen.getByText('-1:30');
    expect(remaining.className).toContain('font-medium');
    expect(remaining.className).not.toContain('text-base-content/60');
  });

  test('sentence and paragraph skips and play/pause drive the transport callbacks', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const props = makeProps();
    render(<TTSMiniPlayer {...props} />);
    fireEvent.click(screen.getByLabelText('Previous Sentence'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Sentence'));
    expect(props.onForward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Previous Paragraph'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Next Paragraph'));
    expect(props.onForward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Pause'));
    expect(props.onTogglePlay).toHaveBeenCalled();
    expect(screen.getByLabelText('Next Sentence').closest('[dir="ltr"]')).toBeTruthy();
    expect(screen.getByLabelText('Next Paragraph').closest('[dir="ltr"]')).toBeTruthy();
  });

  test('a recorded narration skip interval replaces only the paragraph steps', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const props = makeProps({ skipInterval: 3 });
    render(<TTSMiniPlayer {...props} />);
    expect(screen.queryByLabelText('Previous Paragraph')).toBeNull();
    fireEvent.click(screen.getByLabelText('Back 3 Seconds'));
    fireEvent.click(screen.getByLabelText('Forward 3 Seconds'));
    expect(props.onSeekRelative.mock.calls).toEqual([[-3], [3]]);
    fireEvent.click(screen.getByLabelText('Previous Sentence'));
    fireEvent.click(screen.getByLabelText('Next Sentence'));
    expect(props.onBackward).toHaveBeenCalledExactlyOnceWith(true);
    expect(props.onForward).toHaveBeenCalledExactlyOnceWith(true);
  });

  test('a paired audiobook seeks and skips chapters from the same four transport slots', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const props = makeProps({ audioTransport: true });
    render(<TTSMiniPlayer {...props} />);
    for (const label of [
      'Previous Paragraph',
      'Previous Sentence',
      'Next Sentence',
      'Next Paragraph',
    ]) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    fireEvent.click(screen.getByLabelText('Previous Chapter'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Back 15 Seconds'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Forward 30 Seconds'));
    expect(props.onForward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Chapter'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('a PDF moves by page with its large step', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const props = makeProps({ stepsByPage: true });
    render(<TTSMiniPlayer {...props} />);
    expect(screen.queryByLabelText('Next Paragraph')).toBeNull();
    fireEvent.click(screen.getByLabelText('Previous Page'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Next Page'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('full style turns its sentence pair into time skips for a paired audiobook', () => {
    const props = makeProps({ audioTransport: true });
    render(<TTSMiniPlayer {...props} />);
    expect(screen.queryByLabelText('Previous Sentence')).toBeNull();
    fireEvent.click(screen.getByLabelText('Back 15 Seconds'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Forward 30 Seconds'));
    expect(props.onForward).toHaveBeenCalledWith(true);
  });

  test('play and pause glyphs share a size so toggling does not shift the row', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const { rerender } = render(<TTSMiniPlayer {...makeProps({ isPlaying: true })} />);
    const pauseWidth = screen.getByLabelText('Pause').querySelector('svg')?.getAttribute('width');
    rerender(<TTSMiniPlayer {...makeProps({ isPlaying: false })} />);
    const playWidth = screen.getByLabelText('Play').querySelector('svg')?.getAttribute('width');
    expect(pauseWidth).toBeTruthy();
    expect(playWidth).toBe(pauseWidth);
  });

  test('stop button stops without expanding', () => {
    const props = makeProps();
    render(<TTSMiniPlayer {...props} />);
    fireEvent.click(screen.getByLabelText('Stop reading aloud'));
    expect(props.onStop).toHaveBeenCalled();
    expect(props.onExpand).not.toHaveBeenCalled();
  });

  // #5310: an accidental hit on a sixth crowded glyph ends the session, and
  // stopping already lives on the toolbar TTS button that started it.
  test('minimal style has no stop button, leaving five transport glyphs', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    render(<TTSMiniPlayer {...makeProps()} />);
    expect(screen.queryByLabelText('Stop reading aloud')).toBeNull();
    const row = screen.getByLabelText('Next Sentence').closest('[dir="ltr"]');
    // The settings glyph plus five transport glyphs; stop is not among them.
    expect(row?.querySelectorAll('button')).toHaveLength(6);
  });

  // The transport halves, not the time, take the row's slack -- otherwise the
  // glyphs stay crammed against the edges while the sides sit empty (#5310).
  test('minimal style spreads each transport half across its side', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    render(<TTSMiniPlayer {...makeProps()} />);
    const left = screen.getByLabelText('Previous Sentence').parentElement;
    const right = screen.getByLabelText('Next Sentence').parentElement;
    expect(left?.className).toContain('justify-between');
    expect(right?.className).toContain('justify-between');
  });

  // #5636: the card reads as a symmetric transport. The play glyph sits in the
  // exact middle of the card so it doubles as a halfway mark against the
  // progress line on the bottom edge, and the remaining time moves to the far
  // right where it hangs over the un-played part of that line.
  test('minimal style centers the play button and puts the time on the right', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    render(<TTSMiniPlayer {...makeProps()} />);
    const play = screen.getByLabelText('Pause');
    const row = play.parentElement;
    // All seven items sit in one between-spread row, mirrored widths about the
    // middle: the equal gaps are what land the play glyph on the midpoint.
    expect(row?.className).toContain('justify-between');
    expect(row?.children).toHaveLength(7);
    const items = Array.from(row?.children ?? []);
    expect(items[0]).toBe(screen.getByLabelText('Playback settings'));
    expect(items[1]).toBe(screen.getByLabelText('Previous Paragraph'));
    expect(items[2]).toBe(screen.getByLabelText('Previous Sentence'));
    expect(items[3]).toBe(play);
    expect(items[4]).toBe(screen.getByLabelText('Next Sentence'));
    expect(items[5]).toBe(screen.getByLabelText('Next Paragraph'));
    // The time box ends the row, mirroring the settings glyph that starts it.
    expect(items[6]).toBe(screen.getByLabelText('Open Read Aloud player'));
  });

  test('minimal style shows a bare countdown when there is no playback timeline', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    render(
      <TTSMiniPlayer
        {...makeProps({
          hasTimeline: false,
          chapterRemainingSec: 300,
          onGetPlaybackInfo: vi.fn().mockReturnValue(null),
        })}
      />,
    );
    // The wordy full-style phrasing does not fit the one slot the minimal card
    // has, and the sign keeps it reading as the same quantity as the timeline
    // case rather than a different one.
    expect(screen.queryByText(/left in chapter/)).toBeNull();
    expect(screen.getByText('-5:00')).toBeTruthy();
  });

  test('tapping the body expands the player sheet', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const props = makeProps();
    render(<TTSMiniPlayer {...props} />);
    fireEvent.click(screen.getByLabelText('Open Read Aloud player'));
    expect(props.onExpand).toHaveBeenCalled();
  });

  test('the settings affordance shows the speed and opens the full player', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const props = makeProps();
    render(<TTSMiniPlayer {...props} />);
    const btn = screen.getByLabelText('Playback settings');
    expect(btn.textContent).toBe('1.3×'); // DEFAULT_VIEW_CONFIG ttsRate
    fireEvent.click(btn);
    expect(props.onExpand).toHaveBeenCalled();
  });

  // #8498: saving a highlight from the minimal card took opening the sheet,
  // tapping its Highlight tile and closing it again.
  test('minimal style puts Highlight in the settings glyph slot when a passage can be highlighted', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const onHighlight = vi.fn();
    const props = makeProps({ onHighlight });
    render(<TTSMiniPlayer {...props} />);
    expect(screen.queryByLabelText('Playback settings')).toBeNull();
    const play = screen.getByLabelText('Pause');
    const items = Array.from(play.parentElement?.children ?? []);
    // Same slot, same box: the row keeps seven items and its mirrored ends.
    expect(items).toHaveLength(7);
    const highlight = screen.getByLabelText('Highlight');
    expect(items[0]).toBe(highlight);
    expect(highlight.className).toContain('w-14');
    fireEvent.click(highlight);
    expect(onHighlight).toHaveBeenCalledOnce();
    expect(props.onExpand).not.toHaveBeenCalled();
  });

  test('full style has no Highlight button', () => {
    render(<TTSMiniPlayer {...makeProps({ onHighlight: vi.fn() })} />);
    expect(screen.queryByLabelText('Highlight')).toBeNull();
  });

  // With the settings glyph gone, the time box is the one way into the sheet.
  // Before the playback info is ready it has no time to show.
  test('the time box shows an expand chevron while it has no time, once Highlight replaced settings', () => {
    viewSettingsOverride = { ttsPlayerStyle: 'minimal' };
    const blank = {
      hasTimeline: false,
      chapterRemainingSec: null,
      onGetPlaybackInfo: vi.fn().mockReturnValue(null),
    };
    const { rerender } = render(
      <TTSMiniPlayer {...makeProps({ ...blank, onHighlight: vi.fn() })} />,
    );
    const box = screen.getByLabelText('Open Read Aloud player');
    expect(box.textContent).toBe('');
    expect(box.querySelectorAll('svg')).toHaveLength(1);

    // A time to show: the box is the time alone, as before.
    rerender(<TTSMiniPlayer {...makeProps({ onHighlight: vi.fn() })} />);
    expect(screen.getByLabelText('Open Read Aloud player').querySelector('svg')).toBeNull();

    // The settings glyph still there: the blank box is unchanged.
    rerender(<TTSMiniPlayer {...makeProps(blank)} />);
    expect(screen.getByLabelText('Open Read Aloud player').querySelector('svg')).toBeNull();
  });

  test('rides above the bottom bar while it is up for this book', () => {
    readerState.hoveredBookKey = 'b1';
    render(<TTSMiniPlayer {...makeProps()} />);
    const card = screen.getByRole('status');
    // Desktop footer bar (52px) + 8px gap; the card stays interactive.
    expect(card.style.bottom).toBe('60px');
    expect(card.className).not.toContain('pointer-events-none');
  });

  test.each([
    { initialTab: '', cellTop: 0 },
    { initialTab: 'progress', cellTop: 0 },
    { initialTab: 'progress', cellTop: 100 },
  ])('stacks above sliding chrome ($initialTab, cell top $cellTop), then follows folding and resizing', ({
    initialTab,
    cellTop,
  }) => {
    readerState.bottomBarTab = initialTab;
    readerState.hoveredBookKey = 'b1';
    const cell = document.createElement('div');
    cell.id = 'gridcell-b1';
    const footer = document.createElement('div');
    footer.className = 'footer-bar';
    footer.style.translate = '0 100%';
    const panel = document.createElement('div');
    panel.className = 'footerbar-progress-mobile';
    panel.style.translate = '0 100%';
    footer.appendChild(panel);
    cell.appendChild(footer);
    document.body.appendChild(cell);
    cell.getBoundingClientRect = () =>
      ({ bottom: cellTop + 800, top: cellTop, height: 800 }) as DOMRect;
    Object.defineProperty(footer, 'offsetParent', { value: cellTop ? cell : null });
    // Fixed footer: offsetTop ignores its own slide. Its 84px height includes
    // the Android system navigation inset rather than the assumed 64px.
    Object.defineProperty(footer, 'offsetTop', { value: 716 });
    footer.getBoundingClientRect = () => ({ top: 800, height: 84 }) as DOMRect;
    let panelHeight = 200;
    Object.defineProperty(panel, 'offsetTop', { get: () => -panelHeight });
    panel.getBoundingClientRect = () => ({ top: 800, height: panelHeight }) as DOMRect;
    try {
      const { rerender, unmount } = render(<TTSMiniPlayer {...makeProps()} />);
      expect(screen.getByRole('status').style.bottom).toBe(initialTab ? '292px' : '92px');
      readerState.bottomBarTab = 'progress';
      rerender(<TTSMiniPlayer {...makeProps()} />);
      expect(screen.getByRole('status').style.bottom).toBe('292px');

      // Content/font-size changes can resize the open panel without a tab change.
      panelHeight = 240;
      act(() => resizeCallback([], {} as ResizeObserver));
      expect(screen.getByRole('status').style.bottom).toBe('332px');

      readerState.bottomBarTab = '';
      rerender(<TTSMiniPlayer {...makeProps()} />);
      expect(screen.getByRole('status').style.bottom).toBe('92px');
      readerState.hoveredBookKey = '';
      rerender(<TTSMiniPlayer {...makeProps()} />);
      expect(screen.getByRole('status').style.bottom).toBe(
        `${DEFAULT_BOOK_LAYOUT.marginBottomPx}px`,
      );
      unmount();
      expect(disconnectObserver).toHaveBeenCalled();
    } finally {
      cell.remove();
    }
  });

  test('rests above the footer info band once the bar is dismissed', () => {
    render(<TTSMiniPlayer {...makeProps()} />);
    expect(screen.getByRole('status').style.bottom).toBe(`${DEFAULT_BOOK_LAYOUT.marginBottomPx}px`);
  });

  test('rests at the bottom of a scrolled PDF, which hides the footer info', () => {
    viewSettingsOverride = { scrolled: true };
    getBookData.mockReturnValue({ book: { title: 'Manual' }, isFixedLayout: true });
    render(<TTSMiniPlayer {...makeProps()} />);
    expect(screen.getByRole('status').style.bottom).toBe('16px');
  });

  // The full card fades out with the reader chrome (#5310); it stays mounted so
  // the opacity transition can run, hence the pointer-events lockout.
  test('fades out and stops taking taps once hidden', () => {
    render(<TTSMiniPlayer {...makeProps({ visible: false })} />);
    const card = screen.getByRole('status');
    expect(card.className).toContain('opacity-0');
    expect(card.className).toContain('pointer-events-none');
    expect(card.className).not.toContain('opacity-100');
  });

  test('without a timeline shows the estimated chapter remaining instead', () => {
    render(
      <TTSMiniPlayer
        {...makeProps({
          hasTimeline: false,
          chapterRemainingSec: 300,
          onGetPlaybackInfo: vi.fn().mockReturnValue(null),
        })}
      />,
    );
    expect(screen.getByText(/5:00 left in chapter/)).toBeTruthy();
    expect(screen.queryByText(/-1:30/)).toBeNull();
  });

  test('shows a countdown chip while a sleep timer is armed', () => {
    vi.useFakeTimers();
    render(<TTSMiniPlayer {...makeProps({ timeoutTimestamp: Date.now() + 90_000 })} />);
    expect(screen.getByText(/^1:(2\d|30)$/)).toBeTruthy();
    vi.useRealTimers();
  });

  // Player Style 'full': the pre-#5162 card (0.11.18) with book cover, book
  // title, chapter + timestamps line, and the sentence-only transport.
  test('full style is the default and shows cover, book title, chapter and timestamps', () => {
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const { container } = render(<TTSMiniPlayer {...makeProps()} />);
    expect(screen.getByText('Alice in Wonderland')).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:cover');
    expect(screen.getByText('Chapter 5 · 0:10 · -1:30')).toBeTruthy();
  });

  test('full style keeps the sentence-only transport without minimal chrome', () => {
    const props = makeProps();
    render(<TTSMiniPlayer {...props} />);
    fireEvent.click(screen.getByLabelText('Previous Sentence'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Sentence'));
    expect(props.onForward).toHaveBeenCalledWith(true);
    expect(screen.queryByLabelText('Previous Paragraph')).toBeNull();
    expect(screen.queryByLabelText('Next Paragraph')).toBeNull();
    expect(screen.queryByLabelText('Playback settings')).toBeNull();
  });

  test('full style expands the sheet from the book info area', () => {
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const props = makeProps();
    render(<TTSMiniPlayer {...props} />);
    fireEvent.click(screen.getByLabelText('Open Read Aloud player'));
    expect(props.onExpand).toHaveBeenCalled();
  });

  test('rings the play button while the engine has no audio out yet', () => {
    const { rerender } = render(<TTSMiniPlayer {...makeProps()} />);
    expect(screen.getByLabelText('Pause').getAttribute('aria-busy')).toBe('false');

    rerender(<TTSMiniPlayer {...makeProps({ buffering: true })} />);
    const busy = screen.getByLabelText('Pause');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.querySelector('svg circle')).toBeTruthy();
  });

  test('reports a pointer entering and leaving the card', () => {
    const onPointerHoverChange = vi.fn();
    render(<TTSMiniPlayer {...makeProps({ onPointerHoverChange })} />);
    const card = screen.getByRole('status');

    fireEvent.pointerEnter(card);
    expect(onPointerHoverChange).toHaveBeenLastCalledWith(true);
    fireEvent.pointerLeave(card);
    expect(onPointerHoverChange).toHaveBeenLastCalledWith(false);
  });

  test('does not hold the card on the mouse events a touch tap emulates', () => {
    // A tap on a touchscreen desktop fires a compatibility mouseenter with no
    // mouseleave after it, so a hold keyed on mouse events never lets go.
    const onPointerHoverChange = vi.fn();
    render(<TTSMiniPlayer {...makeProps({ onPointerHoverChange })} />);

    fireEvent.mouseEnter(screen.getByRole('status'));
    expect(readerState.setHoveredBookKey).toHaveBeenCalledWith('');
    expect(onPointerHoverChange).not.toHaveBeenCalled();
  });
});
