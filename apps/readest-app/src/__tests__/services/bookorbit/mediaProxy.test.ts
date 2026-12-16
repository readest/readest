// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookOrbitClient } from '@/services/bookorbit/client';

const mocks = vi.hoisted(() => ({
  getMediaProxyBase: vi.fn(),
  createBookOrbitClient: vi.fn(),
}));

vi.mock('@/services/audiobook/mediaProxy', () => ({
  getMediaProxyBase: mocks.getMediaProxyBase,
  proxiedMediaUrl: (base: string, upstreamUrl: string) =>
    `${base}/media?u=${encodeURIComponent(upstreamUrl)}`,
}));

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: mocks.createBookOrbitClient,
}));

import {
  openBookOrbitMediaProxy,
  PROXY_REFRESH_MS,
  refreshBookOrbitMediaProxy,
  stopBookOrbitMediaProxyRefresh,
} from '@/services/bookorbit/mediaProxy';

const makeClient = (overrides?: Partial<BookOrbitClient>): BookOrbitClient =>
  ({
    serverUrl: 'https://books.example/bookorbit',
    accessToken: 'tok-1',
    customHeaders: { 'X-Proxy': '1' },
    allowSelfSignedCert: false,
    refreshAccessToken: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as unknown as BookOrbitClient;

describe('bookorbit/mediaProxy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.getMediaProxyBase.mockReset();
    mocks.createBookOrbitClient.mockReset();
    mocks.getMediaProxyBase.mockResolvedValue('http://127.0.0.1:41234/s3cret');
  });

  afterEach(() => {
    stopBookOrbitMediaProxyRefresh();
    vi.useRealTimers();
  });

  it.each([
    [
      'https://books.example',
      '/api/v1/audiobooks/1/assets/a/content',
      'https://books.example/api/v1/audiobooks/1/assets/a/content',
    ],
    [
      'https://books.example/bookorbit/',
      '/api/v1/audiobooks/1/assets/a/content',
      'https://books.example/bookorbit/api/v1/audiobooks/1/assets/a/content',
    ],
    [
      'https://books.example/nested/sub///?q=1#frag',
      'api/v1/audiobooks/1/assets/a/content',
      'https://books.example/nested/sub/api/v1/audiobooks/1/assets/a/content',
    ],
  ])('preserves subpath URLs for %s + %s', async (serverUrl, contentPath, expectedUpstream) => {
    const client = makeClient({ serverUrl });

    const buildUrl = await openBookOrbitMediaProxy(client);

    expect(buildUrl).not.toBeNull();
    expect(buildUrl!(contentPath)).toBe(
      `http://127.0.0.1:41234/s3cret/media?u=${encodeURIComponent(expectedUpstream)}`,
    );
    expect(mocks.getMediaProxyBase).toHaveBeenCalledWith({
      origin: 'https://books.example',
      authorization: 'Bearer tok-1',
      headers: { 'X-Proxy': '1' },
      allowSelfSignedCert: false,
    });
  });

  it('mints a token when empty and returns null on invalid URL, failed login, or unavailable proxy', async () => {
    const freshClient = makeClient({
      accessToken: '',
      refreshAccessToken: vi.fn().mockImplementation(async function (this: {
        accessToken: string;
      }) {
        this.accessToken = 'minted';
      }),
    });
    expect(await openBookOrbitMediaProxy(freshClient)).not.toBeNull();
    expect(freshClient.refreshAccessToken).toHaveBeenCalledTimes(1);

    expect(await openBookOrbitMediaProxy(makeClient({ serverUrl: 'not-a-url' }))).toBeNull();

    const failingLogin = makeClient({
      accessToken: '',
      refreshAccessToken: vi.fn().mockRejectedValue(new Error('503')),
    });
    expect(await openBookOrbitMediaProxy(failingLogin)).toBeNull();

    mocks.getMediaProxyBase.mockResolvedValueOnce(null);
    expect(await openBookOrbitMediaProxy(makeClient())).toBeNull();
  });

  it('dedupes concurrent refreshes per origin, isolates distinct origins, and cleans up in-flight map', async () => {
    let resolveA!: () => void;
    const clientA = makeClient({
      serverUrl: 'https://a.example/sub',
      refreshAccessToken: vi.fn(
        () =>
          new Promise<void>((r) => {
            resolveA = r;
          }),
      ),
    });
    const clientB = makeClient({ serverUrl: 'https://b.example/sub' });

    const p1 = refreshBookOrbitMediaProxy(clientA);
    const p2 = refreshBookOrbitMediaProxy(clientA);
    const pB = refreshBookOrbitMediaProxy(clientB);

    expect(await pB).toBe(true);
    expect(clientA.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(clientB.refreshAccessToken).toHaveBeenCalledTimes(1);

    resolveA();
    expect(await Promise.all([p1, p2])).toEqual([true, true]);
    expect(mocks.getMediaProxyBase).toHaveBeenCalledTimes(2);

    // Subsequent call after completion starts a fresh refresh.
    const nextClientA = makeClient({ serverUrl: 'https://a.example/sub' });
    expect(await refreshBookOrbitMediaProxy(nextClientA)).toBe(true);
    expect(nextClientA.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it('runs periodic refresh timer, stops cleanly on teardown, and returns false on errors', async () => {
    const scheduledClient = makeClient({ serverUrl: 'https://books.example/bo' });
    mocks.createBookOrbitClient.mockReturnValue(scheduledClient);

    await openBookOrbitMediaProxy(makeClient());
    mocks.getMediaProxyBase.mockClear();

    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);
    expect(scheduledClient.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.getMediaProxyBase).toHaveBeenCalledTimes(1);

    stopBookOrbitMediaProxyRefresh();
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS * 2);
    expect(scheduledClient.refreshAccessToken).toHaveBeenCalledTimes(1);

    mocks.createBookOrbitClient.mockReturnValue(null);
    expect(await refreshBookOrbitMediaProxy()).toBe(false);

    const errClient = makeClient({
      refreshAccessToken: vi.fn().mockRejectedValue(new Error('network')),
    });
    expect(await refreshBookOrbitMediaProxy(errClient)).toBe(false);
  });
});
