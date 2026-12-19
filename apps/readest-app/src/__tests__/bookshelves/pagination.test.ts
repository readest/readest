// @vitest-environment happy-dom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HardwarePageTurnerSettings } from '@/types/settings';
import { eventDispatcher } from '@/utils/event';
import { useLibraryPagination } from '@/app/library/hooks/useLibraryPagination';

const h = vi.hoisted(() => ({
  hardware: undefined as HardwarePageTurnerSettings | undefined,
  volumeKeysToFlip: false,
  acquire: vi.fn(),
  release: vi.fn(),
  acquireVolume: vi.fn(),
  releaseVolume: vi.fn(),
  forward: vi.fn(),
  appService: { isMobileApp: true, isAndroidApp: false },
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: h.appService }) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (
    selector: (s: {
      settings: {
        hardwarePageTurner?: HardwarePageTurnerSettings;
        globalViewSettings: { volumeKeysToFlip: boolean };
      };
    }) => unknown,
  ) =>
    selector({
      settings: {
        hardwarePageTurner: h.hardware,
        globalViewSettings: { volumeKeysToFlip: h.volumeKeysToFlip },
      },
    }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: {
    getState: () => ({
      acquirePageTurnerKeyInterception: h.acquire,
      releasePageTurnerKeyInterception: h.release,
      acquireVolumeKeyInterception: h.acquireVolume,
      releaseVolumeKeyInterception: h.releaseVolume,
      ensureKeyForwarding: h.forward,
    }),
  },
}));
let scroller: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  h.volumeKeysToFlip = false;
  h.appService = { isMobileApp: true, isAndroidApp: false };
  h.hardware = {
    enabled: true,
    bindings: {
      pageNext: { source: 'dom', id: 'ArrowRight', label: 'Ctrl + Right', ctrlKey: true },
      pagePrev: { source: 'native', id: 'MediaPrevious', label: 'Media Previous' },
      sectionNext: null,
      sectionPrev: null,
      refresh: null,
    },
  };
  scroller = document.createElement('div');
  Object.defineProperty(scroller, 'clientHeight', { value: 500 });
  scroller.scrollTo = vi.fn();
});
afterEach(cleanup);

describe('library page-turn bindings', () => {
  it('respects modifiers, claims repeats without turning again, and leaves inputs alone', () => {
    renderHook(() => useLibraryPagination(scroller, true));
    fireEvent.keyDown(window, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(scroller.scrollTo).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true });
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 500, behavior: 'instant' });
    const repeat = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      code: 'ArrowRight',
      ctrlKey: true,
      repeat: true,
      cancelable: true,
    });
    window.dispatchEvent(repeat);
    expect(repeat.defaultPrevented).toBe(true);
    expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
    const input = document.createElement('input');
    document.body.append(input);
    fireEvent.keyDown(input, { key: 'PageDown', code: 'PageDown' });
    input.remove();
    expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
  });
  it('pages with a bound controller input and claims it (#7201)', () => {
    h.hardware!.bindings.pageNext = { source: 'gamepad', id: 'Button13', label: 'D-pad Down' };
    renderHook(() => useLibraryPagination(scroller, true));

    let claimed = false;
    act(() => {
      claimed = eventDispatcher.dispatchSync('gamepad-input', { id: 'Button13', standard: true });
    });

    expect(claimed).toBe(true);
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 500, behavior: 'instant' });
    expect(eventDispatcher.dispatchSync('gamepad-input', { id: 'Button12', standard: true })).toBe(
      false,
    );
  });
  it('leaves a bound controller input to an open dialog', () => {
    h.hardware!.bindings.pageNext = { source: 'gamepad', id: 'Button13', label: 'D-pad Down' };
    renderHook(() => useLibraryPagination(scroller, true));
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    dialog.textContent = 'Settings';
    document.body.append(dialog);
    try {
      expect(
        eventDispatcher.dispatchSync('gamepad-input', { id: 'Button13', standard: true }),
      ).toBe(false);
      expect(scroller.scrollTo).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
  });
  // Android's library gets the D-pad as arrow keys: the reader reads it through
  // the Gamepad API, so a binding recorded there names the controller input.
  it('pages with a D-pad binding recorded in the reader on Android only', () => {
    h.hardware!.bindings.pageNext = { source: 'gamepad', id: 'Button13', label: 'D-pad Down' };
    const { unmount } = renderHook(() => useLibraryPagination(scroller, true));
    fireEvent.keyDown(window, { key: 'ArrowDown', code: 'ArrowDown' });
    expect(scroller.scrollTo).not.toHaveBeenCalled();
    unmount();

    h.appService = { isMobileApp: true, isAndroidApp: true };
    renderHook(() => useLibraryPagination(scroller, true));
    fireEvent.keyDown(window, { key: 'ArrowDown', code: 'ArrowDown' });
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 500, behavior: 'instant' });
  });
  it('handles native page keys and releases interception on unmount', async () => {
    scroller.scrollTop = 500;
    const { unmount } = renderHook(() => useLibraryPagination(scroller, true));
    expect(h.acquire).toHaveBeenCalledOnce();
    expect(h.forward).toHaveBeenCalledOnce();
    await act(() => eventDispatcher.dispatch('native-key-down', { keyName: 'MediaPrevious' }));
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    unmount();
    expect(h.release).toHaveBeenCalledOnce();
    vi.mocked(scroller.scrollTo).mockClear();
    await eventDispatcher.dispatch('native-key-down', { keyName: 'MediaPrevious' });
    expect(scroller.scrollTo).not.toHaveBeenCalled();
  });
  it('does not register navigation when disabled or intercept media keys for Pencil bindings', () => {
    const { rerender } = renderHook(({ enabled }) => useLibraryPagination(scroller, enabled), {
      initialProps: { enabled: false },
    });
    fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown' });
    expect(scroller.scrollTo).not.toHaveBeenCalled();
    expect(h.acquire).not.toHaveBeenCalled();
    h.hardware!.bindings.pagePrev = { source: 'native', id: 'PencilDoubleTap', label: 'Pencil' };
    rerender({ enabled: true });
    expect(h.forward).toHaveBeenCalledOnce();
    expect(h.acquire).not.toHaveBeenCalled();
  });
  it('pages with volume keys only when Use Volume Keys is on', async () => {
    scroller.scrollTop = 500;
    const { rerender, unmount } = renderHook(() => useLibraryPagination(scroller, true));
    await act(() => eventDispatcher.dispatch('native-key-down', { keyName: 'VolumeDown' }));
    expect(scroller.scrollTo).not.toHaveBeenCalled();
    expect(h.acquireVolume).not.toHaveBeenCalled();
    h.volumeKeysToFlip = true;
    rerender();
    expect(h.acquireVolume).toHaveBeenCalledOnce();
    await act(() => eventDispatcher.dispatch('native-key-down', { keyName: 'VolumeDown' }));
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 1000, behavior: 'instant' });
    await act(() => eventDispatcher.dispatch('native-key-down', { keyName: 'VolumeUp' }));
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
    unmount();
    expect(h.releaseVolume).toHaveBeenCalledOnce();
  });
});
