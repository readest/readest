import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  roles: undefined as { characters: unknown[] } | undefined,
  sync: vi.fn(async (..._args: unknown[]) => false),
  onActive: (_isActive: boolean) => {},
}));
const appService = {};
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (state: unknown) => unknown) =>
    select({ getViewSettings: () => ({ ttsRoles: h.roles }) }),
}));
vi.mock('@/services/tts/speakerSync', () => ({ syncBookSpeakers: h.sync }));
vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({
  useWindowActiveChanged: (callback: (isActive: boolean) => void) => {
    h.onActive = callback;
  },
}));

import { useSpeakerSync } from '@/app/reader/hooks/useSpeakerSync';

describe('syncing who speaks in the open book', () => {
  beforeEach(() => {
    h.sync.mockReset().mockResolvedValue(false);
    h.roles = { characters: [{ id: 't' }] };
  });

  test('a book without characters asks nothing, until some arrive', async () => {
    h.roles = undefined;
    const { rerender, unmount } = renderHook(() => useSpeakerSync('b1-view', false));
    act(() => h.onActive(false));
    expect(h.sync).not.toHaveBeenCalled();
    h.roles = { characters: [{ id: 't' }] };
    rerender();
    expect(h.sync).toHaveBeenCalledExactlyOnceWith(appService, 'b1', true);
    unmount();
    expect(h.sync).toHaveBeenLastCalledWith(appService, 'b1', false);
  });

  test('looks for what others found on opening and coming back, and sends on leaving', () => {
    const { unmount } = renderHook(() => useSpeakerSync('b1-view', false));
    act(() => h.onActive(false));
    act(() => h.onActive(true));
    unmount();
    expect(h.sync.mock.calls.map(([, , pull]) => pull)).toEqual([true, false, true, false]);
  });

  test('sends what a search found once it ends, without waiting for the reader to leave', () => {
    const { rerender } = renderHook(({ searching }) => useSpeakerSync('b1-view', searching), {
      initialProps: { searching: false },
    });
    h.sync.mockClear();
    rerender({ searching: true });
    expect(h.sync).not.toHaveBeenCalled();
    rerender({ searching: false });
    expect(h.sync).toHaveBeenCalledExactlyOnceWith(appService, 'b1', false);
  });

  test('tells when something new came in, for the lyrics to name it', async () => {
    h.sync.mockResolvedValueOnce(true);
    const { result } = renderHook(() => useSpeakerSync('b1-view', false));
    const before = result.current;
    await waitFor(() => expect(result.current).not.toBe(before));
    const after = result.current;
    await act(async () => h.onActive(true));
    expect(result.current).toBe(after);
  });
});
