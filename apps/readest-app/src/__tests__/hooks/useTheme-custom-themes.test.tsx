// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ settings: { settings: {} as object } }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => h.settings }));
vi.mock('@/hooks/useSafeAreaInsets', () => ({
  useSafeAreaInsets: () => ({ onUpdateInsets: vi.fn() }),
}));

import { useTheme } from '@/hooks/useTheme';

// The windows share this list, and an open book repaints when it changes.
describe('the custom themes useTheme stores', () => {
  const stored = JSON.stringify([{ name: 'moss' }]);
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('are left alone by a window that has not loaded its settings', () => {
    localStorage.setItem('customThemes', stored);
    h.settings = { settings: {} };
    renderHook(() => useTheme());
    expect(localStorage.getItem('customThemes')).toBe(stored);
  });

  it('are emptied once the settings have none', () => {
    localStorage.setItem('customThemes', stored);
    h.settings = { settings: { globalReadSettings: { customThemes: [] } } };
    renderHook(() => useTheme());
    expect(localStorage.getItem('customThemes')).toBe('[]');
  });
});
