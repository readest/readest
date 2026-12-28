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

  // iOS gives a finger drag over a video to the video, even with `pointer-events: none`.
  it.each([
    ['an iPhone', IPHONE, 5],
    ['an iPad, which calls itself a Mac', MAC, 5],
  ])('shows the frames of a hidden video on a canvas on %s', (_, userAgent, touchPoints) => {
    setDevice(userAgent, touchPoints);
    let showFrame: (() => void) | undefined;
    const cancel = vi.fn();
    // happy-dom has neither.
    Object.assign(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: (callback: () => void) => {
        showFrame = callback;
        return 7;
      },
      cancelVideoFrameCallback: cancel,
    });
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as RenderingContext);
    setupStores(true);

    const { container, unmount } = render(<AtmosphereOverlay />);
    const video = container.querySelector('video')!;
    expect(container.querySelector('#atmosphere-overlay')?.tagName).toBe('CANVAS');
    expect(video.hidden).toBe(true);
    showFrame?.();
    showFrame?.();
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(drawImage.mock.calls[0]![0]).toBe(video);

    unmount();
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it.each([
    ['a Mac', MAC, 0],
    ['Android', ANDROID, 5],
  ])('shows the video itself on %s', (_, userAgent, touchPoints) => {
    setDevice(userAgent, touchPoints);
    setupStores(true);
    const { container } = render(<AtmosphereOverlay />);
    expect(container.querySelector('#atmosphere-overlay')?.tagName).toBe('VIDEO');
    expect(container.querySelector('video')!.hidden).toBe(false);
    expect(container.querySelector('canvas')).toBeNull();
  });
});
