// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const pluginLevel = vi.hoisted(() => ({ value: null as number | null }));
const tauri = vi.hoisted(() => ({ value: true }));

vi.mock('tauri-plugin-device-info-api', () => ({
  getBatteryInfo: vi.fn(async () => ({ level: pluginLevel.value, isCharging: null, health: null })),
}));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => tauri.value }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));

import { useCurrentBatteryStatus } from '@/app/reader/hooks/useCurrentBattery';

// What Chromium's navigator.getBattery() reports, resolved after `delay` ms. On a machine
// without a battery it reports the spec's default: full and charging.
const stubNavigatorBattery = (level: number, delay: number) => {
  const manager = {
    level,
    charging: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  Object.defineProperty(navigator, 'getBattery', {
    configurable: true,
    value: () => new Promise((resolve) => setTimeout(() => resolve(manager), delay)),
  });
};

describe('useCurrentBatteryStatus', () => {
  beforeEach(() => {
    tauri.value = true;
    pluginLevel.value = null;
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getBattery');
  });

  // A desktop PC: the device-info plugin finds no battery (level null), while Chromium
  // reports a full one. The footer showed an empty battery at 0.
  it.each([
    ['before', 0],
    ['after', 50],
  ])('shows no battery when the plugin finds none, navigator answering %s it', async (_, delay) => {
    stubNavigatorBattery(1, delay);
    const { result } = renderHook(() => useCurrentBatteryStatus(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(result.current).toBeNull();
  });

  // A webview without navigator.getBattery (WebKit), on a device with a battery.
  it("shows the plugin's level when the device has a battery", async () => {
    pluginLevel.value = 87;
    const { result } = renderHook(() => useCurrentBatteryStatus(true));
    await waitFor(() => expect(result.current).toBe(87));
  });

  it("shows navigator's level on the web", async () => {
    tauri.value = false;
    stubNavigatorBattery(0.42, 0);
    const { result } = renderHook(() => useCurrentBatteryStatus(true));
    await waitFor(() => expect(result.current).toBe(42));
  });
});
