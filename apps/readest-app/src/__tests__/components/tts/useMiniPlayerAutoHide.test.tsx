// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

// The hook reads only hoveredBookKey and paragraphBar off the reader store;
// mock the store so the test can drive toolbar and Paragraph Mode bar
// visibility without mounting the reader.
let hoveredBookKey: string | null = null;
let paragraphBar: { bookKey: string; height: number } | null = null;
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({ hoveredBookKey, paragraphBar })),
}));

const { useMiniPlayerAutoHide } = await import('@/app/reader/components/tts/useMiniPlayerAutoHide');

const BOOK = 'book-1';

const setHovered = (key: string | null) => {
  hoveredBookKey = key;
};

describe('useMiniPlayerAutoHide', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setHovered(null);
    paragraphBar = null;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows the full player when the session starts, then hides it after 5s', () => {
    const { result } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', true));
    expect(result.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
  });

  it('brings the full player back with the Paragraph Mode bar, then hides 5s after it', () => {
    // The paragraph bar is Paragraph Mode's toolbar: the reader toolbar never
    // shows over the overlay, so without this the card is gone for good.
    const { result, rerender } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', true));
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);

    paragraphBar = { bookKey: 'book-2', height: 80 };
    rerender();
    expect(result.current).toBe(false);

    paragraphBar = { bookKey: BOOK, height: 80 };
    rerender();
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(result.current).toBe(true);

    paragraphBar = null;
    rerender();
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
  });

  it('keeps the full player up while buffering, then hides 5s after audio starts', () => {
    // A cold GPU worker can take far longer than 5s for the first sentence: the
    // spinning play button must stay in sight until something is heard.
    let buffering = true;
    const { result, rerender } = renderHook(() =>
      useMiniPlayerAutoHide(BOOK, 'full', true, buffering),
    );
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(result.current).toBe(true);

    buffering = false;
    rerender();
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
  });

  it('leaves a hidden full player hidden through a brief stall between paragraphs', () => {
    let buffering = false;
    const { result, rerender } = renderHook(() =>
      useMiniPlayerAutoHide(BOOK, 'full', true, buffering),
    );
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);

    buffering = true;
    rerender();
    act(() => {
      vi.advanceTimersByTime(499);
    });
    buffering = false;
    rerender();
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current).toBe(false);
  });

  it('brings a hidden full player back once a stall lasts 500ms, then hides it 5s after audio resumes', () => {
    let buffering = false;
    const { result, rerender } = renderHook(() =>
      useMiniPlayerAutoHide(BOOK, 'full', true, buffering),
    );
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    buffering = true;
    rerender();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current).toBe(true);

    buffering = false;
    rerender();
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
  });

  it('keeps the full player up for as long as the toolbar is shown', () => {
    setHovered(BOOK);
    const { result } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', true));

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(true);
  });

  it('re-shows the full player when the toolbar comes back, and hides 5s after it clears', () => {
    const { result, rerender } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', true));

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);

    setHovered(BOOK);
    rerender();
    expect(result.current).toBe(true);

    setHovered('');
    rerender();
    expect(result.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);
  });

  it('restarts the countdown when the toolbar reappears mid-countdown', () => {
    const { result, rerender } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', true));

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    setHovered(BOOK);
    rerender();
    setHovered('');
    rerender();

    // The stale 1s remainder of the first countdown must not fire.
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
  });

  it('ignores another book taking the toolbar', () => {
    setHovered('book-2');
    const { result } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', true));

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);
  });

  it('holds the full player while the pointer is on the card, then lingers 5s after it leaves', () => {
    let pointerInside = false;
    const { result, rerender } = renderHook(() =>
      useMiniPlayerAutoHide(BOOK, 'full', true, false, pointerInside),
    );

    // Entering the card clears hoveredBookKey, but the pointer hold must cancel
    // the countdown that would otherwise hide it mid-interaction.
    pointerInside = true;
    rerender();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(true);

    pointerInside = false;
    rerender();
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
  });

  it('cancels a countdown already in flight when the pointer enters the card', () => {
    let pointerInside = false;
    const { result, rerender } = renderHook(() =>
      useMiniPlayerAutoHide(BOOK, 'full', true, false, pointerInside),
    );

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    // 1s into the 5s linger the pointer arrives: its stale remainder must not
    // fire while the transport buttons are being used.
    pointerInside = true;
    rerender();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current).toBe(true);

    pointerInside = false;
    rerender();
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
  });

  it('keeps the minimal player visible for the whole session', () => {
    const { result } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'minimal', true));

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(true);
  });

  it('re-shows a hidden full player when the style switches to minimal', () => {
    let style: 'full' | 'minimal' = 'full';
    const { result, rerender } = renderHook(() => useMiniPlayerAutoHide(BOOK, style, true));

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);

    style = 'minimal';
    rerender();
    expect(result.current).toBe(true);
  });

  // The caller outlives every session, so the countdown has to be armed by the
  // card appearing, not by the hook mounting.
  it('does not burn the countdown before the card is on screen', () => {
    let mounted = false;
    const { result, rerender } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', mounted));

    // Book open, no session: an hour later the next session must still start
    // from a visible card, even with the toolbar down the whole time.
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(result.current).toBe(true);

    mounted = true;
    rerender();
    expect(result.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);
  });

  it('hands back a visible card when the full player sheet closes', () => {
    let mounted = true;
    const { result, rerender } = renderHook(() => useMiniPlayerAutoHide(BOOK, 'full', mounted));

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);

    // Sheet opens over the card, then closes.
    mounted = false;
    rerender();
    mounted = true;
    rerender();
    expect(result.current).toBe(true);
  });
});
