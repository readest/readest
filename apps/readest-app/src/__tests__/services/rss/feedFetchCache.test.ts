// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/environment', () => ({
  isWebAppPlatform: () => true,
  isTauriAppPlatform: () => false,
  getAPIBaseUrl: () => '/api',
  getNodeAPIBaseUrl: () => '/node-api',
}));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

import { fetchFeedText } from '@/services/rss/feedClient';
import { guardedFetchText } from '@/services/rss/feedGuardedFetch';

// A feed on the web app's own origin is fetched directly (#8126). Like an OPDS
// feed there, it stays out of the service worker cache, while a proxied feed
// keeps the cache headers the proxy sets.
describe.each([
  ['fetchFeedText', fetchFeedText],
  ['guardedFetchText', guardedFetchText],
])('%s', (_name, fetchText) => {
  beforeAll(() => {
    // guardedFetchText refuses loopback hosts, so serve the app from a public one.
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
      'https://reader.example.com/library',
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for a same-origin feed not to be stored, and leaves a proxied one alone', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('<rss/>'));
    vi.stubGlobal('fetch', fetchMock);

    await fetchText('https://reader.example.com/feeds/blog.xml');
    await fetchText('https://blog.example.net/feed.xml');

    const [directUrl, directInit] = fetchMock.mock.calls[0]!;
    expect(directUrl).toBe('https://reader.example.com/feeds/blog.xml');
    expect(directInit.cache).toBe('no-store');
    const [proxyUrl, proxyInit] = fetchMock.mock.calls[1]!;
    expect(new URL(proxyUrl, window.location.href).pathname).toBe('/api/opds/proxy');
    expect(proxyInit.cache).not.toBe('no-store');
  });

  it('gives up on a site that never answers', async () => {
    vi.useFakeTimers();
    try {
      const silent = (_url: string, { signal }: RequestInit) =>
        new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      vi.stubGlobal('fetch', vi.fn(silent));
      const failed = vi.fn();
      void fetchText('https://blog.example.net/feed.xml').catch(failed);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(failed).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
