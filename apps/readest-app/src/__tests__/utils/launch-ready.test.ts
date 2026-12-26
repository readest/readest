import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  platform: 'android',
  setSystemUIVisibility: vi.fn(async () => ({ success: true })),
}));

vi.mock('@/utils/misc', () => ({
  getOSPlatform: () => mocks.platform,
}));

vi.mock('@/utils/bridge', () => ({
  setSystemUIVisibility: mocks.setSystemUIVisibility,
}));

import { isLaunchReadySignaled, notifyLaunchReady } from '@/utils/launchReady';

describe('notifyLaunchReady', () => {
  const origRAF = globalThis.requestAnimationFrame;
  let frames: FrameRequestCallback[];

  const flushFrame = () => {
    const callbacks = frames;
    frames = [];
    callbacks.forEach((callback) => callback(0));
  };

  beforeEach(() => {
    mocks.platform = 'android';
    mocks.setSystemUIVisibility.mockClear();
    vi.resetModules();
    frames = [];
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    };
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = origRAF;
  });

  it('signals launchReady once on Android after two animation frames', async () => {
    const mod = await import('@/utils/launchReady');
    expect(mod.isLaunchReadySignaled()).toBe(false);
    mod.notifyLaunchReady();
    expect(mod.isLaunchReadySignaled()).toBe(true);
    mod.notifyLaunchReady();
    expect(mocks.setSystemUIVisibility).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    flushFrame();
    expect(mocks.setSystemUIVisibility).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    flushFrame();
    expect(mocks.setSystemUIVisibility).toHaveBeenCalledTimes(1);
    expect(mocks.setSystemUIVisibility).toHaveBeenCalledWith({ launchReady: true });
  });

  it('does nothing on non-Android platforms', async () => {
    mocks.platform = 'ios';
    const { notifyLaunchReady: fn } = await import('@/utils/launchReady');
    fn();
    expect(mocks.setSystemUIVisibility).not.toHaveBeenCalled();
  });

  it('marks the launch as signaled once the top-level export is called', () => {
    expect(isLaunchReadySignaled()).toBe(false);
    notifyLaunchReady();
    expect(isLaunchReadySignaled()).toBe(true);
    flushFrame();
    expect(mocks.setSystemUIVisibility).not.toHaveBeenCalled();
    flushFrame();
    expect(mocks.setSystemUIVisibility).toHaveBeenCalledTimes(1);
  });
});
