import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const unlisten = vi.fn();
  const release = vi.fn().mockResolvedValue(undefined);
  const request = vi.fn().mockResolvedValue({ addEventListener: vi.fn(), release });
  const onFocusChanged = vi.fn().mockResolvedValue(unlisten);
  return {
    setScreenWakeLock: vi.fn().mockResolvedValue(undefined),
    unlisten,
    release,
    request,
    onFocusChanged,
    getCurrentWindow: vi.fn(() => ({ onFocusChanged })),
  };
});

vi.mock('@/utils/bridge', () => ({ setScreenWakeLock: mocks.setScreenWakeLock }));

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: mocks.getCurrentWindow }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
}));

import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';

describe('useScreenWakeLock on mobile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: mocks.request },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('uses document visibility instead of the unavailable Tauri Window API', () => {
    const addEventListener = vi.spyOn(document, 'addEventListener');

    renderHook(() => useScreenWakeLock(true, false));

    expect(mocks.getCurrentWindow).not.toHaveBeenCalled();
    expect(addEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });

  it('uses window focus events when the desktop Window API is available', async () => {
    const { unmount } = renderHook(() => useScreenWakeLock(true, true));

    expect(mocks.getCurrentWindow).toHaveBeenCalledOnce();
    expect(mocks.onFocusChanged).toHaveBeenCalledOnce();
    await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());

    const handleFocusChanged = mocks.onFocusChanged.mock.calls[0]![0] as (event: {
      payload: boolean;
    }) => void;
    handleFocusChanged({ payload: false });
    await waitFor(() => expect(mocks.release).toHaveBeenCalledOnce());

    handleFocusChanged({ payload: true });
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));

    await act(async () => {
      unmount();
      await Promise.resolve();
    });

    expect(mocks.unlisten).toHaveBeenCalledOnce();
  });

  it('keeps the wake lock when the page gets focus just after a window blur', async () => {
    // Linux CEF: refocusing the window reports focus, then blur as the browser
    // view takes keyboard focus from the toplevel; the page gets focus ms later (#7085).
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    renderHook(() => useScreenWakeLock(true, true));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());

    const handleFocusChanged = mocks.onFocusChanged.mock.calls[0]![0] as (event: {
      payload: boolean;
    }) => void;
    handleFocusChanged({ payload: true });
    handleFocusChanged({ payload: false });
    setTimeout(() => hasFocus.mockReturnValue(true), 5);
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));

    expect(mocks.release).not.toHaveBeenCalled();
  });

  it('reacquires the wake lock when the page gets focus after a released blur', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    renderHook(() => useScreenWakeLock(true, true));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());

    const handleFocusChanged = mocks.onFocusChanged.mock.calls[0]![0] as (event: {
      payload: boolean;
    }) => void;
    handleFocusChanged({ payload: false });
    await waitFor(() => expect(mocks.release).toHaveBeenCalledOnce());

    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
  });

  it('releases and reacquires the wake lock as document visibility changes', async () => {
    let hidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    renderHook(() => useScreenWakeLock(true, false));

    await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());

    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.release).toHaveBeenCalledOnce();

    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
  });

  it('switches from document visibility to window focus events when capability appears', () => {
    const removeEventListener = vi.spyOn(document, 'removeEventListener');
    const { rerender } = renderHook(
      ({ hasWindow }: { hasWindow: boolean }) => useScreenWakeLock(true, hasWindow),
      { initialProps: { hasWindow: false } },
    );

    rerender({ hasWindow: true });

    expect(removeEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(mocks.getCurrentWindow).toHaveBeenCalledOnce();
  });

  it('releases a stale acquisition without losing the current wake lock', async () => {
    type TestSentinel = {
      addEventListener: ReturnType<typeof vi.fn>;
      release: ReturnType<typeof vi.fn>;
    };
    let resolveStale!: (sentinel: TestSentinel) => void;
    const staleSentinel: TestSentinel = {
      addEventListener: vi.fn(),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const currentSentinel: TestSentinel = {
      addEventListener: vi.fn(),
      release: vi.fn().mockResolvedValue(undefined),
    };
    mocks.request
      .mockReturnValueOnce(new Promise((resolve) => (resolveStale = resolve)))
      .mockResolvedValueOnce(currentSentinel);

    const { rerender, unmount } = renderHook(
      ({ hasWindow }: { hasWindow: boolean }) => useScreenWakeLock(true, hasWindow),
      { initialProps: { hasWindow: false } },
    );
    rerender({ hasWindow: true });
    await waitFor(() => expect(currentSentinel.addEventListener).toHaveBeenCalledOnce());

    resolveStale(staleSentinel);
    await waitFor(() => expect(staleSentinel.release).toHaveBeenCalledOnce());

    unmount();
    expect(currentSentinel.release).toHaveBeenCalledOnce();
  });

  it('retries after a wake-lock acquisition failure', async () => {
    let hidden = false;
    const currentSentinel = {
      addEventListener: vi.fn(),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    mocks.request
      .mockRejectedValueOnce(new Error('transient acquisition failure'))
      .mockResolvedValueOnce(currentSentinel);
    renderHook(() => useScreenWakeLock(true, false));
    await waitFor(() => expect(info).toHaveBeenCalledOnce());

    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() => expect(currentSentinel.addEventListener).toHaveBeenCalledOnce());
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it('ignores a delayed release event from an old sentinel', async () => {
    let hidden = false;
    let oldReleaseListener!: () => void;
    const oldSentinel = {
      addEventListener: vi.fn((_event: string, listener: () => void) => {
        oldReleaseListener = listener;
      }),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const currentSentinel = {
      addEventListener: vi.fn(),
      release: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    mocks.request.mockResolvedValueOnce(oldSentinel).mockResolvedValueOnce(currentSentinel);
    const { unmount } = renderHook(() => useScreenWakeLock(true, false));
    await waitFor(() => expect(oldSentinel.addEventListener).toHaveBeenCalledOnce());

    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(currentSentinel.addEventListener).toHaveBeenCalledOnce());

    oldReleaseListener();
    unmount();
    expect(currentSentinel.release).toHaveBeenCalledOnce();
  });

  it('contains a rejected desktop focus-listener registration', async () => {
    const error = new Error('focus listener unavailable');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    mocks.onFocusChanged.mockRejectedValueOnce(error);

    const { unmount } = renderHook(() => useScreenWakeLock(true, true));

    await waitFor(() => {
      expect(info).toHaveBeenCalledWith('Failed to register window focus listener:', error);
    });
    unmount();
  });
});

describe('native iOS screen wake lock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  });

  afterEach(async () => {
    cleanup();
    await act(async () => {});
    vi.restoreAllMocks();
  });

  it('uses native idle-timer control even when the browser API is unavailable', async () => {
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
    const { unmount } = renderHook(() => useScreenWakeLock(true, false, true));
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenCalledWith(true));
    expect(mocks.request).not.toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenLastCalledWith(false));
  });

  it('bypasses a browser wake lock that would reject in Low Power Mode', async () => {
    const request = vi.fn().mockRejectedValue(new DOMException('Not allowed', 'NotAllowedError'));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    renderHook(() => useScreenWakeLock(true, false, true));
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenCalledWith(true));
    expect(request).not.toHaveBeenCalled();
  });

  it('releases on hide and reacquires on return, then releases when disabled', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get');
    const { rerender } = renderHook(({ lock }) => useScreenWakeLock(lock, false, true), {
      initialProps: { lock: true },
    });
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenLastCalledWith(true));
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenLastCalledWith(false));
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenLastCalledWith(true));
    rerender({ lock: false });
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenLastCalledWith(false));
    mocks.setScreenWakeLock.mockClear();
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {});
    expect(mocks.setScreenWakeLock).not.toHaveBeenCalled();
  });

  it('does not acquire while the document is hidden', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    renderHook(() => useScreenWakeLock(true, false, true));
    await act(async () => {});
    expect(mocks.setScreenWakeLock).not.toHaveBeenCalledWith(true);
  });

  it('orders a pending acquisition before cleanup and a new reader acquisition', async () => {
    let resolve!: () => void;
    mocks.setScreenWakeLock.mockReturnValueOnce(new Promise<void>((done) => (resolve = done)));
    const { unmount } = renderHook(() => useScreenWakeLock(true, false, true));
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenCalledOnce());
    unmount();
    renderHook(() => useScreenWakeLock(true, false, true));
    await act(async () => {
      resolve();
    });
    await waitFor(() =>
      expect(mocks.setScreenWakeLock.mock.calls).toEqual([[true], [false], [true]]),
    );
  });

  // Speed Reading can follow Read Aloud, and each keeps the screen on.
  it('keeps the idle timer off until the last holder lets go', async () => {
    const speedReading = renderHook(() => useScreenWakeLock(true, false, true));
    const readAloud = renderHook(() => useScreenWakeLock(true, false, true));
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenCalledTimes(2));

    speedReading.unmount();
    await act(async () => {});
    expect(mocks.setScreenWakeLock).not.toHaveBeenCalledWith(false);

    readAloud.unmount();
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenLastCalledWith(false));
  });

  it('can release after a failed native request', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    mocks.setScreenWakeLock.mockRejectedValueOnce(new Error('native failure'));
    const { unmount } = renderHook(() => useScreenWakeLock(true, false, true));
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenCalledWith(true));
    unmount();
    await waitFor(() => expect(mocks.setScreenWakeLock).toHaveBeenLastCalledWith(false));
  });
});
