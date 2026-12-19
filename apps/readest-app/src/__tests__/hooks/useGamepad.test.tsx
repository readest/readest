// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGamepad } from '@/hooks/useGamepad';
import { eventDispatcher } from '@/utils/event';

const gamepad = {
  axes: [0, 0],
  buttons: [],
  connected: true,
  id: 'Test controller',
  index: 0,
  mapping: 'standard',
  timestamp: 0,
  vibrationActuator: null,
} as unknown as Gamepad;

const padWith = (pressed: number[] = [], axes = [0, 0, 0, 0]) =>
  ({
    ...gamepad,
    axes,
    buttons: Array.from({ length: 17 }, (_, index) => ({
      pressed: pressed.includes(index),
      touched: pressed.includes(index),
      value: pressed.includes(index) ? 1 : 0,
    })),
  }) as unknown as Gamepad;

const getGamepads = vi.fn<() => Gamepad[]>();
const requestAnimationFrame = vi.fn<(callback: FrameRequestCallback) => number>(() => 1);
const cancelAnimationFrame = vi.fn();

const dispatchGamepadEvent = (
  type: 'gamepadconnected' | 'gamepaddisconnected',
  pad: Gamepad = gamepad,
) => {
  const event = new Event(type) as GamepadEvent;
  Object.defineProperty(event, 'gamepad', { value: pad });
  act(() => window.dispatchEvent(event));
};

