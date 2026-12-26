import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/opds/proxy/route';

// A web OPDS download that loses its connection asks the proxy for the rest
// of the file (#8128). The proxy has to pass the range request on and answer
// with the upstream's 206.

const BOOK = 'http://calibre.lan/get/epub/1';

const proxyReq = (stream: boolean, headers: Record<string, string> = {}) =>
  new NextRequest(
    `https://web.readest.com/api/opds/proxy?url=${encodeURIComponent(BOOK)}&stream=${stream}`,
    { headers },
  );

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('READEST_TRUSTED_PRIVATE_HOSTS', 'calibre.lan,cdn.lan');
  fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const upstreamHeaders = (i: number) => new Headers(fetchSpy.mock.calls[i]?.[1]?.headers);

describe('OPDS proxy range requests (#8128)', () => {
  it.each([
    ['a buffered', false, '4'],
    ['a streamed', true, String(2 * 1024 * 1024)],
  ])('passes the range on and answers 206 for %s download', async (_label, stream, length) => {
    fetchSpy.mockResolvedValueOnce(
      new Response(new Uint8Array([5, 6, 7, 8]), {
        status: 206,
        headers: {
          'Content-Type': 'application/epub+zip',
          'Content-Length': length,
          'Content-Range': 'bytes 4-7/8',
          ETag: '"v1"',
        },
      }),
    );

    const res = await GET(proxyReq(stream, { Range: 'bytes=4-', 'If-Range': '"v1"' }));

    expect(upstreamHeaders(0).get('Range')).toBe('bytes=4-');
    expect(upstreamHeaders(0).get('If-Range')).toBe('"v1"');
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 4-7/8');
    expect(res.headers.get('ETag')).toBe('"v1"');
  });

  it('keeps the range across a redirect to another origin', async () => {
    fetchSpy
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: 'http://cdn.lan/book.epub' } }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([5, 6, 7, 8]), { status: 206 }));

    await GET(proxyReq(true, { Range: 'bytes=4-', 'If-Range': '"v1"' }));

    expect(upstreamHeaders(1).get('Range')).toBe('bytes=4-');
    expect(upstreamHeaders(1).get('If-Range')).toBe('"v1"');
  });

  // fetch decodes the body, so the upstream's validators and byte ranges no
  // longer describe what the client receives.
  it('drops the validators of a content-encoded body', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: {
          'Content-Encoding': 'gzip',
          ETag: '"v1"',
          'Last-Modified': 'Wed, 02 Dec 2026 10:00:00 GMT',
          'Accept-Ranges': 'bytes',
        },
      }),
    );

    const res = await GET(proxyReq(true));

    expect(res.status).toBe(200);
    expect(res.headers.get('ETag')).toBeNull();
    expect(res.headers.get('Last-Modified')).toBeNull();
    expect(res.headers.get('Accept-Ranges')).toBeNull();
  });
});
