// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SystemSettings } from '@/types/settings';
import { DEFAULT_BOOKORBIT_SETTINGS, DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const mockSyncBookOrbitLibrary = vi.hoisted(() => vi.fn().mockResolvedValue(2));
const mockAppService = vi.hoisted(() => ({ current: {} as unknown }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: mockAppService.current }),
}));

vi.mock('@/services/bookorbit/librarySync', () => ({
  syncBookOrbitLibrary: (...args: unknown[]) => mockSyncBookOrbitLibrary(...args),
}));

import { useBookOrbitLibrarySync } from '@/hooks/useBookOrbitLibrarySync';

describe('useBookOrbitLibrarySync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSyncBookOrbitLibrary.mockClear();
    mockAppService.current = { saveLibraryBooks: vi.fn() };
    useLibraryStore.setState({ libraryLoaded: true });
    useSettingsStore.setState({
      settings: {
        ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
        bookorbit: {
          ...DEFAULT_BOOKORBIT_SETTINGS,
          serverUrl: 'https://bookorbit.example.com',
          username: 'alice',
          password: 'secret',
          userkey: 'uk',
          enabled: true,
          syncLibrary: true,
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('auto-syncs on mount, responds to sync-bookorbit-library event, and polls every 5 minutes', async () => {
    const { unmount } = renderHook(() => useBookOrbitLibrarySync());

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(1);

    await act(async () => {
      eventDispatcher.dispatch('sync-bookorbit-library');
      await Promise.resolve();
    });
    expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(5 * 60 * 1000);
      await Promise.resolve();
    });
    expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(3);

    unmount();

    // After unmount, events and timers should no longer trigger sync.
    await act(async () => {
      eventDispatcher.dispatch('sync-bookorbit-library');
      vi.advanceTimersByTime(5 * 60 * 1000);
      await Promise.resolve();
    });
    expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(3);
  });

  it('waits for libraryLoaded before syncing on cold start', async () => {
    useLibraryStore.setState({ libraryLoaded: false });
    const { rerender } = renderHook(() => useBookOrbitLibrarySync());

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockSyncBookOrbitLibrary).not.toHaveBeenCalled();

    useLibraryStore.setState({ libraryLoaded: true });
    rerender();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(1);
  });

  it('does not sync when syncLibrary or enabled is false or username is missing', async () => {
    useSettingsStore.setState({
      settings: {
        ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
        bookorbit: {
          ...DEFAULT_BOOKORBIT_SETTINGS,
          serverUrl: 'https://bookorbit.example.com',
          username: 'alice',
          password: 'secret',
          enabled: true,
          syncLibrary: false,
        },
      },
    });

    const { result } = renderHook(() => useBookOrbitLibrarySync());
    await act(async () => {
      await result.current.checkBookOrbitLibrary();
    });
    expect(mockSyncBookOrbitLibrary).not.toHaveBeenCalled();

    useSettingsStore.setState({
      settings: {
        ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
        bookorbit: {
          ...DEFAULT_BOOKORBIT_SETTINGS,
          serverUrl: 'https://bookorbit.example.com',
          username: 'alice',
          password: 'secret',
          enabled: false,
          syncLibrary: true,
        },
      },
    });
    await act(async () => {
      await result.current.checkBookOrbitLibrary();
    });
    expect(mockSyncBookOrbitLibrary).not.toHaveBeenCalled();

    useSettingsStore.setState({
      settings: {
        ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
        bookorbit: {
          ...DEFAULT_BOOKORBIT_SETTINGS,
          serverUrl: 'https://bookorbit.example.com',
          username: '',
          password: 'secret',
          enabled: true,
          syncLibrary: true,
        },
      },
    });
    await act(async () => {
      await result.current.checkBookOrbitLibrary();
    });
    expect(mockSyncBookOrbitLibrary).not.toHaveBeenCalled();
  });

  it('re-runs checkBookOrbitLibrary when libraryIds changes and catches sync rejections', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockSyncBookOrbitLibrary
        .mockResolvedValueOnce(1)
        .mockRejectedValueOnce(new Error('network down'))
        .mockResolvedValue(2);
      useSettingsStore.setState({
        settings: {
          ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
          bookorbit: {
            ...DEFAULT_BOOKORBIT_SETTINGS,
            serverUrl: 'https://bookorbit.example.com',
            username: 'alice',
            password: 'secret',
            enabled: true,
            syncLibrary: true,
            libraryIds: [1],
          },
        },
      });

      const { result, rerender } = renderHook(() => useBookOrbitLibrarySync());
      await act(async () => {
        await Promise.resolve();
      });
      expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(1);

      await act(async () => {
        await expect(result.current.checkBookOrbitLibrary()).resolves.toBeUndefined();
      });
      expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(2);
      expect(errorSpy).toHaveBeenCalledWith('BookOrbit library sync error:', expect.any(Error));

      await act(async () => {
        useSettingsStore.setState((s) => ({
          settings: {
            ...s.settings,
            bookorbit: { ...s.settings.bookorbit, libraryIds: [1, 2] },
          },
        }));
        rerender();
        await Promise.resolve();
      });
      expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(3);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('syncs when configured with apiKey only (no username or password)', async () => {
    useSettingsStore.setState({
      settings: {
        ...(DEFAULT_SYSTEM_SETTINGS as SystemSettings),
        bookorbit: {
          ...DEFAULT_BOOKORBIT_SETTINGS,
          serverUrl: 'https://bookorbit.example.com',
          username: '',
          password: '',
          apiKey: 'bo-api-key',
          enabled: true,
          syncLibrary: true,
        },
      },
    });
    const { result } = renderHook(() => useBookOrbitLibrarySync());
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.checkBookOrbitLibrary();
    });
    expect(mockSyncBookOrbitLibrary).toHaveBeenCalledTimes(2);
  });
});
