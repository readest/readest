// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

// Shared mock state so each test can configure the stores/renderer and inspect
// the calls the hook makes back into them.
const mocks = vi.hoisted(() => {
  return {
    hoveredBookKey: null as string | null,
    setHoveredBookKey: vi.fn(),
    getViewSettings: vi.fn(),
    getView: vi.fn(),
    getBookData: vi.fn(),
    dispatch: vi.fn(),
    onNativePinch: null as (() => boolean) | null,
  };
});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: mocks.hoveredBookKey,
    setHoveredBookKey: mocks.setHoveredBookKey,
    getViewSettings: mocks.getViewSettings,
    getView: mocks.getView,
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: mocks.getBookData })),
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    dispatch: mocks.dispatch,
    onSync: (_: string, callback: () => boolean) => (mocks.onNativePinch = callback),
    offSync: vi.fn(),
  },
}));

import { useTouchEvent } from '@/app/reader/hooks/useIframeEvents';
import {
  beginLayeredTurnTouch,
  cancelLayeredTurnTouch,
  endLayeredTurnTouch,
  handleClickCapture,
  isLayeredTurnTouchActive,
  setLayeredTurnTouchClaimed,
} from '@/app/reader/utils/iframeEventHandlers';
import {
  registerTouchInterceptor,
  setLayeredTurnGestureActive,
  type TouchDetail,
} from '@/app/reader/hooks/useTouchInterceptor';

type Touch = {
  identifier: number;
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
};
const touch = (screenX: number, screenY: number, identifier = 0): Touch => ({
  identifier,
  clientX: screenX,
  clientY: screenY,
  screenX,
  screenY,
});
// A touch forwarded from a page, in a window whose top left is at (0, -50) of it
const pageTouch = (screenX: number, screenY: number) => ({
  ...touch(screenX, screenY),
  clientX: screenX - 1000,
  windowX: screenX,
  windowY: screenY - 50,
});
const touchEvent = (touches: Touch[], timeStamp = 0, changedTouches: Touch[] = touches) => ({
  timeStamp,
  targetTouches: touches,
  changedTouches,
});
const directTouchEvent = (touches: Touch[], timeStamp = 0, changedTouches: Touch[] = touches) => ({
  ...touchEvent(touches, timeStamp, changedTouches),
  preventDefault: vi.fn(),
});
const postFromPage = (type: string, touches: Touch[], timeStamp: number) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { type, bookKey: 'book-1', ...touchEvent(touches, timeStamp) },
    }),
  );

type Handlers = ReturnType<typeof useTouchEvent>;

const renderTouchHook = () => {
  const ref: { current: Handlers | null } = { current: null };
  function Wrapper() {
    ref.current = useTouchEvent('book-1');
    return null;
  }
  render(<Wrapper />);
  return ref as { current: Handlers };
};

