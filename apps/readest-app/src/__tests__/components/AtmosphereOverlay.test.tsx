// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

// Mock zustand stores before importing the component
vi.mock('@/store/atmosphereStore', () => ({
  useAtmosphereStore: vi.fn(),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: vi.fn(),
}));

import AtmosphereOverlay from '@/components/AtmosphereOverlay';
import { useAtmosphereStore } from '@/store/atmosphereStore';
import { useThemeStore } from '@/store/themeStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
});

const setupStores = (active: boolean) => {
  vi.mocked(useAtmosphereStore).mockImplementation((selector: unknown) =>
    (selector as (s: { active: boolean }) => unknown)({ active }),
  );
  vi.mocked(useThemeStore).mockImplementation((selector: unknown) =>
    (selector as (s: { isDarkMode: boolean }) => unknown)({ isDarkMode: false }),
  );
};

describe('AtmosphereOverlay', () => {
  it('does not render <video> element when inactive', () => {
    setupStores(false);
    const { container } = render(<AtmosphereOverlay />);
    const video = container.querySelector('video');
    expect(video).toBeNull();
  });

  it('renders <video> element when active', () => {
    setupStores(true);
    const { container } = render(<AtmosphereOverlay />);
    const video = container.querySelector('video');
    expect(video).toBeTruthy();
  });

  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile';
  const setDevice = (userAgent: string, maxTouchPoints: number) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(maxTouchPoints);
  };
  /** Gives videos their frame callbacks, which happy-dom lacks. */
  const addFrameCallbacks = () => {
    const pending = new Map<number, () => void>();
    let handle = 0;
    Object.assign(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: (callback: () => void) => {
        pending.set(++handle, callback);
        return handle;
      },
      cancelVideoFrameCallback: (cancelled: number) => pending.delete(cancelled),
    });
    const showFrame = () => {
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach((callback) => callback());
    };
    return { pending, showFrame };
  };

  // iOS gives a finger drag over a video to the video, even with `pointer-events: none`.
  it.each([
    ['an iPhone', IPHONE, 5],
    ['an iPad, which calls itself a Mac', MAC, 5],
  ])('shows the frames of a hidden video on a canvas on %s', (_, userAgent, touchPoints) => {
    setDevice(userAgent, touchPoints);
    const { pending, showFrame } = addFrameCallbacks();
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as RenderingContext);
    setupStores(true);

    const { container, unmount } = render(<AtmosphereOverlay />);
    const video = container.querySelector('video')!;
    expect(container.querySelector('#atmosphere-overlay')?.tagName).toBe('CANVAS');
    expect(video.hidden).toBe(true);
    showFrame();
    showFrame();
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(drawImage.mock.calls[0]![0]).toBe(video);

    unmount();
    expect(pending.size).toBe(0);
  });

  it.each([
    ['a Mac', MAC, 0, true],
    ['Android', ANDROID, 5, true],
    ['an iPhone before iOS 15.4, without frame callbacks', IPHONE, 5, false],
  ])('shows the video itself on %s', (_, userAgent, touchPoints, hasFrameCallbacks) => {
    setDevice(userAgent, touchPoints);
    if (hasFrameCallbacks) addFrameCallbacks();
    setupStores(true);
    const { container } = render(<AtmosphereOverlay />);
    expect(container.querySelector('#atmosphere-overlay')?.tagName).toBe('VIDEO');
    expect(container.querySelector('video')!.hidden).toBe(false);
    expect(container.querySelector('canvas')).toBeNull();
  });
});
