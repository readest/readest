// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFeedText } from '@/services/rss/feedClient';
import { assertFetchAllowed, guardedFetchText } from '@/services/rss/feedGuardedFetch';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('assertFetchAllowed', () => {
  it('allows public https/http hosts', () => {
    expect(() => assertFetchAllowed('https://feeds.feedburner.com/ruanyifeng')).not.toThrow();
    expect(() => assertFetchAllowed('http://www.ruanyifeng.com/blog/x.html')).not.toThrow();
  });
  it('blocks private/loopback/non-http', () => {
    expect(() => assertFetchAllowed('http://127.0.0.1/x')).toThrow();
    expect(() => assertFetchAllowed('http://192.168.1.1/admin')).toThrow();
    expect(() => assertFetchAllowed('file:///etc/passwd')).toThrow();
  });
});

it.each([
  ['Feed refresh', fetchFeedText],
  ['Guarded feed fetch', guardedFetchText],
] as const)('%s bypasses the browser cache for same-origin feeds', async (_name, readFeed) => {
  const url = new URL('https://reader.example.com/feed.xml');
  const fetch = vi.fn(async () => new Response('<rss/>'));
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  vi.stubGlobal('window', { fetch, location: { origin: url.origin } });

  await expect(readFeed(url.href)).resolves.toBe('<rss/>');

  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    url.href,
    expect.objectContaining({ method: 'GET', cache: 'no-store' }),
  );
});
