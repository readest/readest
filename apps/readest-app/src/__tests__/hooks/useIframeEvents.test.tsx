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
  { x, y } = { x: 30 - deltaY, y: 40 },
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
      windowX: x,
      windowY: y,
    },
  });
  window.dispatchEvent(event);
}

const pinchRenderer = () =>
  Object.assign(document.createElement('div'), { pinchZoom: vi.fn(), pinchEnd: vi.fn() });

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
    zoom.getBookData.mockReturnValue({ isFixedLayout: true });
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
    expect(pinchZoom.mock.lastCall?.slice(1)).toEqual([{ x: 31, y: 40 }, false]);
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
    // From above 100% it stops there (#10244).
    [120, 100, 105],
    // A resized window can leave a fraction, which is no zoom to stop from.
    [120, 91, 100.4],
  ])('a ctrl+wheel notch of %i on a PDF commits zoom %i', (deltaY, zoomLevel, startZoom = 100) => {
    vi.useFakeTimers();
    zoom.getBookData.mockReturnValue({ isFixedLayout: true });
    zoom.getViewSettings.mockReturnValue({ zoomLevel: startZoom });
    zoom.getView.mockReturnValue({ renderer: pinchRenderer() });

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

  test.each([true, false])('glides through wheel notches and commits once, e-ink: %s', (eink) => {
    vi.useFakeTimers();
    const renderer = pinchRenderer();
    renderer.toggleAttribute('eink', eink);
    zoom.getBookData.mockReturnValue({ isFixedLayout: true });
    zoom.getViewSettings.mockReturnValue({ zoomLevel: 100 });
    zoom.getView.mockReturnValue({ renderer });

    function Wrapper() {
      useMouseEvent('pdf', vi.fn());
      return null;
    }

    render(<Wrapper />);
    for (let i = 0; i < 4; i++) {
      dispatchWheelMessage('pdf', -120, false, true);
      vi.advanceTimersByTime(250);
    }
    expect(renderer.pinchZoom.mock.calls.map((call) => call[2])).toEqual(Array(4).fill(!eink));
    expect(renderer.pinchEnd).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(renderer.pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
  });

  // The preview keeps the spot first under its point at that point, as
  // fixed-layout-pinch-at-fingers.browser tests, so where a spot goes follows
  // from the calls.
  test('keeps the spot under the pointer there when it moves between notches', () => {
    vi.useFakeTimers();
    const renderer = pinchRenderer();
    zoom.getBookData.mockReturnValue({ isFixedLayout: true });
    zoom.getViewSettings.mockReturnValue({ zoomLevel: 100 });
    zoom.getView.mockReturnValue({ renderer });

    function Wrapper() {
      useMouseEvent('pdf', vi.fn());
      return null;
    }

    render(<Wrapper />);
    dispatchWheelMessage('pdf', -120, false, true, { x: 100, y: 100 });
    vi.advanceTimersByTime(100);
    const pointer = { x: 300, y: 200 };
    dispatchWheelMessage('pdf', -120, false, true, pointer);
    const [[ratio1, point1], [ratio2, point2]] = renderer.pinchZoom.mock.calls as [
      [number, typeof pointer],
      [number, typeof pointer],
    ];
    // Where the spot under the pointer after the first notch is after the second
    for (const axis of ['x', 'y'] as const) {
      const spot = point2[axis] + (ratio2 / ratio1) * (pointer[axis] - point1[axis]);
      expect(spot).toBeCloseTo(pointer[axis]);
    }
    vi.runAllTimers();
    expect(renderer.pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
  });

  // No re-render follows a pinch that comes back to the zoom it started from,
  // so the renderer must not keep the preview's position for one.
  // A resize stores the renderer's unrounded scale, so the start can be a
  // fraction.
  test.each([
    150, 150.4,
  ])('a PDF pinch back to starting zoom %d ends without a commit', (startZoom) => {
    vi.useFakeTimers();
    const renderer = pinchRenderer();
    const { pinchZoom, pinchEnd } = renderer;
    zoom.getBookData.mockReturnValue({ isFixedLayout: true });
    zoom.getViewSettings.mockReturnValue({ zoomLevel: startZoom });
    zoom.getView.mockReturnValue({ renderer });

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
    ['MOBI', 100, 'zoom-out'],
  ])('ctrl+wheel on a %s zooms the book it was made on', (format, deltaY, event) => {
    zoom.getBookData.mockReturnValue({ book: { format }, isFixedLayout: false });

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