describe('useTouchEvent pinch vs two-finger scroll', () => {
  let pinchZoom: ReturnType<typeof vi.fn>;
  let pinchEnd: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setLayeredTurnGestureActive('book-1', false);
    cancelLayeredTurnTouch('book-1');
    pinchZoom = vi.fn();
    pinchEnd = vi.fn();
    mocks.hoveredBookKey = null;
    mocks.getBookData.mockReturnValue({ isFixedLayout: true });
    mocks.getViewSettings.mockReturnValue({ zoomLevel: 100, scrolled: true, vertical: false });
    mocks.getView.mockReturnValue({ renderer: { pinchZoom, pinchEnd } });
  });

  afterEach(() => {
    setLayeredTurnGestureActive('book-1', false);
    cancelLayeredTurnTouch('book-1');
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  test('two fingers moving in the same direction (scroll) do not zoom', () => {
    const h = renderTouchHook();
    // Two fingers land ~100px apart.
    h.current.onTouchStart(touchEvent([touch(100, 300), touch(200, 300)], 0));
    // Both fingers travel ~80px upward. Human scroll is not perfectly parallel,
    // so the finger spacing drifts from 100px to 120px — enough that a naive
    // ratio (currentDist/initialDist = 1.2) would zoom to 120%.
    h.current.onTouchMove(touchEvent([touch(95, 220), touch(215, 220)], 16));
    h.current.onTouchEnd(touchEvent([], 32));

    expect(pinchZoom).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalledWith('pinch-zoom', expect.anything());
  });

  test('two fingers moving in opposite directions (pinch) zoom in', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300)], 0));
    // Spread apart: midpoint stays fixed, separation grows 100 -> 160 -> 200.
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300)], 16));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300)], 32));
    h.current.onTouchEnd(touchEvent([], 48));

    expect(pinchZoom).toHaveBeenCalled();
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
    const dispatched = mocks.dispatch.mock.calls.find((c) => c[0] === 'pinch-zoom');
    expect(dispatched).toBeTruthy();
    // Zoomed in beyond the starting 100%.
    expect(dispatched![1].zoomLevel).toBeGreaterThan(100);
  });

  // In Parallel Read the sidebar can show the other book (#8213).
  test('a pinch commits its zoom to the book it was made on', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300)], 0));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300)], 16));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300)], 32));
    h.current.onTouchEnd(touchEvent([], 48));

    expect(mocks.dispatch).toHaveBeenCalledWith('pinch-zoom', {
      bookKey: 'book-1',
      zoomLevel: 125,
    });
  });

  test('clamps the live pinch preview to the maximum zoom level', () => {
    const h = renderTouchHook();
    // 100px apart at 100% zoom.
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300)], 0));
    // First move confirms the pinch and re-baselines separation to 160px.
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300)], 16));
    // Then spread to 1440px — a raw 9x ratio, well past the 500% cap.
    h.current.onTouchMove(touchEvent([touch(-520, 300), touch(920, 300)], 32));
    h.current.onTouchEnd(touchEvent([], 48));

    // Every preview frame stays at or below the cap (500 / 100 = 5x).
    for (const call of pinchZoom.mock.calls) {
      expect(call[0]).toBeLessThanOrEqual(5);
    }
    expect(pinchZoom.mock.calls.at(-1)![0]).toBeCloseTo(5);
    const dispatched = mocks.dispatch.mock.calls.find((c) => c[0] === 'pinch-zoom');
    expect(dispatched![1].zoomLevel).toBe(500);
  });

  // #10244
  test.each([
    [160, 100],
    [100, 50],
  ])('a pinch all the way out from zoom %i stops at %i', (startZoom, zoomLevel) => {
    mocks.getViewSettings.mockReturnValue({ zoomLevel: startZoom, scrolled: true });
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(0, 300), touch(400, 300)], 0));
    h.current.onTouchMove(touchEvent([touch(20, 300), touch(380, 300)], 16));
    h.current.onTouchMove(touchEvent([touch(190, 300), touch(210, 300)], 32));
    h.current.onTouchEnd(touchEvent([], 48));

    expect(pinchZoom.mock.lastCall?.[0]).toBeCloseTo(zoomLevel / startZoom);
    expect(mocks.dispatch).toHaveBeenCalledWith('pinch-zoom', { bookKey: 'book-1', zoomLevel });
  });

  // Each page of a two-page spread is its own iframe, and the browser sends a
  // touch sequence only to the frame of its first finger. A second finger on the
  // other page gets no touchstart there; it first shows up in a touchmove.
  test('a second finger on the other page of a spread starts a pinch', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300)], 0));
    h.current.onTouchMove(touchEvent([touch(150, 300), touch(250, 300)], 16));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300)], 32));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300)], 48));
    h.current.onTouchEnd(touchEvent([], 64));

    expect(pinchZoom).toHaveBeenCalled();
    expect(pinchEnd).toHaveBeenCalled();
    const dispatched = mocks.dispatch.mock.calls.find((c) => c[0] === 'pinch-zoom');
    expect(dispatched![1].zoomLevel).toBe(125);
  });

  // No re-render follows a pinch that comes back to the zoom it started from,
  // so the renderer must not keep the preview's position for one.
  test('a pinch back to the starting zoom ends without a commit', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300)], 0));
    // Confirms the pinch and re-baselines the separation to 160px.
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300)], 16));
    h.current.onTouchMove(touchEvent([touch(110, 300), touch(290, 300)], 32));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300)], 48));
    h.current.onTouchEnd(touchEvent([], 64));

    expect(pinchZoom.mock.calls.map(([ratio]) => ratio)).toEqual([1, 1.13, 1]);
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(false);
  });

  test('a pinch zooms at the fingers and moves the page along with them', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([pageTouch(150, 300), pageTouch(250, 300)], 0));
    h.current.onTouchMove(touchEvent([pageTouch(120, 300), pageTouch(280, 300)], 16));
    expect(pinchZoom).toHaveBeenLastCalledWith(1, { x: 200, y: 250 });
    h.current.onTouchMove(touchEvent([pageTouch(130, 320), pageTouch(310, 340)], 32));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.13, { x: 220, y: 280 });
  });

  test('the finger left of a pinch moves the page until it lifts too', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300, 1)], 0));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300, 1)], 16));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300, 1)], 32));
    h.current.onTouchEnd(touchEvent([touch(300, 300, 1)], 48, [touch(100, 300)]));
    h.current.onTouchMove(touchEvent([touch(260, 330, 1)], 64));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 160, y: 330 });
    expect(pinchEnd).not.toHaveBeenCalled();

    h.current.onTouchEnd(touchEvent([], 80, [touch(260, 330, 1)]));
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.dispatch).toHaveBeenCalledWith('pinch-zoom', {
      bookKey: 'book-1',
      zoomLevel: 125,
    });
  });

  // Committing there laid the pages out again, with both fingers on them.
  test('a finger put back down carries on the same pinch', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300, 1)], 0));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300, 1)], 16));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300, 1)], 32));
    h.current.onTouchEnd(touchEvent([touch(300, 300, 1)], 48, [touch(100, 300)]));
    h.current.onTouchStart(touchEvent([touch(300, 300, 1), touch(200, 300)], 64));
    h.current.onTouchMove(touchEvent([touch(300, 300, 1), touch(200, 300)], 80));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 200, y: 300 });
    // 1.6 times as far apart, about the new middle at 250
    h.current.onTouchMove(touchEvent([touch(330, 300, 1), touch(170, 300)], 96));
    expect(pinchZoom).toHaveBeenLastCalledWith(2, { x: 170, y: 300 });
    expect(pinchEnd).not.toHaveBeenCalled();
    h.current.onTouchEnd(touchEvent([], 112));
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.dispatch).toHaveBeenLastCalledWith('pinch-zoom', {
      bookKey: 'book-1',
      zoomLevel: 200,
    });
  });

  // The frame that gets the touches stops sending them once its finger lifts,
  // so the one on the other page can't carry on.
  test('a pinch across two pages ends with the first finger', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300)], 0));
    h.current.onTouchMove(touchEvent([touch(150, 300), touch(250, 300, 1)], 16));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300, 1)], 32));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300, 1)], 48));
    h.current.onTouchEnd(touchEvent([touch(300, 300, 1)], 64, [touch(100, 300)]));
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);

    // Put back down, the finger on the first page gets a touchstart again.
    h.current.onTouchStart(
      touchEvent([touch(150, 300), touch(300, 300, 1)], 80, [touch(150, 300)]),
    );
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300, 1)], 96));
    h.current.onTouchEnd(touchEvent([touch(300, 300, 1)], 112, [touch(100, 300)]));
    expect(pinchEnd).toHaveBeenCalledTimes(2);
  });

  // No touchend comes for the finger on the other page. Taking the one still
  // down for both of them moved the page by half the distance between them.
  test('a pinch across two pages carries on with the first finger', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300)], 0));
    h.current.onTouchMove(touchEvent([touch(150, 300), touch(250, 300, 1)], 16));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300, 1)], 32));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300, 1)], 48));
    h.current.onTouchMove(touchEvent([touch(101, 300)], 64));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 200, y: 300 });
    h.current.onTouchMove(touchEvent([touch(111, 320)], 80));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 210, y: 320 });
    h.current.onTouchEnd(touchEvent([], 96, [touch(111, 320)]));
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
  });

  // A finger on the other page put down again before the first one moves shows
  // up only as another finger in the pair.
  test('a pinch across two pages carries on when the other finger is put down again', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300)], 0));
    h.current.onTouchMove(touchEvent([touch(150, 300), touch(250, 300, 1)], 16));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300, 1)], 32));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300, 1)], 48));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 200, y: 300 });
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(200, 300, 2)], 64));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 200, y: 300 });
    // Twice as far apart, about the new middle at 150
    h.current.onTouchMove(touchEvent([touch(50, 300), touch(250, 300, 2)], 80));
    expect(pinchZoom).toHaveBeenLastCalledWith(2.5, { x: 250, y: 300 });
  });

  // The page that got a two-finger scroll can be taken away before its end.
  test('a one-finger swipe after a two-finger scroll whose end got lost turns the page', () => {
    const h = renderTouchHook();
    const details: TouchDetail[] = [];
    const unregister = registerTouchInterceptor('book-1', (_bookKey, detail) => {
      details.push(detail);
      return false;
    });
    h.current.onTouchStart(touchEvent([touch(100, 300), touch(200, 300, 1)], 0));
    h.current.onTouchMove(touchEvent([touch(100, 220), touch(200, 220, 1)], 16));
    h.current.onTouchStart(touchEvent([touch(300, 300, 2)], 100));
    h.current.onTouchMove(touchEvent([touch(200, 300, 2)], 116));
    h.current.onTouchEnd(touchEvent([], 132, [touch(150, 300, 2)]));
    unregister();
    expect(details.map((d) => d.phase)).toEqual(['start', 'move', 'end']);
    expect(pinchZoom).not.toHaveBeenCalled();
  });

  // Scrolled pages take no input while they move, so the main window gets the
  // touches, and `targetTouches` has only the finger on one of the pages.
  test('two fingers on two pages that still move zoom', () => {
    const h = renderTouchHook();
    const [first, second] = [document.createElement('div'), document.createElement('div')];
    const currentTarget = document.createElement('div');
    currentTarget.append(first, second);
    const event = (touches: Touch[], changed = touches) =>
      ({
        ...directTouchEvent([touches.at(-1)!], 0, changed),
        touches: touches.map((t) => ({ ...t, target: t.identifier ? second : first })),
        currentTarget,
      }) as unknown as React.TouchEvent<HTMLDivElement>;
    h.current.onTouchStart(event([touch(150, 300)]));
    h.current.onTouchStart(event([touch(150, 300), touch(250, 300, 1)], [touch(250, 300, 1)]));
    h.current.onTouchMove(event([touch(120, 300), touch(280, 300, 1)]));
    h.current.onTouchMove(event([touch(100, 300), touch(300, 300, 1)]));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 200, y: 300 });
  });

  test('two fingers that first slide together can still pinch', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300, 1)], 0));
    h.current.onTouchMove(touchEvent([touch(150, 280), touch(250, 280, 1)], 16));
    h.current.onTouchMove(touchEvent([touch(120, 280), touch(280, 280, 1)], 32));
    h.current.onTouchMove(touchEvent([touch(100, 280), touch(300, 280, 1)], 48));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, { x: 200, y: 280 });
  });

  describe('started over by the Android app', () => {
    let renderer: { scrollTop: number };
    beforeEach(() => {
      renderer = Object.assign({ scrollLeft: 0, scrollTop: 500 }, { pinchZoom, pinchEnd });
      mocks.getView.mockReturnValue({ renderer });
    });
    const scrollThenJoin = (h: ReturnType<typeof renderTouchHook>) => {
      h.current.onTouchStart(touchEvent([touch(150, 300)], 0));
      renderer.scrollTop = 520;
      h.current.onTouchStart(touchEvent([touch(150, 280), touch(250, 280, 1)], 16));
    };

    test('a pinch after a scroll starts right where the fingers are', () => {
      const h = renderTouchHook();
      scrollThenJoin(h);
      expect(mocks.onNativePinch!()).toBe(true);
      // A cancel for each element that had a finger on it
      h.current.onTouchCancel(touchEvent([]));
      h.current.onTouchCancel(touchEvent([]));
      h.current.onTouchStart(directTouchEvent([touch(130, 280)]));
      h.current.onTouchStart(directTouchEvent([touch(130, 280), touch(270, 280, 1)]));
      h.current.onTouchMove(directTouchEvent([touch(123, 280), touch(277, 280, 1)]));
      expect(pinchZoom).toHaveBeenLastCalledWith(1.1, { x: 200, y: 280 });
      h.current.onTouchEnd(directTouchEvent([]));
      expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
    });

    test('a pinch under way carries on', () => {
      const h = renderTouchHook();
      scrollThenJoin(h);
      h.current.onTouchMove(touchEvent([touch(120, 280), touch(280, 280, 1)], 32));
      h.current.onTouchMove(touchEvent([touch(100, 280), touch(300, 280, 1)], 48));
      expect(mocks.onNativePinch!()).toBe(true);
      h.current.onTouchCancel(touchEvent([]));
      h.current.onTouchCancel(touchEvent([]));
      h.current.onTouchStart(touchEvent([touch(100, 280)]));
      h.current.onTouchStart(touchEvent([touch(100, 280), touch(300, 280, 1)]));
      h.current.onTouchMove(touchEvent([touch(80, 280), touch(320, 280, 1)]));
      expect(pinchZoom).toHaveBeenLastCalledWith(1.5, { x: 200, y: 280 });
      expect(pinchEnd).not.toHaveBeenCalled();
      expect(mocks.dispatch).not.toHaveBeenCalled();
    });

    test('a second finger on another page only shows as it moves', () => {
      vi.useFakeTimers();
      const h = renderTouchHook();
      scrollThenJoin(h);
      expect(mocks.onNativePinch!()).toBe(true);
      h.current.onTouchCancel(touchEvent([]));
      h.current.onTouchStart(touchEvent([touch(100, 280)]));
      h.current.onTouchMove(touchEvent([touch(100, 280), touch(300, 280, 1)]));
      h.current.onTouchMove(touchEvent([touch(90, 280), touch(310, 280, 1)]));
      vi.runAllTimers();
      vi.useRealTimers();
      expect(pinchZoom).toHaveBeenLastCalledWith(1.1, { x: 200, y: 280 });
      expect(pinchEnd).not.toHaveBeenCalled();
    });

    test('a second finger on another page can rest before it moves', () => {
      vi.useFakeTimers();
      const h = renderTouchHook();
      scrollThenJoin(h);
      expect(mocks.onNativePinch!()).toBe(true);
      h.current.onTouchCancel(touchEvent([]));
      h.current.onTouchStart(touchEvent([touch(100, 280)]));
      vi.advanceTimersByTime(500);
      h.current.onTouchMove(touchEvent([touch(100, 280), touch(300, 280, 1)]));
      h.current.onTouchMove(touchEvent([touch(90, 280), touch(310, 280, 1)]));
      vi.useRealTimers();
      expect(pinchEnd).not.toHaveBeenCalled();
      expect(pinchZoom).toHaveBeenLastCalledWith(1.1, { x: 200, y: 280 });
    });

    test('a finger that lifts before it happens leaves the pinch alone', () => {
      const h = renderTouchHook();
      scrollThenJoin(h);
      h.current.onTouchMove(touchEvent([touch(120, 280), touch(280, 280, 1)], 32));
      expect(mocks.onNativePinch!()).toBe(true);
      h.current.onTouchEnd(touchEvent([touch(280, 280, 1)], 48, [touch(120, 280)]));
      h.current.onTouchMove(touchEvent([touch(280, 300, 1)], 64));
      expect(pinchZoom).toHaveBeenLastCalledWith(1, { x: 200, y: 300 });
    });

    test('a pinch ends when the system takes the touch instead', () => {
      vi.useFakeTimers();
      const h = renderTouchHook();
      scrollThenJoin(h);
      h.current.onTouchMove(touchEvent([touch(100, 280), touch(300, 280, 1)], 32));
      expect(mocks.onNativePinch!()).toBe(true);
      h.current.onTouchCancel(touchEvent([]));
      vi.runAllTimers();
      vi.useRealTimers();
      expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(false);
    });

    test('a restart left when a finger lifted does not end the next pinch', () => {
      vi.useFakeTimers();
      const h = renderTouchHook();
      scrollThenJoin(h);
      h.current.onTouchMove(touchEvent([touch(100, 280), touch(300, 280, 1)], 32));
      expect(mocks.onNativePinch!()).toBe(true);
      h.current.onTouchCancel(touchEvent([]));
      h.current.onTouchEnd(touchEvent([], 48));
      pinchEnd.mockClear();
      renderer.scrollTop = 500;
      scrollThenJoin(h);
      h.current.onTouchMove(touchEvent([touch(100, 280), touch(300, 280, 1)], 64));
      expect(mocks.onNativePinch!()).toBe(true);
      vi.advanceTimersByTime(300);
      vi.useRealTimers();
      expect(pinchEnd).not.toHaveBeenCalled();
    });

    test('also when the finger left after two scrolls before another joins', () => {
      const h = renderTouchHook();
      h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300, 1)], 0));
      h.current.onTouchEnd(touchEvent([touch(150, 300)], 16, [touch(250, 300, 1)]));
      renderer.scrollTop = 520;
      h.current.onTouchStart(touchEvent([touch(150, 280), touch(250, 280, 1)], 32));
      expect(mocks.onNativePinch!()).toBe(true);
    });

    test('only when the first finger scrolled before the second one landed', () => {
      const h = renderTouchHook();
      h.current.onTouchStart(touchEvent([touch(150, 300)], 0));
      h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300, 1)], 16));
      renderer.scrollTop = 520;
      expect(mocks.onNativePinch!()).toBe(false);
    });
  });

  test('a scrolled reflowable book does not start the touch over', () => {
    const renderer = { scrollLeft: 0, scrollTop: 500 };
    mocks.getView.mockReturnValue({ renderer });
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300)], 0));
    renderer.scrollTop = 520;
    expect(mocks.onNativePinch!()).toBe(false);
  });

  test('the last touch in a page, reported late, leaves a pinch outside it alone', () => {
    const h = renderTouchHook();
    const before = performance.now();
    h.current.onTouchStart(directTouchEvent([touch(150, 300)]));
    h.current.onTouchStart(directTouchEvent([touch(150, 300), touch(250, 300, 1)]));
    h.current.onTouchMove(directTouchEvent([touch(120, 300), touch(280, 300, 1)]));
    postFromPage('iframe-touchstart', [touch(50, 300), touch(60, 300, 1)], before);
    postFromPage('iframe-touchend', [], before);
    postFromPage('iframe-touchcancel', [], before);
    expect(pinchEnd).not.toHaveBeenCalled();
    h.current.onTouchMove(directTouchEvent([touch(100, 300), touch(300, 300, 1)]));
    expect(pinchZoom).toHaveBeenLastCalledWith(1.25, expect.anything());

    postFromPage('iframe-touchend', [], performance.now() + 1000);
    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(true);
  });

  test('a cancelled pinch ends without a commit', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300)], 0));
    h.current.onTouchMove(touchEvent([touch(120, 300), touch(280, 300)], 16));
    h.current.onTouchMove(touchEvent([touch(100, 300), touch(300, 300)], 32));
    h.current.onTouchCancel(touchEvent([], 48));

    expect(pinchEnd).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.dispatch).not.toHaveBeenCalledWith('pinch-zoom', expect.anything());
  });

  test('tiny finger jitter below the deadzone does not zoom', () => {
    const h = renderTouchHook();
    h.current.onTouchStart(touchEvent([touch(150, 300), touch(250, 300)], 0));
    // Separation wobbles by only a few px — noise, not intent.
    h.current.onTouchMove(touchEvent([touch(148, 300), touch(253, 300)], 16));
    h.current.onTouchEnd(touchEvent([], 32));

    expect(pinchZoom).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalledWith('pinch-zoom', expect.anything());
  });

  test('cancels a claimed reflowable drag once when a second finger appears', () => {
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({ zoomLevel: 100, scrolled: false, vertical: false });
    const details: TouchDetail[] = [];
    const unregister = registerTouchInterceptor(
      'reflowable-multitouch-test',
      (_bookKey, detail) => {
        details.push(detail);
        return detail.phase === 'move' || detail.phase === 'cancel';
      },
    );

    try {
      const h = renderTouchHook();
      h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
      h.current.onTouchMove(touchEvent([touch(180, 300)], 116));

      // The second finger cancels the captured single-finger drag, then the
      // remaining finger stays latched out until both fingers are up.
      h.current.onTouchStart(touchEvent([touch(180, 300), touch(260, 300)], 132));
      expect(details.map(({ phase }) => phase)).toEqual(['start', 'move', 'cancel']);

      h.current.onTouchEnd(touchEvent([touch(260, 300)], 148, [touch(180, 300)]));
      h.current.onTouchMove(touchEvent([touch(230, 300)], 164));
      expect(details.map(({ phase }) => phase)).toEqual(['start', 'move', 'cancel']);

      h.current.onTouchEnd(touchEvent([], 180, [touch(230, 300)]));
      h.current.onTouchStart(touchEvent([touch(200, 300)], 196));
      h.current.onTouchMove(touchEvent([touch(180, 300)], 212));
      expect(details.map(({ phase }) => phase)).toEqual([
        'start',
        'move',
        'cancel',
        'start',
        'move',
      ]);
    } finally {
      unregister();
    }
  });

  // A fixed-layout book pinch-zooms, so its second finger takes the pinch
  // branch instead of the reflowable multi-touch latch. That branch must still
  // cancel a captured drag the first finger already claimed, or the curl
  // overlay is stranded mid-turn (readest#6239).
  test('cancels a claimed fixed-layout drag when a second finger starts a pinch', () => {
    mocks.getBookData.mockReturnValue({ isFixedLayout: true });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      zoomMode: 'fit-page',
      scrolled: false,
      vertical: false,
    });
    mocks.getView.mockReturnValue({ renderer: { pinchZoom: vi.fn(), pinchEnd: vi.fn() } });
    const details: TouchDetail[] = [];
    const unregister = registerTouchInterceptor('fixed-layout-multitouch-test', (_bk, detail) => {
      details.push(detail);
      return detail.phase === 'move' || detail.phase === 'cancel';
    });

    try {
      const h = renderTouchHook();
      h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
      h.current.onTouchMove(touchEvent([touch(180, 300)], 116));

      h.current.onTouchStart(touchEvent([touch(180, 300), touch(260, 300)], 132));
      expect(details.map(({ phase }) => phase)).toEqual(['start', 'move', 'cancel']);
    } finally {
      unregister();
    }
  });

  test.each([
    'curl',
    'slide',
  ] as const)('does not start hiding the toolbar before a captured %s turn claims the swipe', (pageTurnStyle) => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle,
    });
    const unregister = registerTouchInterceptor(
      'captured-turn-threshold-test',
      (_bookKey, detail) =>
        detail.phase === 'move' &&
        Math.abs(detail.deltaX) >= 15 &&
        Math.abs(detail.deltaX) > Math.abs(detail.deltaY),
      5,
    );

    try {
      const h = renderTouchHook();
      h.current.onTouchStart(touchEvent([touch(100, 300)], 100));
      h.current.onTouchMove(touchEvent([touch(88, 300)], 116));

      expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  test('does not pre-toggle a push turn until movement leaves the shared tap slop', () => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'push',
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(100, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(88, 300)], 116));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();

    h.current.onTouchMove(touchEvent([touch(84, 300)], 132));

    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith(null);
  });

  test('does not hide a toolbar for tap-sized jitter in scrolled mode', () => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: true,
      vertical: false,
      pageTurnStyle: 'push',
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(100, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(106, 306)], 116));
    h.current.onTouchEnd(touchEvent([], 132, [touch(106, 306)]));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test.each([
    'curl',
    'slide',
  ] as const)('leaves web %s toolbar hiding to the layered transition lifecycle', (pageTurnStyle) => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle,
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'turn-style' ? pageTurnStyle : null),
      },
    });
    setLayeredTurnGestureActive('book-1', true);
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(120, 300)], 180));
    // The lifecycle may finish before the iframe's queued touchend message is
    // delivered. Ownership must remain sticky for this gesture.
    setLayeredTurnGestureActive('book-1', false);
    h.current.onTouchEnd(touchEvent([], 220, [touch(120, 450)]));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test.each([
    'curl',
    'slide',
  ] as const)('keeps the toolbar visible when a web %s turn claims after the pre-claim gap', (pageTurnStyle) => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle,
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'turn-style' ? pageTurnStyle : null),
      },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    // Readest's 15px native threshold has been crossed, but the paginator's
    // stricter browser-layered gate has not claimed the gesture yet.
    h.current.onTouchMove(touchEvent([touch(184, 300)], 116));
    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();

    // The paginator synchronously claims on a later raw touchmove before its
    // forwarded iframe message arrives. Ownership stays sticky through the
    // cancellation lifecycle, even if `finished` precedes touchend delivery.
    setLayeredTurnGestureActive('book-1', true);
    h.current.onTouchMove(touchEvent([touch(175, 300)], 132));
    h.current.onTouchMove(touchEvent([touch(190, 300)], 148));
    setLayeredTurnGestureActive('book-1', false);
    h.current.onTouchEnd(touchEvent([], 164, [touch(190, 300)]));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test.each([
    'curl',
    'slide',
  ] as const)('does not hide the toolbar when an unclaimed web %s turn is cancelled', (pageTurnStyle) => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle,
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'turn-style' ? pageTurnStyle : null),
      },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(184, 300)], 116));
    h.current.onTouchCancel(touchEvent([], 132, [touch(184, 300)]));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('defers native captured-turn toolbar changes across the 15–24px claim gap', () => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'slide',
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'captured-turn-style' ? 'slide' : null),
      },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(10, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(26, 300)], 116));
    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();

    h.current.onTouchMove(touchEvent([touch(35, 300)], 132));
    h.current.onTouchCancel(touchEvent([], 148, [touch(35, 300)]));
    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test.each([
    'end',
    'cancel',
  ] as const)('seals a directly claimed parent-surface touch on %s and suppresses compatibility clicks', (phase) => {
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'slide',
    });
    const unregister = registerTouchInterceptor(
      'direct-parent-layered-turn-test',
      (_bookKey, detail) => {
        if (detail.phase === 'move') setLayeredTurnTouchClaimed('book-1', true);
        return detail.phase !== 'start';
      },
      5,
    );

    try {
      const h = renderTouchHook();
      const start = directTouchEvent([touch(200, 300)], 100);
      const move = directTouchEvent([touch(180, 300)], 116);
      h.current.onTouchStart(start);
      h.current.onTouchMove(move);

      expect(isLayeredTurnTouchActive('book-1')).toBe(true);
      expect(move.preventDefault).toHaveBeenCalledOnce();

      const terminal = directTouchEvent([], 132, [touch(180, 300)]);
      if (phase === 'end') h.current.onTouchEnd(terminal);
      else h.current.onTouchCancel(terminal);

      expect(isLayeredTurnTouchActive('book-1')).toBe(false);
      expect(terminal.preventDefault).toHaveBeenCalledOnce();
    } finally {
      unregister();
    }
  });

  // PDF, CBZ/CBR and fixed-layout EPUB ride the same captured pipeline
  // (readest#6239), so their turns own the toolbar the same way.
  test('defers captured-turn toolbar changes on a fixed-layout book', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: true });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      zoomMode: 'fit-page',
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'curl',
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'captured-turn-style' ? 'curl' : null),
      },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(10, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(60, 300)], 132));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('defers captured-push toolbar changes on a fixed-layout book', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: true });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      zoomMode: 'fit-page',
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'push',
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'captured-turn-style' ? 'push' : null),
      },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(10, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(60, 300)], 132));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  // A zoomed or fit-width fixed layout pans instead of turning, so the swipe is
  // not a layered turn and the toolbar hides the ordinary way.
  test('hides the toolbar normally on a panning fixed-layout book', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: true });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 150,
      zoomMode: 'fit-page',
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'curl',
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'captured-turn-style' ? 'curl' : null),
      },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(10, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(60, 300)], 132));

    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith(null);
  });

  test('does not let a forwarded iframe start erase an earlier raw claim', () => {
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'slide',
    });
    const h = renderTouchHook();

    beginLayeredTurnTouch('book-1');
    setLayeredTurnTouchClaimed('book-1', true);
    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    endLayeredTurnTouch('book-1');

    const click = {
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      screenX: 200,
      screenY: 300,
    } as unknown as MouseEvent;
    handleClickCapture('book-1', click);

    expect(click.preventDefault).toHaveBeenCalledOnce();
    expect(click.stopImmediatePropagation).toHaveBeenCalledOnce();
  });

  test('honors an interceptor that claims only the direct touchend', () => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: true });
    mocks.getViewSettings.mockReturnValue({ zoomLevel: 100, scrolled: false, vertical: false });
    const unregister = registerTouchInterceptor(
      'direct-end-only-test',
      (_bookKey, detail) => detail.phase === 'end',
      5,
    );

    try {
      const h = renderTouchHook();
      h.current.onTouchStart(directTouchEvent([touch(200, 300)], 100));
      const terminal = directTouchEvent([], 132, [touch(120, 300)]);
      h.current.onTouchEnd(terminal);

      expect(terminal.preventDefault).toHaveBeenCalledOnce();
      expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  test.each([
    'curl',
    'slide',
  ] as const)('defers an unclaimed web %s toolbar update until touchend', (pageTurnStyle) => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle,
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'turn-style' ? pageTurnStyle : null),
      },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(184, 300)], 116));
    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();

    h.current.onTouchEnd(touchEvent([], 132, [touch(184, 300)]));
    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith(null);
  });

  test.each([
    'curl',
    'slide',
  ] as const)('does not fade the web %s toolbar before a fast flick snapshot settles', (pageTurnStyle) => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle,
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: {
        getAttribute: (name: string) => (name === 'turn-style' ? pageTurnStyle : null),
      },
    });
    setLayeredTurnGestureActive('book-1', true);
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    h.current.onTouchEnd(touchEvent([], 160, [touch(120, 300)]));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('leaves native layered slide toolbar changes to the transition lifecycle', () => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'slide',
      animated: true,
      isEink: false,
      disableSwipe: false,
    });
    mocks.getView.mockReturnValue({
      renderer: { getAttribute: (name: string) => (name === 'turn-style' ? 'slide' : null) },
    });
    setLayeredTurnGestureActive('book-1', true);
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(120, 300)], 180));
    h.current.onTouchEnd(touchEvent([], 260, [touch(120, 300)]));

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test.each([
    ['scrolled', { scrolled: true }],
    ['animations disabled', { animated: false }],
    ['E-ink', { isEink: true }],
    ['swipe disabled', { disableSwipe: true }],
  ] as const)('uses generic toolbar hiding when a layered style is not active: %s', (_label, override) => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'slide',
      animated: true,
      isEink: false,
      disableSwipe: false,
      ...override,
    });
    mocks.getView.mockReturnValue({
      renderer: { getAttribute: (name: string) => (name === 'turn-style' ? 'slide' : null) },
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    h.current.onTouchMove(touchEvent([touch(120, 300)], 180));

    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith(null);
  });

  test('leaves a clean tap to the synthesized click toolbar handler', () => {
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'slide',
    });
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(200, 300)], 100));
    h.current.onTouchEnd(touchEvent([], 160, [touch(203, 302)]));

    // usePagination owns iframe-single-click and performs the one toggle.
    // touchend must not pre-toggle the same gesture.
    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('uses the released finger position and time for the final gesture sample', () => {
    const details: TouchDetail[] = [];
    const unregister = registerTouchInterceptor('touch-end-sample-test', (_bookKey, detail) => {
      details.push(detail);
      return detail.phase === 'move';
    });

    try {
      const h = renderTouchHook();
      h.current.onTouchStart(touchEvent([touch(100, 300)], 100));
      h.current.onTouchMove(touchEvent([touch(60, 300)], 150));
      h.current.onTouchEnd(touchEvent([], 300, [touch(20, 300)]));

      expect(details.at(-1)).toMatchObject({
        phase: 'end',
        deltaX: -80,
        deltaY: 0,
        deltaT: 200,
      });
    } finally {
      unregister();
    }
  });

  test('forwards touch cancellation without toggling the toolbar', () => {
    const details: TouchDetail[] = [];
    const unregister = registerTouchInterceptor('touch-cancel-test', (_bookKey, detail) => {
      details.push(detail);
      return detail.phase === 'move' || detail.phase === 'cancel';
    });
    mocks.hoveredBookKey = 'book-1';
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      scrolled: false,
      vertical: false,
      pageTurnStyle: 'push',
    });

    try {
      const h = renderTouchHook();
      h.current.onTouchStart(touchEvent([touch(100, 300)], 100));
      h.current.onTouchMove(touchEvent([touch(60, 300)], 150));
      h.current.onTouchCancel(touchEvent([], 220, [touch(40, 300)]));

      expect(details.at(-1)).toMatchObject({
        phase: 'cancel',
        deltaX: -60,
        deltaY: 0,
        deltaT: 120,
      });
      expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });
});

