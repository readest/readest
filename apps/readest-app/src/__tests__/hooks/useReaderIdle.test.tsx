import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useReaderIdle } from '@/app/reader/hooks/useReaderIdle';
import { setBookProgress } from '@/store/readerProgressStore';
import type { BookProgress } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

const MINUTE = 60_000;
const wait = (minutes: number) => act(() => vi.advanceTimersByTime(minutes * MINUTE));

describe('useReaderIdle', () => {
  beforeEach(() => void vi.useFakeTimers());

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('is idle after 15 minutes without a touch or a page turn', () => {
    const { result } = renderHook(() => useReaderIdle(true));
    wait(14);
    expect(result.current).toBe(false);
    wait(1);
    expect(result.current).toBe(true);
  });

  it.each([
    ['a touch', () => window.dispatchEvent(new Event('pointerdown'))],
    ['a key', () => window.dispatchEvent(new Event('keydown'))],
    [
      'a touch on the page of the book',
      () =>
        window.dispatchEvent(
          new MessageEvent('message', { data: { type: 'iframe-touchstart', bookKey: 'a-1' } }),
        ),
    ],
    [
      'a new position, such as by automatic scrolling or the volume keys',
      () => setBookProgress('a-1', { location: `cfi-${Date.now()}` } as BookProgress),
    ],
    [
      'a volume key',
      () => void eventDispatcher.dispatch('native-key-down', { keyName: 'VolumeDown' }),
    ],
    ['coming back to the app', () => document.dispatchEvent(new Event('visibilitychange'))],
  ])('counts %s as reading', (_name, act_) => {
    const { result } = renderHook(() => useReaderIdle(true));
    wait(14);
    act(() => void act_());
    wait(14);
    expect(result.current).toBe(false);
    wait(1);
    expect(result.current).toBe(true);
    act(() => void act_());
    expect(result.current).toBe(false);
  });

  it('does not watch while the setting is off', () => {
    const { result } = renderHook(() => useReaderIdle(false));
    wait(60);
    expect(result.current).toBe(false);
  });
});
