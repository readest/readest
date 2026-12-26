// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  computeResizedFrame,
  type ResizeEdge,
  startPointerWindowMove,
} from '@/utils/windowPointerDrag';

describe('computeResizedFrame', () => {
  const start = { x: 100, y: 200, width: 800, height: 600 };
  const min = { width: 400, height: 300 };
  const frame = (edge: ResizeEdge, dx: number, dy: number) =>
    computeResizedFrame(edge, start, { dx, dy }, min);

  test('east and south edges grow the size and keep the origin', () => {
    expect(frame('e', 50, 999)).toEqual({ x: 100, y: 200, width: 850, height: 600 });
    expect(frame('s', 999, 40)).toEqual({ x: 100, y: 200, width: 800, height: 640 });
    expect(frame('se', 50, 40)).toEqual({ x: 100, y: 200, width: 850, height: 640 });
  });

  test('west and north edges move the origin with the edge', () => {
    expect(frame('w', -50, 0)).toEqual({ x: 50, y: 200, width: 850, height: 600 });
    expect(frame('n', 0, -40)).toEqual({ x: 100, y: 160, width: 800, height: 640 });
    expect(frame('nw', 30, 20)).toEqual({ x: 130, y: 220, width: 770, height: 580 });
  });

  test('never shrinks below the minimum size, pinning the moving edge', () => {
    expect(frame('e', -500, 0)).toEqual({ x: 100, y: 200, width: 400, height: 600 });
    expect(frame('w', 500, 0)).toEqual({ x: 500, y: 200, width: 400, height: 600 });
    expect(frame('n', 0, 500)).toEqual({ x: 100, y: 500, width: 800, height: 300 });
  });
});

const windowMock = {
  isMaximized: vi.fn(),
  isFullscreen: vi.fn(),
  outerPosition: vi.fn(),
  outerSize: vi.fn(),
  scaleFactor: vi.fn(),
  setPosition: vi.fn(),
  setSize: vi.fn(),
  unmaximize: vi.fn(),
  setFullscreen: vi.fn(),
};

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => windowMock,
  PhysicalPosition: class {
    constructor(
      public x: number,
      public y: number,
    ) {}
  },
  PhysicalSize: class {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
}));

const mouse = (type: string, screenX: number, screenY: number) =>
  window.dispatchEvent(new MouseEvent(type, { screenX, screenY }));

const press = (clientX: number, clientY: number) =>
  new MouseEvent('mousedown', { screenX: clientX, screenY: clientY, clientX, clientY });

