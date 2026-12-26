// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { HardwarePageTurnerSettings } from '@/types/settings';
import type { FoliateView } from '@/types/view';

const hardwarePageTurner: HardwarePageTurnerSettings = {
  enabled: true,
  bindings: {
    pagePrev: { source: 'gamepad', id: 'Axis1-', label: 'Left Stick Up' },
    pageNext: { source: 'gamepad', id: 'Button12', label: 'D-pad Up' },
    sectionPrev: { source: 'gamepad', id: 'Button1', label: 'Button B' },
    sectionNext: null,
    refresh: null,
  },
};

const h = vi.hoisted(() => ({
  settingsState: { settings: { hardwarePageTurner: undefined as unknown } },
  setHoveredBookKey: vi.fn(),
}));

vi.mock('@/utils/bridge', () => ({
  interceptKeys: vi.fn(),
  getScreenBrightness: vi.fn(),
  setScreenBrightness: vi.fn(),
  refreshEinkScreen: vi.fn(),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobileApp: false, isAndroidApp: false } }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    () => ({
      getViewSettings: () => ({ volumeKeysToFlip: false, readingRulerEnabled: false }),
      getViewState: () => ({ inited: true }),
      hoveredBookKey: null,
      setHoveredBookKey: h.setHoveredBookKey,
    }),
    { getState: () => ({ hoveredBookKey: null }) },
  ),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData: () => ({}) }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (selector?: (state: typeof h.settingsState) => unknown) =>
      selector ? selector(h.settingsState) : h.settingsState,
    { getState: () => h.settingsState },
  ),
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(() => ({}), { getState: () => ({ sideBarBookKey: 'book-1' }) }),
}));

import { usePagination } from '@/app/reader/hooks/usePagination';
import { eventDispatcher } from '@/utils/event';

const makeView = () => ({
  renderer: { scrolled: false },
  book: { dir: 'ltr' as const },
  next: vi.fn(),
  prev: vi.fn(),
});

const press = (id: string) => {
  let claimed = false;
  act(() => {
    claimed = eventDispatcher.dispatchSync('gamepad-input', { id, standard: true });
  });
  return claimed;
};

beforeEach(() => {
  vi.clearAllMocks();
  h.settingsState = { settings: { hardwarePageTurner } };
});

afterEach(() => {
  cleanup();
});

describe('usePagination controller bindings (#7201, #8599)', () => {
  test('turns the page for a bound controller input and claims it', () => {
    const view = makeView();
    renderHook(() =>
      usePagination('book-1', { current: view as unknown as FoliateView }, { current: null }),
    );

    expect(press('Button12')).toBe(true);
    expect(view.next).toHaveBeenCalledTimes(1);
    expect(press('Axis1-')).toBe(true);
    expect(view.prev).toHaveBeenCalledTimes(1);
  });

  // The image viewer, a menu or a dialog over the book owns the controller: a
  // bound press must not turn the page beneath it, nor fall through to its
  // default arrow key, which the reader's shortcuts would also turn with.
  test('claims a bound input without turning while an overlay is open', () => {
    const view = makeView();
    renderHook(() =>
      usePagination('book-1', { current: view as unknown as FoliateView }, { current: null }),
    );
    const viewer = document.createElement('div');
    viewer.setAttribute('data-capture-blocking-overlay', 'true');
    document.body.append(viewer);
    try {
      expect(press('Button12')).toBe(true);
      expect(press('Axis1-')).toBe(true);
      expect(press('Button13')).toBe(false);
      expect(view.next).not.toHaveBeenCalled();
      expect(view.prev).not.toHaveBeenCalled();
    } finally {
      viewer.remove();
    }
  });

  // Its other default keys still work there: B's Escape closes the dialog.
  test('leaves a bound input without an arrow default to an open overlay', () => {
    const view = makeView();
    renderHook(() =>
      usePagination('book-1', { current: view as unknown as FoliateView }, { current: null }),
    );
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    try {
      expect(press('Button1')).toBe(false);
      expect(view.prev).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
    expect(press('Button1')).toBe(true);
  });

  // "Set key" used to record these buttons as the keys they sent. Their
  // defaults have changed, and B's Back would leave the book.
  test.each([
    ['B', 'Button1', 'Escape'],
    ['X', 'Button2', 'KeyX'],
    ['Y', 'Button3', 'KeyY'],
    ['LT', 'Button6', 'ArrowLeft'],
    ['RT', 'Button7', 'ArrowRight'],
    ['Select', 'Button8', 'Tab'],
    ['Start', 'Button9', 'Escape'],
  ])('turns the page for a %s recorded as its old key', (_name, id, key) => {
    h.settingsState = {
      settings: {
        hardwarePageTurner: {
          enabled: true,
          bindings: {
            ...hardwarePageTurner.bindings,
            pagePrev: { source: 'dom', id: key, label: key },
            sectionPrev: null,
          },
        },
      },
    };
    const view = makeView();
    renderHook(() =>
      usePagination('book-1', { current: view as unknown as FoliateView }, { current: null }),
    );

    expect(press(id)).toBe(true);
    expect(view.prev).toHaveBeenCalledTimes(1);
  });

  test('leaves an unbound controller input to its default key', () => {
    const view = makeView();
    renderHook(() =>
      usePagination('book-1', { current: view as unknown as FoliateView }, { current: null }),
    );

    expect(press('Button13')).toBe(false);
    expect(view.next).not.toHaveBeenCalled();
    expect(view.prev).not.toHaveBeenCalled();
  });
});
