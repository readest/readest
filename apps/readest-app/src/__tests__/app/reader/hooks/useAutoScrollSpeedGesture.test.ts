// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import type { AutoScrollState } from '@/app/reader/hooks/useAutoScroll';

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, isIPhoneDuo: false }),
}));

import { useAutoScrollSpeedGesture } from '@/app/reader/hooks/useAutoScrollSpeedGesture';

// The layer a book's page wipe lays its copy of the page being read in, and
// the copy, where touches on the page land.
const createCopy = () => {
  const host = document.createElement('div');
  const copy = document.createElement('div');
  host.append(copy);
  document.body.append(host);
  return { host, copy };
};

const touch = (
  target: Element,
  type: string,
  x: number,
  y: number,
  screen: { x: number; y: number },
) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const point = { clientX: x, clientY: y, screenX: screen.x, screenY: screen.y };
  Object.assign(event, { touches: type === 'touchend' ? [] : [point] });
  target.dispatchEvent(event);
};

const session = (setSpeed: () => void, host: HTMLElement) =>
  ({
    active: true,
    speed: 100,
    setSpeed,
    wipeCopyRef: { current: host },
  }) as unknown as AutoScrollState;

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

// #7575: while an Auto Scroll page wipe's copy of the page being read is up,
// touches meant for the book land on that copy; the swipe listens there too.
describe('useAutoScrollSpeedGesture on a page wipe', () => {
  test('arms by the app viewport, not the screen', () => {
    const setSpeed = vi.fn();
    const { host, copy } = createCopy();
    renderHook(() => useAutoScrollSpeedGesture(session(setSpeed, host)));
    const x = window.innerWidth - 5;
    // A window placed right of the screen origin: screen x is past the edge
    // for every touch, so only the viewport point tells the edge apart.
    const offset = 300;

    touch(copy, 'touchstart', x, 300, { x: x + offset, y: 300 });
    touch(copy, 'touchmove', x, 380, { x: x + offset, y: 380 });
    expect(setSpeed).toHaveBeenCalled();
    touch(copy, 'touchend', x, 380, { x: x + offset, y: 380 });

    setSpeed.mockClear();
    touch(copy, 'touchstart', 300, 300, { x: 300 + offset * 3, y: 300 });
    touch(copy, 'touchmove', 300, 380, { x: 300 + offset * 3, y: 380 });
    expect(setSpeed).not.toHaveBeenCalled();
  });

  // Two books in Auto Scroll each listen on the app document; the touch
  // landed on one book's copy.
  test('changes the speed of the book whose copy was touched only', () => {
    const other = vi.fn();
    const owner = vi.fn();
    const { host } = createCopy();
    const { host: ownerHost, copy } = createCopy();
    renderHook(() => useAutoScrollSpeedGesture(session(other, host)));
    renderHook(() => useAutoScrollSpeedGesture(session(owner, ownerHost)));
    const x = window.innerWidth - 5;

    touch(copy, 'touchstart', x, 300, { x, y: 300 });
    touch(copy, 'touchmove', x, 380, { x, y: 380 });
    expect(owner).toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
  });
});

// #9042: a scrolled PDF takes a pinch on the renderer, where the swipe listens
// too.
describe('useAutoScrollSpeedGesture with two fingers', () => {
  const fire = (target: Element, type: string, ys: number[]) => {
    const x = window.innerWidth - 5;
    const touches = ys.map((y) => ({ clientX: x, clientY: y, screenX: x, screenY: y }));
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches });
    act(() => void target.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const listen = () => {
    const setSpeed = vi.fn();
    const { host } = createCopy();
    const strip = document.body.appendChild(document.createElement('div'));
    const { result } = renderHook(() => useAutoScrollSpeedGesture(session(setSpeed, host)));
    result.current.registerSpeedListeners(strip);
    return { setSpeed, strip, result };
  };

  test('leaves a pinch that starts at the right edge alone', () => {
    const { setSpeed, strip } = listen();
    fire(strip, 'touchstart', [300]);
    fire(strip, 'touchstart', [300, 500]);
    expect(fire(strip, 'touchmove', [220, 580])).toBe(false);
    // One finger lifts; the other is still the pinch's.
    fire(strip, 'touchend', [220]);
    expect(fire(strip, 'touchmove', [140])).toBe(false);
    expect(setSpeed).not.toHaveBeenCalled();
  });

  // The Faster and Slower buttons step from the saved speed.
  test('saves the speed set so far, and no more, when a second finger lands', () => {
    const { setSpeed, strip, result } = listen();
    fire(strip, 'touchstart', [300]);
    fire(strip, 'touchmove', [220]);
    expect(result.current.overlayVisible).toBe(true);
    const [applied] = setSpeed.mock.lastCall!;
    setSpeed.mockClear();
    fire(strip, 'touchstart', [220, 500]);
    fire(strip, 'touchmove', [140, 580]);
    fire(strip, 'touchend', []);
    expect(setSpeed.mock.calls).toEqual([[applied, true]]);
    expect(result.current.overlayVisible).toBe(false);
  });
});
