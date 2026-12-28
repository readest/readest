// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const { env, active } = vi.hoisted(() => ({
  env: { appService: {} as object | null },
  active: { onChange: (_isActive: boolean) => {} },
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({
  useWindowActiveChanged: (onChange: (isActive: boolean) => void) => {
    active.onChange = onChange;
  },
}));

import { useFontFolders } from '@/hooks/useFontFolders';
import { useCustomFontStore } from '@/store/customFontStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

const scanFontFolders = vi.fn(async () => {});
const setFolders = (fontFolders?: string[]) =>
  useSettingsStore.setState({ settings: { fontFolders } as SystemSettings });

beforeEach(() => {
  env.appService = {};
  useCustomFontStore.setState({ scanFontFolders });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('reads the folders at launch, when they change and when the app comes back', () => {
  setFolders(['/a']);
  renderHook(() => useFontFolders());
  expect(scanFontFolders).toHaveBeenLastCalledWith(env.appService, ['/a']);

  act(() => setFolders(['/a', '/b']));
  expect(scanFontFolders).toHaveBeenLastCalledWith(env.appService, ['/a', '/b']);
  expect(scanFontFolders).toHaveBeenCalledTimes(2);

  active.onChange(false);
  expect(scanFontFolders).toHaveBeenCalledTimes(2);
  active.onChange(true);
  expect(scanFontFolders).toHaveBeenCalledTimes(3);
});

test('does nothing without font folders', () => {
  setFolders(undefined);
  renderHook(() => useFontFolders());
  active.onChange(true);
  expect(scanFontFolders).not.toHaveBeenCalled();
});
