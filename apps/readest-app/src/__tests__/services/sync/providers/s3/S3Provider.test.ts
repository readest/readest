import { describe, expect, test, vi } from 'vitest';
import { AwsV4Signer } from 'aws4fetch';
import { createS3Provider, type S3FetchFn } from '@/services/sync/providers/s3/S3Provider';
import { FileSyncError } from '@/services/sync/file/provider';
import { runSemanticContract } from '@/__tests__/services/sync/file/providerSemanticContract';

const config = {
  endpoint: 'https://acc.r2.cloudflarestorage.com',
  region: 'auto',
  bucket: 'readest',
  accessKeyId: 'AKID',
  secretAccessKey: 'SECRET',
};

const xml = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { 'content-type': 'application/xml' } });
const text = (body: string, status = 200): Response => new Response(body, { status });

const emptyList = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>`;

const listPage = (opts: {
  prefixes?: string[];
  keys?: { key: string; size?: number; modified?: string }[];
  next?: string;
}): string => `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
  ${opts.next ? `<NextContinuationToken>${opts.next}</NextContinuationToken>` : ''}
  ${(opts.prefixes ?? []).map((p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`).join('')}
  ${(opts.keys ?? [])
    .map(
      (k) =>
        `<Contents><Key>${k.key}</Key><Size>${k.size ?? 0}</Size><LastModified>${
          k.modified ?? '2026-01-01T00:00:00.000Z'
        }</LastModified></Contents>`,
    )
    .join('')}
</ListBucketResult>`;

interface Harness {
  provider: ReturnType<typeof createS3Provider>;
  fetchMock: ReturnType<typeof vi.fn>;
  sleep: ReturnType<typeof vi.fn>;
  url: (n: number) => string;
  method: (n: number) => string | undefined;
  headers: (n: number) => Record<string, string>;
}

const makeS3 = (): Harness => {
  const fetchMock = vi.fn();
  const sleep = vi.fn(async () => {});
  const provider = createS3Provider(config, fetchMock as unknown as S3FetchFn, {
    sleep: sleep as unknown as (ms: number) => Promise<void>,
  });
  return {
    provider,
    fetchMock,
    sleep,
    url: (n) => fetchMock.mock.calls[n]?.[0] as string,
    method: (n) => (fetchMock.mock.calls[n]?.[1] as RequestInit | undefined)?.method,
    headers: (n) =>
      ((fetchMock.mock.calls[n]?.[1] as RequestInit | undefined)?.headers ?? {}) as Record<
        string,
        string
      >,
  };
};

// S3 must satisfy the same semantics as WebDAV / Drive. Absent paths are a
// 404 for object ops but an empty 200 listing for deleteDir's prefix scan,
// so the staged response dispatches on the request shape.
runSemanticContract('S3Provider', () => {
  const fetchMock = vi.fn();
  return {
    makeProvider: () =>
      createS3Provider(config, fetchMock as unknown as S3FetchFn, { sleep: async () => {} }),
    stageAbsent: () =>
      fetchMock.mockImplementationOnce(async (url: string) =>
        url.includes('list-type=2') ? xml(emptyList) : new Response(null, { status: 404 }),
      ),
    stageAuthFailure: () => fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 })),
  };
});