beforeEach(() => {
  getGamepads.mockReset().mockReturnValue([]);
  requestAnimationFrame.mockClear();
  cancelAnimationFrame.mockClear();
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: getGamepads });
  vi.stubGlobal('requestAnimationFrame', requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const nextFrame = () =>
  act(() => {
    requestAnimationFrame.mock.calls.at(-1)?.[0](0);
  });

describe('useGamepad', () => {
  it('does not subscribe to the browser Gamepad API when disabled', () => {
    const addEventListener = vi.spyOn(window, 'addEventListener');

    renderHook(() => useGamepad({ enabled: false }));

    expect(getGamepads).not.toHaveBeenCalled();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(addEventListener).not.toHaveBeenCalledWith('gamepadconnected', expect.any(Function));
    expect(addEventListener).not.toHaveBeenCalledWith('gamepaddisconnected', expect.any(Function));
  });

  it('starts polling when a controller connection is reported', () => {
    renderHook(() => useGamepad());
    getGamepads.mockClear();
    getGamepads.mockReturnValue([gamepad]);

    dispatchGamepadEvent('gamepadconnected');

    expect(getGamepads).toHaveBeenCalledOnce();
    expect(requestAnimationFrame).toHaveBeenCalledOnce();
  });

  it('scans once without polling when enabled and no controller exists', () => {
    renderHook(() => useGamepad());

    expect(getGamepads).toHaveBeenCalledOnce();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('detects already-connected controllers eagerly when enabled', () => {
    getGamepads.mockReturnValue([gamepad]);

    renderHook(() => useGamepad());

    // One mount scan discovers the controller, then the first poll reads its
    // live button state.
    expect(getGamepads).toHaveBeenCalledTimes(2);
    expect(requestAnimationFrame).toHaveBeenCalledOnce();
  });

  it('stops polling when the last controller disconnects', () => {
    renderHook(() => useGamepad());
    getGamepads.mockReturnValue([gamepad]);
    dispatchGamepadEvent('gamepadconnected');
    getGamepads.mockReturnValue([]);

    dispatchGamepadEvent('gamepaddisconnected');

    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  });

  it('keeps polling while another controller remains connected', () => {
    renderHook(() => useGamepad());
    getGamepads.mockReturnValue([gamepad]);
    dispatchGamepadEvent('gamepadconnected');
    cancelAnimationFrame.mockClear();

    dispatchGamepadEvent('gamepaddisconnected');

    expect(cancelAnimationFrame).not.toHaveBeenCalled();
  });

  it('removes browser listeners and polling when disabled after connection', () => {
    const removeEventListener = vi.spyOn(window, 'removeEventListener');
    const { rerender } = renderHook(({ enabled }) => useGamepad({ enabled }), {
      initialProps: { enabled: true },
    });
    getGamepads.mockReturnValue([gamepad]);
    dispatchGamepadEvent('gamepadconnected');

    rerender({ enabled: false });

    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
    expect(removeEventListener).toHaveBeenCalledWith('gamepadconnected', expect.any(Function));
    expect(removeEventListener).toHaveBeenCalledWith('gamepaddisconnected', expect.any(Function));
  });

  describe('naming presses for Custom Page Turner (#7201, #8599)', () => {
    const keydown = vi.fn();
    const keyup = vi.fn();
    const inputs: unknown[] = [];
    let claim = true;
    const onInput = (event: CustomEvent) => {
      inputs.push(event.detail);
      return claim;
    };

    beforeEach(() => {
      keydown.mockClear();
      keyup.mockClear();
      inputs.length = 0;
      claim = true;
      eventDispatcher.onSync('gamepad-input', onInput);
      document.addEventListener('keydown', keydown);
      document.addEventListener('keyup', keyup);
      getGamepads.mockReturnValue([padWith()]);
    });

    afterEach(() => {
      eventDispatcher.offSync('gamepad-input', onInput);
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('keyup', keyup);
    });

    it('sends no key for a press that a binding claims, on press or release', () => {
      renderHook(() => useGamepad());

      getGamepads.mockReturnValue([padWith([12])]);
      nextFrame();
      getGamepads.mockReturnValue([padWith()]);
      nextFrame();

      expect(inputs).toEqual([{ id: 'Button12', standard: true }]);
      expect(keydown).not.toHaveBeenCalled();
      expect(keyup).not.toHaveBeenCalled();
    });

    it('sends the default key for a press nothing claims', () => {
      claim = false;
      renderHook(() => useGamepad());

      getGamepads.mockReturnValue([padWith([12])]);
      nextFrame();

      expect(inputs).toEqual([{ id: 'Button12', standard: true }]);
      expect(keydown).toHaveBeenCalledOnce();
      expect(keydown.mock.calls[0]![0].key).toBe('ArrowUp');
    });

    // Library Settings turns the hook on at "Set key". Its first read can show
    // a button held then, or (in Chromium) the press that ended the previous
    // "Set key": neither is the input to record, and B's Escape would close Settings.
    it('ignores a button already held when it turns on, until released', () => {
      claim = false;
      getGamepads.mockReturnValue([padWith([1])]);
      renderHook(() => useGamepad());
      nextFrame();
      getGamepads.mockReturnValue([padWith()]);
      nextFrame();

      expect(inputs).toEqual([]);
      expect(keydown).not.toHaveBeenCalled();
      expect(keyup).not.toHaveBeenCalled();

      getGamepads.mockReturnValue([padWith([1])]);
      nextFrame();

      expect(inputs).toEqual([{ id: 'Button1', standard: true }]);
      expect(keydown).toHaveBeenCalledOnce();
    });

    // Chromium shows a pad only once a button is pressed: that press counts.
    it('takes the press that first shows a controller', () => {
      getGamepads.mockReturnValue([]);
      renderHook(() => useGamepad());

      getGamepads.mockReturnValue([padWith([12])]);
      dispatchGamepadEvent('gamepadconnected');

      expect(inputs).toEqual([{ id: 'Button12', standard: true }]);
    });

    // Some non-standard layouts rest a trigger axis at -1.
    it('takes no stick direction at rest when a controller connects', () => {
      getGamepads.mockReturnValue([]);
      renderHook(() => useGamepad());

      const pad = { ...padWith([0], [0, 0, -1, 0]), mapping: '' } as Gamepad;
      getGamepads.mockReturnValue([pad]);
      dispatchGamepadEvent('gamepadconnected', pad);

      expect(inputs).toEqual([{ id: 'Button0', standard: false }]);
    });

    it('names stick directions apart from the D-pad', () => {
      renderHook(() => useGamepad());

      getGamepads.mockReturnValue([padWith([], [0, -0.9, 0.8, 0])]);
      nextFrame();

      expect(inputs).toEqual([
        { id: 'Axis1-', standard: true },
        { id: 'Axis2+', standard: true },
      ]);
      expect(keydown).not.toHaveBeenCalled();
    });
  });

  // In the library, D-pad and stick move focus between books, and A opens the
  // focused one: keys go where focus is, as a keyboard's do (#7201).
  describe('keys go to the focused element', () => {
    const focusOn = (element: HTMLElement) => {
      element.tabIndex = 0;
      document.body.append(element);
      element.focus();
      return element;
    };
    const press = (button: number) => {
      renderHook(() => useGamepad());
      getGamepads.mockReturnValue([padWith([button])]);
      nextFrame();
    };

    beforeEach(() => {
      getGamepads.mockReturnValue([padWith()]);
    });

    afterEach(() => {
      document.body.replaceChildren();
    });

    it('sends the key to the focused element', () => {
      const item = focusOn(document.createElement('div'));
      const keydown = vi.fn();
      item.addEventListener('keydown', keydown);

      press(13);

      expect(keydown).toHaveBeenCalledOnce();
      expect(keydown.mock.calls[0]![0].key).toBe('ArrowDown');
    });

    it('clicks a focused button for A, as Enter would', () => {
      const button = focusOn(document.createElement('button'));
      const click = vi.fn();
      button.addEventListener('click', click);

      press(0);

      expect(click).toHaveBeenCalledOnce();
    });

    it('leaves an ARIA button to its own Enter handler', () => {
      const item = focusOn(document.createElement('div'));
      item.setAttribute('role', 'button');
      const keydown = vi.fn();
      const click = vi.fn();
      item.addEventListener('keydown', keydown);
      item.addEventListener('click', click);

      press(0);

      expect(keydown).toHaveBeenCalledOnce();
      expect(keydown.mock.calls[0]![0].key).toBe('Enter');
      expect(click).not.toHaveBeenCalled();
    });
  });

  describe('default layout (#7201)', () => {
    const sent = (button: number) => {
      const keys: string[] = [];
      const onKey = (event: KeyboardEvent) => {
        keys.push(
          [event.altKey && 'alt', event.shiftKey && 'shift', event.code].filter(Boolean).join('+'),
        );
      };
      document.addEventListener('keydown', onKey);
      getGamepads.mockReturnValue([padWith()]);
      renderHook(() => useGamepad());
      getGamepads.mockReturnValue([padWith([button])]);
      nextFrame();
      document.removeEventListener('keydown', onKey);
      return keys;
    };

    it.each([
      ['X toggles the sidebar', 2, 'KeyS'],
      ['Y toggles the notebook', 3, 'KeyN'],
      ['LT goes a chapter left', 6, 'alt+ArrowLeft'],
      ['RT goes a chapter right', 7, 'alt+ArrowRight'],
      ['Start opens Settings', 9, 'shift+KeyF'],
    ])('%s', (_name, button, key) => {
      expect(sent(button)).toEqual([key]);
    });

    it('Select toggles the toolbar and sends no key', () => {
      const onToggle = vi.fn(() => true);
      eventDispatcher.onSync('toggle-toolbar', onToggle);
      expect(sent(8)).toEqual([]);
      expect(onToggle).toHaveBeenCalledOnce();
      eventDispatcher.offSync('toggle-toolbar', onToggle);
    });
  });

  describe('B is Back (#7201)', () => {
    const keydown = vi.fn();
    let takeBack = true;
    const onBack = (event: CustomEvent) => event.detail?.keyName === 'Back' && takeBack;

    beforeEach(() => {
      keydown.mockClear();
      takeBack = true;
      eventDispatcher.onSync('native-key-down', onBack);
      document.addEventListener('keydown', keydown);
      getGamepads.mockReturnValue([padWith()]);
    });

    afterEach(() => {
      eventDispatcher.offSync('native-key-down', onBack);
      document.removeEventListener('keydown', keydown);
    });

    it('sends Back for B and no Escape once something takes it', () => {
      renderHook(() => useGamepad());

      getGamepads.mockReturnValue([padWith([1])]);
      nextFrame();

      expect(keydown).not.toHaveBeenCalled();
    });

    it('keeps Escape for B when nothing takes Back', () => {
      takeBack = false;
      renderHook(() => useGamepad());

      getGamepads.mockReturnValue([padWith([1])]);
      nextFrame();

      expect(keydown).toHaveBeenCalledOnce();
      expect(keydown.mock.calls[0]![0].key).toBe('Escape');
    });
  });
});
