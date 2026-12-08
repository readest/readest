/**
 * Pointer-driven window move and resize for runtimes whose native drag does not
 * work: the Linux CEF build (see `needsPointerWindowControls`). The window is
 * moved/resized through the window plugin on every pointer move, coalesced to
 * one call per animation frame. Coordinates are physical pixels; pointer
 * positions come in CSS pixels (`screenX`/`screenY`) and are scaled.
 */
import {
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
  type Window,
} from '@tauri-apps/api/window';

export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_WINDOW_SIZE = { width: 400, height: 300 };

/** New window frame for dragging `edge` by `delta`; moving edges stay under the pointer down to `min`. */
export const computeResizedFrame = (
  edge: ResizeEdge,
  start: Frame,
  delta: { dx: number; dy: number },
  min: { width: number; height: number },
): Frame => {
  let { x, y, width, height } = start;
  if (edge.includes('e')) {
    width = Math.max(min.width, start.width + delta.dx);
  }
  if (edge.includes('s')) {
    height = Math.max(min.height, start.height + delta.dy);
  }
  if (edge.includes('w')) {
    width = Math.max(min.width, start.width - delta.dx);
    x = start.x + start.width - width;
  }
  if (edge.includes('n')) {
    height = Math.max(min.height, start.height - delta.dy);
    y = start.y + start.height - height;
  }
  return { x, y, width, height };
};

/** Counts the move and resize gestures started, so late async work can tell it was superseded. */
let gestures = 0;

/** Tracks one gesture and returns its number in `gestures`. */
const trackPointer = (
  startEvent: MouseEvent,
  onDelta: (delta: { dx: number; dy: number }) => void,
) => {
  const gesture = ++gestures;
  const origin = { x: startEvent.screenX, y: startEvent.screenY };
  let frame: number | null = null;
  let latest = { dx: 0, dy: 0 };
  const onMove = (e: MouseEvent) => {
    latest = { dx: e.screenX - origin.x, dy: e.screenY - origin.y };
    if (frame === null) {
      frame = requestAnimationFrame(() => {
        frame = null;
        onDelta(latest);
      });
    }
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mouseup', onUp, true);
    if (frame !== null) {
      // A quick drag can end before its only frame runs; apply it anyway.
      cancelAnimationFrame(frame);
      frame = null;
      onDelta(latest);
    }
  };
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mouseup', onUp, true);
  return gesture;
};

/**
 * Reports whether the button went up while the window state was being read;
 * tracking must not start after that, or the next unrelated pointer move would
 * drag the window from the stale origin.
 */
const watchRelease = () => {
  let released = false;
  const onUp = () => {
    released = true;
  };
  window.addEventListener('mouseup', onUp, true);
  return () => {
    window.removeEventListener('mouseup', onUp, true);
    return released;
  };
};

/**
 * How far (CSS px) the top bar of a maximized or fullscreen window has to be
 * dragged before the window restores, so a click never changes its state.
 */
const RESTORE_DRAG_THRESHOLD = 8;

/**
 * Leaves fullscreen and maximized, then waits (up to 30 frames) for the window
 * manager to apply the restored size, which it does asynchronously.
 */
const restoreWindow = async (win: Window, fullscreen: boolean, before: PhysicalSize) => {
  if (fullscreen) await win.setFullscreen(false);
  await win.unmaximize();
  for (let i = 0; i < 30; i++) {
    await new Promise(requestAnimationFrame);
    const [maximized, size] = await Promise.all([win.isMaximized(), win.outerSize()]);
    if (!maximized && (size.width !== before.width || size.height !== before.height)) return size;
  }
  return win.outerSize();
};

/**
 * Restores a maximized or fullscreen window once its top bar is dragged, as
 * window managers do for native title bars: the press point stays under the
 * pointer at the same share of the window's width, then the window follows it.
 */
const restoreOnDrag = (
  win: Window,
  startEvent: MouseEvent,
  start: PhysicalPosition,
  size: PhysicalSize,
  scale: number,
  fullscreen: boolean,
) => {
  const grab = { x: startEvent.clientX * scale, y: startEvent.clientY * scale };
  let origin: { x: number; y: number } | null = null;
  let restoring = false;
  let latest = { dx: 0, dy: 0 };
  const follow = ({ dx, dy }: { dx: number; dy: number }) => {
    if (!origin) return;
    win.setPosition(
      new PhysicalPosition(Math.round(origin.x + dx * scale), Math.round(origin.y + dy * scale)),
    );
  };
  const gesture = trackPointer(startEvent, (delta) => {
    latest = delta;
    if (origin) {
      follow(delta);
      return;
    }
    if (restoring || Math.hypot(delta.dx, delta.dy) < RESTORE_DRAG_THRESHOLD) return;
    restoring = true;
    restoreWindow(win, fullscreen, size).then((restored) => {
      // The button went up while the window manager was slow and the window was grabbed again.
      if (gesture !== gestures) return;
      origin = { x: start.x + grab.x - (grab.x / size.width) * restored.width, y: start.y };
      follow(latest);
    });
  });
};

export const startPointerWindowMove = async (startEvent: MouseEvent) => {
  const released = watchRelease();
  const win = getCurrentWindow();
  const [maximized, fullscreen, start, size, scale] = await Promise.all([
    win.isMaximized(),
    win.isFullscreen(),
    win.outerPosition(),
    win.outerSize(),
    win.scaleFactor(),
  ]);
  if (released()) return;
  if (maximized || fullscreen) {
    restoreOnDrag(win, startEvent, start, size, scale, fullscreen);
    return;
  }
  trackPointer(startEvent, ({ dx, dy }) => {
    win.setPosition(
      new PhysicalPosition(Math.round(start.x + dx * scale), Math.round(start.y + dy * scale)),
    );
  });
};

export const startPointerWindowResize = async (startEvent: MouseEvent, edge: ResizeEdge) => {
  const released = watchRelease();
  const win = getCurrentWindow();
  if (await win.isMaximized()) {
    released();
    return;
  }
  const [position, size, scale] = await Promise.all([
    win.outerPosition(),
    win.outerSize(),
    win.scaleFactor(),
  ]);
  if (released()) return;
  const start: Frame = { x: position.x, y: position.y, width: size.width, height: size.height };
  const min = { width: MIN_WINDOW_SIZE.width * scale, height: MIN_WINDOW_SIZE.height * scale };
  trackPointer(startEvent, ({ dx, dy }) => {
    const next = computeResizedFrame(edge, start, { dx: dx * scale, dy: dy * scale }, min);
    if (next.x !== start.x || next.y !== start.y) {
      win.setPosition(new PhysicalPosition(Math.round(next.x), Math.round(next.y)));
    }
    win.setSize(new PhysicalSize(Math.round(next.width), Math.round(next.height)));
  });
};