// Alibaba OSS, Tencent COS and Volcengine/BytePlus TOS refuse a bucket in the
// path, for all buckets or only the newer ones, with a 403 that reads like bad keys.
describe('S3Provider — bucket in the host name', () => {
  const urlOf = async (endpoint: string, bucket: string): Promise<string> => {
    const fetchMock = vi.fn(async (_url: string) => text('X'));
    const provider = createS3Provider(
      { ...config, endpoint, bucket },
      fetchMock as unknown as S3FetchFn,
    );
    await provider.readText('/Readest/library.json');
    return fetchMock.mock.calls[0]![0];
  };

  test.each([
    ['https://oss-cn-hangzhou.aliyuncs.com', 'books.oss-cn-hangzhou.aliyuncs.com'],
    ['https://s3.oss-cn-hangzhou.aliyuncs.com/', 'books.s3.oss-cn-hangzhou.aliyuncs.com'],
    ['https://oss-accelerate.aliyuncs.com', 'books.oss-accelerate.aliyuncs.com'],
    ['https://cos.ap-guangzhou.myqcloud.com', 'books.cos.ap-guangzhou.myqcloud.com'],
    ['https://tos-s3-cn-beijing.volces.com', 'books.tos-s3-cn-beijing.volces.com'],
    ['https://tos-s3-ap-southeast-1.bytepluses.com', 'books.tos-s3-ap-southeast-1.bytepluses.com'],
  ])('%s', async (endpoint, host) => {
    expect(await urlOf(endpoint, 'books')).toBe(`https://${host}/Readest/library.json`);
  });

  test.each([
    ['https://books.s3.oss-cn-hangzhou.aliyuncs.com', 'books'],
    ['https://Books.s3.oss-cn-hangzhou.aliyuncs.com', 'books'],
    ['https://books.s3.oss-cn-hangzhou.aliyuncs.com', 'Books'],
    ['https://books.s3.oss-cn-hangzhou.aliyuncs.com', '.'],
  ])('%s with bucket "%s" is used as it is', async (endpoint, bucket) => {
    expect(await urlOf(endpoint, bucket)).toBe(
      'https://books.s3.oss-cn-hangzhou.aliyuncs.com/Readest/library.json',
    );
  });

  test('a bucket named like the service host is still added', async () => {
    expect(await urlOf('https://oss-cn-hangzhou.aliyuncs.com', 'oss-cn-hangzhou')).toBe(
      'https://oss-cn-hangzhou.oss-cn-hangzhou.aliyuncs.com/Readest/library.json',
    );
  });

  test.each([
    'https://acc.r2.cloudflarestorage.com',
    'https://s3.us-east-1.amazonaws.com',
    'https://s3.cn-east-1.qiniucs.com',
    'http://192.168.1.10:9000',
    'https://minio.cn-hangzhou.alb.aliyuncs.com',
    'https://oss-cn-hangzhou.aliyuncs.com.example.com',
  ])('%s keeps the bucket in the path', async (endpoint) => {
    expect(await urlOf(endpoint, 'books')).toBe(`${endpoint}/books/Readest/library.json`);
  });

  test('lists over the bucket host with the path that was signed', async () => {
    const fetchMock = vi.fn(async (_url: string) => xml(emptyList));
    const provider = createS3Provider(
      { ...config, endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', bucket: 'books' },
      fetchMock as unknown as S3FetchFn,
    );
    await provider.list('/Readest');
    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(url.host).toBe('books.oss-cn-hangzhou.aliyuncs.com');
    expect(url.pathname).toBe('/');
    expect(url.searchParams.get('prefix')).toBe('Readest/');
  });
});

describe('S3Provider — transport', () => {
  test('readText GETs the path-style object URL with a SigV4 authorization', async () => {
    const h = makeS3();
    h.fetchMock.mockResolvedValueOnce(text('HELLO'));

    expect(await h.provider.readText('/Readest/library.json')).toBe('HELLO');
    expect(h.url(0)).toBe('https://acc.r2.cloudflarestorage.com/readest/Readest/library.json');
    expect(h.method(0)).toBe('GET');
    expect(h.headers(0)['authorization']).toContain('AWS4-HMAC-SHA256');
  });

  test('percent-encodes unicode key segments', async () => {
    const h = makeS3();
    h.fetchMock.mockResolvedValueOnce(text('X'));

    await h.provider.readText('/Readest/books/h1/白夜行.epub');
    expect(h.url(0)).toContain(`/readest/Readest/books/h1/${encodeURIComponent('白夜行.epub')}`);
  });

  // SigV4 signs the RFC 3986 form of the path, where `!'()*` are `%21%27%28%29%2A`.
  // AWS/R2 re-canonicalize the received path so a raw `(` on the wire still
  // verifies, but Qiniu Kodo (#5839) does not re-canonicalize a path that
  // already contains percent-encoding, so the wire path must already match.
  test('sends keys with sub-delims in SigV4 canonical (RFC 3986) form', async () => {
    const h = makeS3();
    h.fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await h.provider.head("/Readest/books/h1/测试(test)*!'.epub");
    const objectUrl = h.url(0);
    expect(new URL(objectUrl).pathname).toBe(
      '/readest/Readest/books/h1/%E6%B5%8B%E8%AF%95%28test%29%2A%21%27.epub',
    );
    // The invariant the fix rests on: the path on the wire is the path that was signed.
    const signerFor = (url: string) =>
      new AwsV4Signer({ url, method: 'HEAD', service: 's3', ...config });
    expect(new URL(objectUrl).pathname).toBe(signerFor(objectUrl).encodedPath);

    // Same rule for query values: the canonical query string is RFC 3986 too.
    h.fetchMock.mockResolvedValueOnce(xml(emptyList));
    await h.provider.list('/Readest/(dir)');
    const listUrl = h.url(1);
    expect(new URL(listUrl).search).toContain('prefix=Readest%2F%28dir%29%2F');
    expect(new URL(listUrl).search.slice(1).split('&').sort().join('&')).toBe(
      signerFor(listUrl).encodedSearch,
    );
  });

  test('head returns size and the ETag stripped of quotes', async () => {
    const h = makeS3();
    h.fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 200,
        headers: { 'content-length': '123', etag: '"abc123"' },
      }),
    );

    expect(await h.provider.head('/Readest/library.json')).toEqual({ size: 123, etag: 'abc123' });
    expect(h.method(0)).toBe('HEAD');
  });

  test('list maps CommonPrefixes to dirs and Contents to files, draining pages', async () => {
    const h = makeS3();
    h.fetchMock
      .mockResolvedValueOnce(xml(listPage({ prefixes: ['Readest/books/h1/'], next: 'tok-2' })))
      .mockResolvedValueOnce(
        xml(listPage({ keys: [{ key: 'Readest/books/library.json', size: 42 }] })),
      );

    const entries = await h.provider.list('/Readest/books');

    expect(h.url(0)).toContain('list-type=2');
    expect(h.url(0)).toContain(`prefix=${encodeURIComponent('Readest/books/')}`);
    expect(h.url(0)).toContain('delimiter=%2F');
    expect(h.url(1)).toContain(`continuation-token=${encodeURIComponent('tok-2')}`);
    expect(entries).toEqual([
      { name: 'h1', path: '/Readest/books/h1', isDirectory: true },
      {
        name: 'library.json',
        path: '/Readest/books/library.json',
        isDirectory: false,
        size: 42,
        lastModified: '2026-01-01T00:00:00.000Z',
      },
    ]);
  });

  // Regression: bucket-root listings request `/<bucket>/` with a
  // trailing slash. MinIO canonicalizes a bucket-only path with the
  // slash appended in its SigV4 verification, so a listing signed
  // over `/<bucket>` fails with SignatureDoesNotMatch; AWS S3 and R2
  // accept the trailing-slash form. Invariant: the path on the wire
  // is the path that was signed.
  test('lists the bucket root over a trailing-slash path that matches the signed path', async () => {
    const h = makeS3();
    h.fetchMock.mockResolvedValueOnce(xml(emptyList));

    await h.provider.list('/');
    const listUrl = h.url(0);
    expect(new URL(listUrl).pathname).toBe('/readest/');
    expect(listUrl).toContain('list-type=2');
    expect(new URL(listUrl).pathname).toBe(
      new AwsV4Signer({ url: listUrl, method: 'GET', service: 's3', ...config }).encodedPath,
    );
  });

  test('deleteDir scans the bucket root with a trailing slash and deletes ordinary keys', async () => {
    const h = makeS3();
    const keys = new Set(['library.json', 'Readest/books/h1/config.json']);
    h.fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const requestUrl = new URL(url);
      if (init?.method === 'DELETE') {
        keys.delete(decodeURIComponent(requestUrl.pathname.slice('/readest/'.length)));
        return new Response(null, { status: 204 });
      }
      const prefix = requestUrl.searchParams.get('prefix') ?? '';
      return xml(
        listPage({
          keys: [...keys].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
        }),
      );
    });

    await h.provider.deleteDir('/');
    expect(new URL(h.url(0)).pathname).toBe('/readest/');
    expect(h.url(0)).toContain('list-type=2');
    expect([...keys]).toEqual([]);
    expect(new URL(h.url(0)).searchParams.get('prefix')).toBe('');
  });

  test('writeText PUTs the body with its content type; ensureDir never fetches', async () => {
    const h = makeS3();
    await h.provider.ensureDir(['/Readest', '/Readest/books']);
    expect(h.fetchMock).not.toHaveBeenCalled();

    h.fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await h.provider.writeText('/Readest/library.json', '{"a":1}');
    expect(h.method(0)).toBe('PUT');
    expect(h.url(0)).toContain('/readest/Readest/library.json');
    expect(h.fetchMock.mock.calls[0]?.[1]?.body).toBeDefined();
  });

  test('deleteDir lists the prefix and DELETEs every key', async () => {
    const h = makeS3();
    h.fetchMock
      .mockResolvedValueOnce(
        xml(
          listPage({
            keys: [{ key: 'Readest/books/h1/config.json' }, { key: 'Readest/books/h1/B (1).epub' }],
          }),
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 })); // concurrently gone — fine

    await h.provider.deleteDir('/Readest/books/h1');

    expect(h.url(0)).toContain(`prefix=${encodeURIComponent('Readest/books/h1/')}`);
    expect(h.url(0)).not.toContain('delimiter');
    expect(h.method(1)).toBe('DELETE');
    expect(h.method(2)).toBe('DELETE');
    expect(h.url(1)).toContain('config.json');
    // Listed keys are raw (no encoding-type=url), so they are encoded exactly once.
    expect(new URL(h.url(2)).pathname).toBe('/readest/Readest/books/h1/B%20%281%29.epub');
  });

  test('retries a transient 503 with backoff and then succeeds', async () => {
    const h = makeS3();
    h.fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(text('OK'));

    expect(await h.provider.readText('/Readest/library.json')).toBe('OK');
    expect(h.sleep).toHaveBeenCalledTimes(1);
  });

  test('maps statuses to FileSyncError codes (403 auth, 404 write, 409 conflict)', async () => {
    const h = makeS3();
    h.fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
    let err = await h.provider.list('/Readest/books').catch((e: unknown) => e);
    expect((err as FileSyncError).code).toBe('AUTH_FAILED');

    h.fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 404 }));
    err = await h.provider.writeText('/Readest/library.json', 'x').catch((e: unknown) => e);
    expect((err as FileSyncError).code).toBe('NOT_FOUND');

    h.fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 409 }));
    err = await h.provider.writeText('/Readest/library.json', 'x').catch((e: unknown) => e);
    expect((err as FileSyncError).code).toBe('CONFLICT');
  });

  test('maps a thrown fetch (offline) to a NETWORK FileSyncError after retries', async () => {
    const h = makeS3();
    h.fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const err = await h.provider.readText('/Readest/library.json').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileSyncError);
    expect((err as FileSyncError).code).toBe('NETWORK');
  });
});
