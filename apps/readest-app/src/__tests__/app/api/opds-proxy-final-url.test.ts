import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/opds/proxy/route';

// The proxy follows redirects, so the browser never sees where a feed came
// from. A link like `search?q=x` is relative to that address.

const START = 'http://calibre.lan/opds';
const load = (locations: string[], feedHeaders: Record<string, string> = {}) => {
  const fetchSpy = vi.fn();
  for (const Location of locations) {
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 301, headers: { Location } }));
  }
  fetchSpy.mockResolvedValueOnce(
    new Response('<feed/>', {
      headers: { 'Content-Type': 'application/atom+xml', ...feedHeaders },
    }),
  );
  vi.stubGlobal('fetch', fetchSpy);
  return GET(
    new NextRequest(
      `https://web.readest.com/api/opds/proxy?url=${encodeURIComponent(START)}&stream=false`,
    ),
  );
};

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('READEST_TRUSTED_PRIVATE_HOSTS', 'calibre.lan,new.lan');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('OPDS proxy redirects', () => {
  it.each([
    ['a trailing slash', ['/opds/'], 'http://calibre.lan/opds/'],
    ['another path', ['/library/index'], 'http://calibre.lan/library/index'],
    [
      'another path on another host',
      ['https://new.lan/opds', 'catalog/index.xml'],
      'https://new.lan/catalog/index.xml',
    ],
  ])('reports the address of a feed that moved to %s', async (_name, locations, final) => {
    const res = await load(locations);
    expect(res.headers.get('X-Final-URL')).toBe(final);
    // Some feeds come through the proxy on another origin.
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('X-Final-URL');
  });

  // Links still resolve to the address they had, which is how a downloaded book
  // is recognised.
  it.each([
    ['without a redirect', []],
    ['on the same path over https', ['https://calibre.lan/opds']],
    ['on the same path of another host', ['https://new.lan/opds']],
  ])('reports nothing for a feed %s', async (_name, locations) => {
    const res = await load(locations);
    expect(res.status).toBe(200);
    expect(res.headers.has('X-Final-URL')).toBe(false);
  });

  it('ignores an address the server names itself', async () => {
    const claimed = { 'X-Final-URL': 'https://other.example/' };
    const kept = await load([], claimed);
    expect(kept.headers.has('X-Final-URL')).toBe(false);
    const moved = await load(['/opds/'], claimed);
    expect(moved.headers.get('X-Final-URL')).toBe('http://calibre.lan/opds/');
  });

  it('keeps the headers the server exposes', async () => {
    const res = await load(['/opds/'], { 'Access-Control-Expose-Headers': 'ETag' });
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('ETag, X-Final-URL');
  });
});
