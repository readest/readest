import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  setSystemUIVisibility: vi.fn(async () => ({ success: true })),
}));

vi.mock('@/utils/bridge', () => mocks);

import { isLaunching, notifyLaunchReady } from '@/utils/launchReady';

describe('notifyLaunchReady', () => {
  const root = document.documentElement;
  let frames: FrameRequestCallback[];

  const flushFrame = () => {
    const callbacks = frames;
    frames = [];
    callbacks.forEach((callback) => callback(0));
  };

  beforeEach(() => {
    mocks.setSystemUIVisibility.mockClear();
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    root.removeAttribute('data-launching');
  });

  it('shows the page at once and ends the loading dots after two frames, once', () => {
    root.setAttribute('data-launching', '');
    notifyLaunchReady();
    expect(isLaunching()).toBe(false);
    notifyLaunchReady();
    expect(frames).toHaveLength(1);
    flushFrame();
    expect(mocks.setSystemUIVisibility).not.toHaveBeenCalled();
    flushFrame();
    expect(mocks.setSystemUIVisibility).toHaveBeenCalledTimes(1);
    expect(mocks.setSystemUIVisibility).toHaveBeenCalledWith({ launchReady: true });
  });

  it('does nothing on a device without the loading dots', () => {
    notifyLaunchReady();
    expect(frames).toHaveLength(0);
  });
});
