// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { SystemSettings } from '@/types/settings';

const env = vi.hoisted(() => ({ appService: {} }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/services/bookorbit/librarySync', () => ({ syncBookOrbitLibrary: vi.fn() }));
vi.mock('@/services/grimmory/librarySync', () => ({ syncGrimmoryLibrary: vi.fn() }));

import { useBookOrbitLibrarySync, useGrimmoryLibrarySync } from '@/hooks/useServerLibrarySync';
import { syncBookOrbitLibrary } from '@/services/bookorbit/librarySync';
import { syncGrimmoryLibrary } from '@/services/grimmory/librarySync';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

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

// A switch turned while the first sync still fetches the covers (#9995).
test.each([
  ['ends', () => {}],
  [
    'fails',
    () => {
      throw new Error('503');
    },
  ],
])('syncs once more when asked during a sync, after it %s', async (_, end) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useSettingsStore.setState({
    settings: { bookorbit: { enabled: true, syncLibrary: true } } as SystemSettings,
  });
  let finish = () => {};
  vi.mocked(syncBookOrbitLibrary).mockImplementationOnce(() =>
    new Promise<void>((resolve) => (finish = resolve)).then(end),
  );
  renderHook(() => useBookOrbitLibrarySync());
  await act(async () => useLibraryStore.setState({ libraryLoaded: true }));

  await act(async () => {
    await eventDispatcher.dispatch('sync-bookorbit-library', {});
    await eventDispatcher.dispatch('sync-bookorbit-library', {});
  });
  expect(syncBookOrbitLibrary).toHaveBeenCalledTimes(1);

  await act(async () => finish());
  expect(syncBookOrbitLibrary).toHaveBeenCalledTimes(2);
});

test('syncs Grimmory by itself, and only while its libraries are on the shelf (#10187)', async () => {
  const configure = (syncLibrary: boolean) =>
    useSettingsStore.setState({
      settings: { grimmory: { enabled: true, syncLibrary } } as SystemSettings,
    });
  configure(false);
  renderHook(() => useGrimmoryLibrarySync());
  await act(async () => useLibraryStore.setState({ libraryLoaded: true }));
  expect(syncGrimmoryLibrary).not.toHaveBeenCalled();

  configure(true);
  await act(async () => eventDispatcher.dispatch('sync-bookorbit-library', {}));
  expect(syncGrimmoryLibrary).not.toHaveBeenCalled();
  await act(async () => eventDispatcher.dispatch('sync-grimmory-library', {}));
  expect(syncGrimmoryLibrary).toHaveBeenCalledTimes(1);
  expect(syncBookOrbitLibrary).not.toHaveBeenCalled();
});