describe('startPointerWindowMove', () => {
  let frames: FrameRequestCallback[];

  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    windowMock.isMaximized.mockResolvedValue(false);
    windowMock.isFullscreen.mockResolvedValue(false);
    windowMock.outerPosition.mockResolvedValue({ x: 100, y: 200 });
    windowMock.outerSize.mockResolvedValue({ width: 800, height: 600 });
    windowMock.scaleFactor.mockResolvedValue(1);
    windowMock.setPosition.mockClear();
    windowMock.unmaximize.mockReset();
    windowMock.setFullscreen.mockReset();
  });

  // Runs queued animation frames and lets the IPC promises between them settle.
  const settle = async () => {
    for (let i = 0; i < 10; i++) {
      frames.splice(0).forEach((cb) => cb(0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };

  // A 2000x1000 maximized (or fullscreen) window at (0, 0) whose window manager
  // restores it to 800x600 once it is no longer maximized and fullscreen.
  const setUpRestorable = (state: { maximized: boolean; fullscreen: boolean }) => {
    windowMock.isMaximized.mockImplementation(async () => state.maximized);
    windowMock.isFullscreen.mockImplementation(async () => state.fullscreen);
    windowMock.outerPosition.mockResolvedValue({ x: 0, y: 0 });
    windowMock.outerSize.mockImplementation(async () =>
      state.maximized || state.fullscreen
        ? { width: 2000, height: 1000 }
        : { width: 800, height: 600 },
    );
    windowMock.unmaximize.mockImplementation(async () => {
      state.maximized = false;
    });
    windowMock.setFullscreen.mockImplementation(async (value: boolean) => {
      state.fullscreen = value;
    });
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('applies the final pointer delta when the button is released before the next frame', async () => {
    await startPointerWindowMove(new MouseEvent('mousedown', { screenX: 10, screenY: 10 }));
    mouse('mousemove', 40, 25);
    mouse('mouseup', 40, 25);
    expect(windowMock.setPosition).toHaveBeenCalledTimes(1);
    expect(windowMock.setPosition.mock.calls[0]![0]).toMatchObject({ x: 130, y: 215 });
  });

  test('does not track the pointer when the button was released while the window state loaded', async () => {
    let resolvePosition: (value: { x: number; y: number }) => void = () => {};
    windowMock.outerPosition.mockReturnValue(
      new Promise<{ x: number; y: number }>((resolve) => {
        resolvePosition = resolve;
      }),
    );
    const started = startPointerWindowMove(
      new MouseEvent('mousedown', { screenX: 10, screenY: 10 }),
    );
    await Promise.resolve();
    mouse('mouseup', 10, 10);
    resolvePosition({ x: 100, y: 200 });
    await started;
    mouse('mousemove', 60, 60);
    frames.forEach((cb) => cb(0));
    expect(windowMock.setPosition).not.toHaveBeenCalled();
  });

  test('a click without a drag leaves a maximized window maximized', async () => {
    setUpRestorable({ maximized: true, fullscreen: false });
    await startPointerWindowMove(press(500, 10));
    mouse('mousemove', 502, 13);
    mouse('mouseup', 502, 13);
    await settle();
    expect(windowMock.unmaximize).not.toHaveBeenCalled();
    expect(windowMock.setPosition).not.toHaveBeenCalled();
  });

  test('dragging a maximized window restores it with the press point kept under the pointer', async () => {
    setUpRestorable({ maximized: true, fullscreen: false });
    // Pressed a quarter of the way across the 2000px top bar, 10px down.
    await startPointerWindowMove(press(500, 10));
    mouse('mousemove', 500, 40);
    await settle();
    expect(windowMock.unmaximize).toHaveBeenCalledTimes(1);
    // A quarter of the restored 800px width is left of the pointer at (500, 40).
    expect(windowMock.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ x: 300, y: 30 }),
    );
    mouse('mousemove', 550, 90);
    mouse('mouseup', 550, 90);
    await settle();
    expect(windowMock.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ x: 350, y: 80 }),
    );
  });

  test('dragging a fullscreen window exits fullscreen and restores it under the pointer', async () => {
    const state = { maximized: true, fullscreen: true };
    setUpRestorable(state);
    await startPointerWindowMove(press(1000, 10));
    mouse('mousemove', 1000, 60);
    mouse('mouseup', 1000, 60);
    await settle();
    expect(windowMock.setFullscreen).toHaveBeenCalledWith(false);
    expect(state).toEqual({ maximized: false, fullscreen: false });
    expect(windowMock.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ x: 600, y: 50 }),
    );
  });

  test('a restore that finishes after the next drag began leaves that drag in charge', async () => {
    setUpRestorable({ maximized: true, fullscreen: false });
    // The window manager clears maximized at once but applies the restored size late.
    let sizeApplied = false;
    windowMock.outerSize.mockImplementation(async () =>
      sizeApplied ? { width: 800, height: 600 } : { width: 2000, height: 1000 },
    );
    await startPointerWindowMove(press(500, 10));
    mouse('mousemove', 500, 40);
    mouse('mouseup', 500, 40);
    await settle();
    // Nothing seemed to happen, so the window is grabbed again; the restore
    // finishes while that press is still reading the window's state.
    let resolvePosition: (value: { x: number; y: number }) => void = () => {};
    windowMock.outerPosition.mockReturnValueOnce(
      new Promise<{ x: number; y: number }>((resolve) => {
        resolvePosition = resolve;
      }),
    );
    const second = startPointerWindowMove(press(100, 10));
    sizeApplied = true;
    await settle();
    resolvePosition({ x: 0, y: 0 });
    await second;
    mouse('mousemove', 300, 210);
    mouse('mouseup', 300, 210);
    expect(windowMock.setPosition).toHaveBeenCalledTimes(1);
    expect(windowMock.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ x: 200, y: 200 }),
    );
  });
});
