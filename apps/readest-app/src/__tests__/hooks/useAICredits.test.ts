// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

// This week's AI credits change with every request, so they come from
// /api/ai/credits rather than the session's claims like storage and
// translation.

const auth = vi.hoisted(() => ({
  token: 'a-token' as string | null,
  user: { id: 'user-1' } as { id: string } | null,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/services/environment', () => ({ getAPIBaseUrl: () => '/api' }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options ? key.replace(/{{(\w+)}}/g, (_m, name) => String(options[name] ?? '')) : key,
}));
const env = vi.hoisted(() => ({ selfHosted: false }));
vi.mock('@/utils/access', () => ({ isSelfHosted: () => env.selfHosted }));

import { useAICredits } from '@/hooks/useAICredits';

const fetchMock = vi.fn();
beforeEach(() => {
  auth.token = 'a-token';
  auth.user = { id: 'user-1' };
  env.selfHosted = false;
  fetchMock
    .mockReset()
    .mockResolvedValue(Response.json({ used: 6.4321, total: 10, resetAt: 1_797_000_000_000 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('useAICredits', () => {
  it("shows this week's credits to one decimal, with when they reset", async () => {
    const { result } = renderHook(() => useAICredits());
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledWith('/api/ai/credits', {
      headers: { Authorization: 'Bearer a-token' },
    });
    expect(result.current).toEqual({
      name: 'AI Credits',
      tooltip: '64% of Weekly AI Credits Used.',
      used: 6.4,
      total: 10,
      unit: '',
      resetAt: 1_797_000_000_000,
    });
  });

  it('has no reset time before the week begins', async () => {
    fetchMock.mockResolvedValue(Response.json({ used: 0, total: 10, resetAt: null }));
    const { result } = renderHook(() => useAICredits());
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current).toMatchObject({ used: 0, total: 10, resetAt: undefined });
  });

  it('asks nothing on a self-hosted server, which has no Readest Cloud AI', async () => {
    env.selfHosted = true;
    const { result } = renderHook(() => useAICredits());
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it('shows nothing when the server can not say', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'boom' }, { status: 500 }));
    const { result } = renderHook(() => useAICredits());
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await settle();
    expect(result.current).toBeNull();
  });

  it("drops the row on sign-out and never shows another account's credits", async () => {
    const { result, rerender } = renderHook(() => useAICredits());
    await waitFor(() => expect(result.current).not.toBeNull());

    auth.token = null;
    auth.user = null;
    rerender();
    expect(result.current).toBeNull();

    fetchMock.mockReturnValue(new Promise(() => {}));
    auth.token = 'b-token';
    auth.user = { id: 'user-2' };
    rerender();
    expect(result.current).toBeNull();
  });

  describe('a page left open when the week ends', () => {
    const RESET = 1_797_000_000_000;
    const HOUR = 60 * 60 * 1000;
    const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(RESET - HOUR);
      fetchMock
        .mockResolvedValueOnce(Response.json({ used: 6.4321, total: 10, resetAt: RESET }))
        .mockResolvedValueOnce(Response.json({ used: 0, total: 10, resetAt: null }));
    });

    it("asks again then, for the new week's credits", async () => {
      const { result } = renderHook(() => useAICredits());
      await flush();
      expect(result.current).toMatchObject({ used: 6.4, resetAt: RESET });

      await act(() => vi.advanceTimersByTimeAsync(HOUR - 1000));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(result.current).toMatchObject({ used: 0, resetAt: undefined });
    });

    it('waits at least a minute when the device clock is ahead of the server', async () => {
      vi.setSystemTime(RESET + 1000);
      renderHook(() => useAICredits());
      await flush();
      await act(() => vi.advanceTimersByTimeAsync(59_000));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['an error', () => Promise.resolve(Response.json({ error: 'boom' }, { status: 500 }))],
      ['no network', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('shows the ended week when the request at its end gets %s', async (_name, reply) => {
      fetchMock.mockReset();
      fetchMock
        .mockResolvedValueOnce(Response.json({ used: 6.4321, total: 10, resetAt: RESET }))
        .mockImplementationOnce(reply);
      const { result } = renderHook(() => useAICredits());
      await flush();
      expect(result.current).toMatchObject({ used: 6.4, resetAt: RESET });

      await act(() => vi.advanceTimersByTimeAsync(HOUR));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(result.current).toMatchObject({ used: 0, total: 10, resetAt: undefined });
    });

    it('stops asking once the page is gone', async () => {
      const { unmount } = renderHook(() => useAICredits());
      await flush();
      unmount();
      await act(() => vi.advanceTimersByTimeAsync(2 * HOUR));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
