// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { SystemSettings } from '@/types/settings';

const env = vi.hoisted(() => ({ appService: {} }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/services/bookorbit/librarySync', () => ({ syncBookOrbitLibrary: vi.fn() }));

import { useBookOrbitLibrarySync } from '@/hooks/useBookOrbitLibrarySync';
import { syncBookOrbitLibrary } from '@/services/bookorbit/librarySync';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';

beforeEach(() => {
  useLibraryStore.setState({ libraryLoaded: false });
  useSettingsStore.setState({ settings: {} as SystemSettings });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('waits for the library when the settings are there first', async () => {
  useSettingsStore.setState({
    settings: { bookorbit: { enabled: true, syncLibrary: true } } as SystemSettings,
  });
  renderHook(() => useBookOrbitLibrarySync());
  expect(syncBookOrbitLibrary).not.toHaveBeenCalled();

  await act(async () => useLibraryStore.setState({ libraryLoaded: true }));
  expect(syncBookOrbitLibrary).toHaveBeenCalledTimes(1);
});

// The app service is ready before the settings and the library are loaded.
test('syncs once the library has loaded, not five minutes later', async () => {
  renderHook(() => useBookOrbitLibrarySync());
  expect(syncBookOrbitLibrary).not.toHaveBeenCalled();

  await act(async () => {
    useSettingsStore.setState({
      settings: { bookorbit: { enabled: true, syncLibrary: true } } as SystemSettings,
    });
    useLibraryStore.setState({ libraryLoaded: true });
  });
  expect(syncBookOrbitLibrary).toHaveBeenCalledTimes(1);
});
