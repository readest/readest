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

const HOUR = 60 * 60 * 1000;
const NOW = 1_797_000_000_000;
const fetchMock = vi.fn();
beforeEach(() => {
  auth.token = 'a-token';
  auth.user = { id: 'user-1' };
  env.selfHosted = false;
  fetchMock
    .mockReset()
    .mockResolvedValue(Response.json({ used: 6.4321, total: 10, resetIn: 5 * HOUR }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('useAICredits', () => {
  it("shows this week's credits to one decimal, ending when the server says", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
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
      resetAt: NOW + 5 * HOUR,
    });
  });

  it('has no reset time before the week begins', async () => {
    fetchMock.mockResolvedValue(Response.json({ used: 0, total: 10, resetIn: null }));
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
    const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(NOW);
      fetchMock
        .mockReset()
        .mockResolvedValueOnce(Response.json({ used: 6.4321, total: 10, resetIn: HOUR }))
        .mockResolvedValueOnce(Response.json({ used: 0, total: 10, resetIn: null }));
    });

    it("asks again then, for the new week's credits", async () => {
      const { result } = renderHook(() => useAICredits());
      await flush();
      expect(result.current).toMatchObject({ used: 6.4, resetAt: NOW + HOUR });

      await act(() => vi.advanceTimersByTimeAsync(HOUR - 1000));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(result.current).toMatchObject({ used: 0, resetAt: undefined });
    });

    // The server says how long the week has left, so a device clock that is
    // off can't make the page ask (or give up) while the week still runs.
    it('times the end by the server, whatever the device clock says', async () => {
      vi.setSystemTime(NOW + 3 * HOUR);
      const { result } = renderHook(() => useAICredits());
      await flush();
      expect(result.current).toMatchObject({ resetAt: NOW + 4 * HOUR });

      await act(() => vi.advanceTimersByTimeAsync(HOUR - 1000));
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
        .mockResolvedValueOnce(Response.json({ used: 6.4321, total: 10, resetIn: HOUR }))
        .mockImplementationOnce(reply);
      const { result } = renderHook(() => useAICredits());
      await flush();
      expect(result.current).toMatchObject({ used: 6.4, resetAt: NOW + HOUR });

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
