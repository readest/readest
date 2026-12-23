// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Android colours the launch window before the page exists, so the page reports
 * which theme the next launch opens in: the library's, or the system's ('auto').
 */

const h = vi.hoisted(() => ({
  setSystemUIVisibility: vi.fn(() => Promise.resolve({ success: true })),
  settings: { settings: {} },
  appService: { isMobileApp: true, isIOSApp: false, isAndroidApp: true },
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: h.appService }) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => h.settings }));
vi.mock('@/hooks/useSafeAreaInsets', () => ({
  useSafeAreaInsets: () => ({ onUpdateInsets: vi.fn() }),
}));
vi.mock('@/utils/bridge', () => ({
  getStatusBarHeight: vi.fn(() => Promise.resolve({ height: 0 })),
  setSystemUIVisibility: h.setSystemUIVisibility,
}));

import { useThemeStore } from '@/store/themeStore';
import { useTheme } from '@/hooks/useTheme';

const DEFAULTS = {
  themeMode: 'auto',
  readerThemeMode: 'auto',
  libraryThemeMode: null,
  ambientIsDarkMode: false,
  isDarkMode: false,
} as const;
const launchTheme = (request: { launchTheme: string }) => expect.objectContaining(request);

beforeEach(() => {
  useThemeStore.setState(DEFAULTS);
  h.setSystemUIVisibility.mockClear();
});
afterEach(() => {
  cleanup();
  useThemeStore.setState(DEFAULTS);
});

describe('the launch theme useTheme reports to Android', () => {
  it('leaves an automatic theme to the system', () => {
    renderHook(() => useTheme());
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(launchTheme({ launchTheme: 'auto' }));
  });

  it('reports a picked theme at once, even when it paints the same colours', () => {
    renderHook(() => useTheme());
    act(() => useThemeStore.setState({ readerThemeMode: 'light' }));
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(launchTheme({ launchTheme: 'light' }));
  });

  it("reports the library's own theme from the reader, as the app opens on the library", () => {
    useThemeStore.setState({ readerThemeMode: 'dark', libraryThemeMode: 'light' });
    renderHook(() => useTheme({ themeScope: 'reader' }));
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(launchTheme({ launchTheme: 'light' }));
  });

  it('reports what the ambient light last chose', () => {
    useThemeStore.setState({ readerThemeMode: 'ambient', ambientIsDarkMode: true });
    renderHook(() => useTheme());
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(launchTheme({ launchTheme: 'dark' }));
  });
});
