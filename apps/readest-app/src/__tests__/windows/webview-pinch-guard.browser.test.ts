import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';

// The script the native bridge runs in every frame on Windows, where WebView2
// would otherwise zoom the whole app on a pinch (#9107).
const GUARD = 'src-tauri/plugins/tauri-plugin-native-bridge/src/platform/windows_pinch_guard.js';

let guard: string;
let frame: HTMLIFrameElement;

beforeAll(async () => {
  guard = await commands.readFile(GUARD);
});

const openFrame = () => {
  frame = document.createElement('iframe');
  document.body.append(frame);
  const win = frame.contentWindow as Window & typeof globalThis;
  win.eval(guard);
  return win;
};

const wheel = (win: Window & typeof globalThis, target: EventTarget, ctrlKey: boolean) => {
  const event = new win.WheelEvent('wheel', {
    deltaY: -4,
    ctrlKey,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

afterEach(() => frame.remove());

describe('WebView2 pinch guard', () => {
  it('keeps a touchpad pinch from zooming the app, and lets the page read it', () => {
    const win = openFrame();
    const seen: boolean[] = [];
    win.document.addEventListener('wheel', (e) => seen.push(e.ctrlKey));
    expect(wheel(win, win.document.body, true)).toBe(true);
    expect(seen).toEqual([true]);
  });

  it('holds under an element that stops its wheel events', () => {
    const win = openFrame();
    win.document.body.addEventListener('wheel', (e) => e.stopPropagation());
    expect(wheel(win, win.document.body, true)).toBe(true);
  });

  it('leaves scrolling alone', () => {
    const win = openFrame();
    expect(wheel(win, win.document.body, false)).toBe(false);
  });

  it('keeps touchscreen pinches from zooming the app, and lets touches scroll', () => {
    const win = openFrame();
    const { touchAction } = win.getComputedStyle(win.document.documentElement);
    expect(touchAction).toBe('pan-x pan-y');
  });
});
