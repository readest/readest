// @vitest-environment happy-dom
import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

const zoom = vi.hoisted(() => ({
  getView: vi.fn(),
  getViewSettings: vi.fn(),
  getBookData: vi.fn(),
}));

vi.mock('@/store/readerStore', () => {
  return {
    useReaderStore: () => ({ hoveredBookKey: null, ...zoom }),
  };
});

vi.mock('@/store/bookDataStore', () => {
  return {
    useBookDataStore: (select: (state: typeof zoom) => unknown) => select(zoom),
  };
});

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: vi.fn() },
}));

import { useMouseEvent } from '@/app/reader/hooks/useIframeEvents';
import { eventDispatcher } from '@/utils/event';

function dispatchWheelMessage(
  bookKey: string,
  deltaY = 100,
  nativeScrollY = false,
  ctrlKey = false,
) {
  // useMouseEvent listens on `message`, not `window.postMessage` directly,
  // so we dispatch a MessageEvent manually for synchronous delivery.
  const event = new MessageEvent('message', {
    data: {
      bookKey,
      type: 'iframe-wheel',
      deltaY,
      deltaX: 0,
      deltaMode: 0,
      ctrlKey,
      nativeScrollY,
    },
  });
  window.dispatchEvent(event);
}

describe('useMouseEvent wheel handling', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  test('wheel flip dispatches to the latest handlePageFlip after re-render', () => {
    const fn1 = vi.fn();
    const fn2 = vi.fn();

    function Wrapper({ handler }: { handler: (msg: MessageEvent) => void }) {
      // useMouseEvent has the 2nd parameter typed as a union including
      // React.MouseEvent — we cast through unknown to satisfy the typecheck
      // for this focused unit test.
      useMouseEvent('book-1', handler as unknown as Parameters<typeof useMouseEvent>[1]);
      return null;
    }

    const { rerender } = render(<Wrapper handler={fn1} />);
    // Re-render with a new handler reference. The wheel flip path should
    // pick up the latest one rather than holding onto fn1 forever.
    rerender(<Wrapper handler={fn2} />);

    dispatchWheelMessage('book-1');

    expect(fn1).not.toHaveBeenCalled();
    expect(fn2).toHaveBeenCalledTimes(1);
  });

  // WKWebView reports a trackpad pinch as ctrl+wheel with deltaY = -100 times
  // the gesture's magnification, and Preview (PDFKit) multiplies its scale by
  // 1 + magnification per event (#8359): twenty 0.01 steps take PDFKit from
  // any zoom to 1.2202 times it.
  test.each([
    100, 150, 240,
  ])('a PDF pinch from zoom %i scales as Preview does and commits once', (startZoom) => {
    vi.useFakeTimers();
    const pinchZoom = vi.fn();
    const pinchEnd = vi.fn();
    zoom.getBookData.mockReturnValue({ book: { format: 'PDF' } });
    zoom.getViewSettings.mockReturnValue({ zoomLevel: startZoom });
    zoom.getView.mockReturnValue({ renderer: { pinchZoom, pinchEnd } });

    function Wrapper() {
      useMouseEvent('pdf', vi.fn());
      return null;
    }

    render(<Wrapper />);
    for (let i = 0; i < 20; i++) {
      dispatchWheelMessage('pdf', -1, false, true);
      vi.advanceTimersByTime(16);
    }
    expect(pinchZoom).toHaveBeenCalledTimes(20);
    expect(pinchZoom.mock.lastCall?.[0]).toBeCloseTo(1.2202, 2);
    expect(pinchEnd).not.toHaveBeenCalled();
    expect(eventDispatcher.dispatch).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
    expect(eventDispatcher.dispatch).toHaveBeenCalledExactlyOnceWith('pinch-zoom', {
      bookKey: 'pdf',
      zoomLevel: Math.round(startZoom * Math.exp(0.2)),
    });
  });

  // A Ctrl+wheel mouse notch takes the same path, at 40 per line in WKWebView
  // and about 100-120 in Chromium; it stays one 10% step instead of a jump.
  test.each([
    [-40, 111],
    [-120, 111],
    [120, 90],
  ])('a ctrl+wheel notch of %i on a PDF at zoom 100 commits zoom %i', (deltaY, zoomLevel) => {
    vi.useFakeTimers();
    zoom.getBookData.mockReturnValue({ book: { format: 'PDF' } });
    zoom.getViewSettings.mockReturnValue({ zoomLevel: 100 });
    zoom.getView.mockReturnValue({ renderer: { pinchZoom: vi.fn(), pinchEnd: vi.fn() } });

    function Wrapper() {
      useMouseEvent('pdf', vi.fn());
      return null;
    }

    render(<Wrapper />);
    dispatchWheelMessage('pdf', deltaY, false, true);
    vi.runAllTimers();
    expect(eventDispatcher.dispatch).toHaveBeenCalledExactlyOnceWith('pinch-zoom', {
      bookKey: 'pdf',
      zoomLevel,
    });
  });

  // No re-render follows a pinch that comes back to the zoom it started from,
  // so the renderer must not keep the preview's position for one.
  // A resize stores the renderer's unrounded scale, so the start can be a
  // fraction.
  test.each([
    150, 150.4,
  ])('a PDF pinch back to starting zoom %d ends without a commit', (startZoom) => {
    vi.useFakeTimers();
    const pinchZoom = vi.fn();
    const pinchEnd = vi.fn();
    zoom.getBookData.mockReturnValue({ book: { format: 'PDF' } });
    zoom.getViewSettings.mockReturnValue({ zoomLevel: startZoom });
    zoom.getView.mockReturnValue({ renderer: { pinchZoom, pinchEnd } });

    function Wrapper() {
      useMouseEvent('pdf', vi.fn());
      return null;
    }

    render(<Wrapper />);
    dispatchWheelMessage('pdf', -100, false, true);
    dispatchWheelMessage('pdf', 100, false, true);
    vi.runAllTimers();
    expect(pinchZoom.mock.calls[1]?.[0]).toBeCloseTo(1);
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(false);
    expect(eventDispatcher.dispatch).not.toHaveBeenCalled();
  });

  // In Parallel Read the sidebar can show the other book (#8213).
  test.each([
    ['EPUB', -100, 'zoom-in'],
    ['CBZ', 100, 'zoom-out'],
  ])('ctrl+wheel on a %s zooms the book it was made on', (format, deltaY, event) => {
    zoom.getBookData.mockReturnValue({ book: { format } });

    function Wrapper() {
      useMouseEvent('book-2', vi.fn());
      return null;
    }

    render(<Wrapper />);
    dispatchWheelMessage('book-2', deltaY, false, true);
    expect(eventDispatcher.dispatch).toHaveBeenCalledExactlyOnceWith(event, {
      bookKey: 'book-2',
      factor: 1,
    });
  });

  test('a single deliberate wheel notch flips exactly one page', () => {
    const handler = vi.fn();

    function Wrapper() {
      useMouseEvent('book-1', handler as unknown as Parameters<typeof useMouseEvent>[1]);
      return null;
    }

    render(<Wrapper />);
    dispatchWheelMessage('book-1', 120);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('tiny low-magnitude wheel events below the threshold do not flip', () => {
    const handler = vi.fn();

    function Wrapper() {
      useMouseEvent('book-1', handler as unknown as Parameters<typeof useMouseEvent>[1]);
      return null;
    }

    render(<Wrapper />);
    // A Magic Mouse light brush emits a flurry of tiny deltas; on their own
    // they must not turn a page.
    dispatchWheelMessage('book-1', 3);
    dispatchWheelMessage('book-1', 4);

    expect(handler).not.toHaveBeenCalled();
  });

  test('a wheel the page scrolls natively does not flip (#6552)', () => {
    const handler = vi.fn();

    function Wrapper() {
      useMouseEvent('book-1', handler as unknown as Parameters<typeof useMouseEvent>[1]);
      return null;
    }

    render(<Wrapper />);
    dispatchWheelMessage('book-1', 120, true);

    expect(handler).not.toHaveBeenCalled();
  });

  test('a gesture that scrolled the page to its edge does not flip on reaching it (#6552)', () => {
    const handler = vi.fn();

    function Wrapper() {
      useMouseEvent('book-1', handler as unknown as Parameters<typeof useMouseEvent>[1]);
      return null;
    }

    render(<Wrapper />);
    // The first tick scrolls the page to its bottom; the rest of the same
    // gesture (or trackpad momentum) lands at the edge and must not turn it.
    dispatchWheelMessage('book-1', 120, true);
    dispatchWheelMessage('book-1', 120);
    dispatchWheelMessage('book-1', 120);

    expect(handler).not.toHaveBeenCalled();
  });
});