// Swipe-up toggles the header/footer bars — but never when the swipe is a
// vertical pan of an overflowing fixed-layout page (#5142: fit-width in
// landscape overflows vertically even at 100% zoom).
describe('useTouchEvent swipe-up bar toggle on fixed-layout', () => {
  const swipeUp = (h: { current: Handlers }) => {
    h.current.onTouchStart(touchEvent([touch(100, 500)], 0));
    h.current.onTouchMove(touchEvent([touch(100, 300)], 50));
    h.current.onTouchEnd(touchEvent([], 100));
  };

  const fxlView = (isOverflowY: boolean) => ({
    book: { rendition: { layout: 'pre-paginated' } },
    isOverflowY: () => isOverflowY,
    renderer: {},
  });

  beforeEach(() => {
    mocks.hoveredBookKey = null;
    mocks.getBookData.mockReturnValue({ isFixedLayout: true });
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 100,
      zoomMode: 'fit-width',
      scrolled: false,
      vertical: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test('swipe up on a vertically overflowing page (fit-width landscape) pans, not toggles', () => {
    mocks.getView.mockReturnValue(fxlView(true));
    const h = renderTouchHook();
    swipeUp(h);

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('swipe up still toggles the bars when the page fits vertically', () => {
    mocks.getView.mockReturnValue(fxlView(false));
    const h = renderTouchHook();
    swipeUp(h);

    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith('book-1');
  });

  test('swipe up on a zoomed page with vertical overflow pans, not toggles', () => {
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 150,
      zoomMode: 'fit-page',
      scrolled: false,
      vertical: false,
    });
    mocks.getView.mockReturnValue(fxlView(true));
    const h = renderTouchHook();
    swipeUp(h);

    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('swipe up toggles on a zoomed page that still fits vertically', () => {
    mocks.getViewSettings.mockReturnValue({
      zoomLevel: 150,
      zoomMode: 'fit-page',
      scrolled: false,
      vertical: false,
    });
    mocks.getView.mockReturnValue(fxlView(false));
    const h = renderTouchHook();
    swipeUp(h);

    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith('book-1');
  });
});

// Vertical books used to page along the block axis, so a swipe up there was a
// page turn and could not also toggle the bars. They now page with horizontal
// swipes like every other book (readest#624), which leaves the vertical swipe
// free for the same toggle.
describe('useTouchEvent swipe-up bar toggle on vertical writing', () => {
  const swipeUp = (h: { current: Handlers }) => {
    h.current.onTouchStart(touchEvent([touch(100, 500)], 0));
    h.current.onTouchMove(touchEvent([touch(100, 300)], 50));
    h.current.onTouchEnd(touchEvent([], 100));
  };

  beforeEach(() => {
    mocks.hoveredBookKey = null;
    mocks.getBookData.mockReturnValue({ isFixedLayout: false });
    mocks.getView.mockReturnValue({ renderer: {} });
    mocks.getViewSettings.mockReturnValue({ zoomLevel: 100, scrolled: false, vertical: true });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test('swipe up shows the bars on a vertical book', () => {
    const h = renderTouchHook();
    swipeUp(h);

    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith('book-1');
  });

  test('swipe up hides the bars again on a vertical book', () => {
    mocks.hoveredBookKey = 'book-1';
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(100, 500)], 0));
    h.current.onTouchMove(touchEvent([touch(100, 300)], 50));
    // A vertical move is not a page turn any more, so it must not hide the bars
    // mid-gesture — on device that re-rendered the hook and the touchend toggle
    // then read the bars as hidden and showed them again.
    expect(mocks.setHoveredBookKey).not.toHaveBeenCalled();

    h.current.onTouchEnd(touchEvent([], 100));
    expect(mocks.setHoveredBookKey).toHaveBeenCalledTimes(1);
    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith(null);
  });

  test('a horizontal page-turn swipe still hides the bars on a vertical book', () => {
    mocks.hoveredBookKey = 'book-1';
    const h = renderTouchHook();

    h.current.onTouchStart(touchEvent([touch(300, 500)], 0));
    h.current.onTouchMove(touchEvent([touch(100, 505)], 50));

    expect(mocks.setHoveredBookKey).toHaveBeenCalledWith(null);
  });
});
