// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Android with button navigation (#9231): every page shows the buttons and is
 * laid out beside them, the reader shows them only with its toolbars and keeps
 * the whole screen. With gesture navigation (no insets) nothing is marked.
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

const root = document.documentElement;
const BUTTONS = { top: 0, right: 0, bottom: 48, left: 0 };

beforeEach(() => {
  useThemeStore.setState({ navigationBarInsets: BUTTONS });
  h.setSystemUIVisibility.mockClear();
});
afterEach(cleanup);

describe('useTheme with Android navigation buttons', () => {
  it('shows the buttons on a page that hides the status bar, and lays it out beside them', () => {
    renderHook(() => useTheme({ systemUIVisible: false }));
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ visible: false, navigationBarVisible: true }),
    );
    expect(root.dataset['navigationBar']).toBe('beside');
    expect(root.style.getPropertyValue('--navigation-bar-bottom')).toBe('48px');
  });

  it('marks the reader only while its toolbars show the buttons', () => {
    const { rerender, unmount } = renderHook(
      ({ toolbar }) =>
        useTheme({ systemUIVisible: true, navigationBarVisible: toolbar, themeScope: 'reader' }),
      { initialProps: { toolbar: false } },
    );
    // Always Show Status Bar is on: the buttons still stay hidden while reading.
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ visible: true, navigationBarVisible: false }),
    );
    expect(root.dataset['navigationBar']).toBeUndefined();

    rerender({ toolbar: true });
    expect(root.dataset['navigationBar']).toBe('over');
    unmount();
    expect(root.dataset['navigationBar']).toBeUndefined();
  });

  it('keeps the buttons when the app comes back with the reader toolbars open', () => {
    const { rerender } = renderHook(
      ({ toolbar }) => useTheme({ navigationBarVisible: toolbar, themeScope: 'reader' }),
      { initialProps: { toolbar: false } },
    );
    rerender({ toolbar: true });
    h.setSystemUIVisibility.mockClear();
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: true }),
    );
  });

  it('asks for the buttons again when they become known after the page is open', () => {
    useThemeStore.setState({ navigationBarInsets: null });
    renderHook(() => useTheme());
    h.setSystemUIVisibility.mockClear();
    act(() => useThemeStore.setState({ navigationBarInsets: BUTTONS }));
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: true }),
    );
  });

  it('marks nothing with gesture navigation', () => {
    useThemeStore.setState({ navigationBarInsets: null });
    renderHook(() => useTheme());
    expect(root.dataset['navigationBar']).toBeUndefined();
    expect(root.style.getPropertyValue('--navigation-bar-bottom')).toBe('');
  });
});
