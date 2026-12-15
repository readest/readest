import { evictOPDSBlobUrl } from '@/services/opds/blobUrlCache';
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { OPDSGenericLink } from '@/types/opds';

vi.mock('@/services/environment', () => ({
  isWebAppPlatform: vi.fn(() => false),
  isTauriAppPlatform: vi.fn(() => true),
  getAPIBaseUrl: () => '/api',
  getNodeAPIBaseUrl: () => '/node-api',
}));

vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/app/opds/utils/opdsReq', () => ({
  probeAuth: vi.fn().mockResolvedValue(null),
  needsProxy: vi.fn(() => false),
  needsImageProxy: vi.fn(() => false),
  needsNativeImageFetch: vi.fn(() => false),
  getProxiedURL: vi.fn((url: string) => url),
}));

import { md5 } from 'js-md5';
import {
  applyOPDSCover,
  fetchCachedOPDSImageUrl,
  getOPDSCoverHref,
  getOPDSImageCacheFilename,
  isOPDSBlobUrlRevoked,
  isValidImageBytes,
  onOPDSBlobUrlEvicted,
  releaseOPDSBlobUrl,
  retainOPDSBlobUrl,
} from '@/services/opds/cover';
import { setCachedBlobUrl } from '@/services/opds/blobUrlCache';
import { downloadFile } from '@/libs/storage';
import {
  probeAuth,
  getProxiedURL,
  needsProxy,
  needsImageProxy,
  needsNativeImageFetch,
} from '@/app/opds/utils/opdsReq';
import { isTauriAppPlatform } from '@/services/environment';

const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  .buffer;
const VALID_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).buffer;
const VALID_GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]).buffer;
const VALID_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]).buffer;
const VALID_AVIF_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66,
]).buffer;
const HTML_BYTES = new TextEncoder().encode(
  '<!doctype html><html><body>Login</body></html>',
).buffer;
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>').buffer;
const JSON_BYTES = new TextEncoder().encode('{"error":"unauthorized"}').buffer;

const createMockAppService = (coverBytes: ArrayBuffer = VALID_PNG_BYTES) =>
  ({
    resolveFilePath: vi.fn(async (path: string) => `/cache/${path}`),
    readFile: vi.fn(async () => coverBytes),
    writeFile: vi.fn(async () => {}),
    copyFile: vi.fn(async () => {}),
    deleteFile: vi.fn(async () => {}),
    exists: vi.fn(async () => false),
    getImageURL: vi.fn(async (p: string) => `asset://${p}`),
    computeCoverHash: vi.fn(async () => 'opds-cover-hash'),
    generateCoverImageUrl: vi.fn(async () => 'asset://books/h1/cover.png'),
  }) as unknown as AppService;

const createBook = (): Book =>
  ({
    hash: 'h1',
    format: 'EPUB',
    title: 'Test Book',
    author: 'Author',
    coverHash: 'embedded-cover-hash',
    coverImageUrl: 'asset://books/h1/cover.png?stale',
    createdAt: 0,
    updatedAt: 0,
  }) as Book;

const publicationWith = (images: OPDSGenericLink[] | undefined) => ({ images });

describe('isValidImageBytes', () => {
  it('accepts PNG, JPEG, GIF, WebP, and AVIF signatures', () => {
    expect(isValidImageBytes(VALID_PNG_BYTES)).toBe(true);
    expect(isValidImageBytes(VALID_JPEG_BYTES)).toBe(true);
    expect(isValidImageBytes(VALID_GIF_BYTES)).toBe(true);
    expect(isValidImageBytes(VALID_WEBP_BYTES)).toBe(true);
    expect(isValidImageBytes(VALID_AVIF_BYTES)).toBe(true);
  });

  it('rejects HTML, SVG, JSON, and empty buffers', () => {
    expect(isValidImageBytes(HTML_BYTES)).toBe(false);
    expect(isValidImageBytes(SVG_BYTES)).toBe(false);
    expect(isValidImageBytes(JSON_BYTES)).toBe(false);
    expect(isValidImageBytes(new ArrayBuffer(0))).toBe(false);
  });
});

describe('getOPDSCoverHref', () => {
  it('prefers the full cover link over the thumbnail', () => {
    const pub = publicationWith([
      { rel: 'http://opds-spec.org/image/thumbnail', href: '/cwa/opds/cover/572/thumb' },
      { rel: 'http://opds-spec.org/image', href: '/cwa/opds/cover/572' },
    ]);
    expect(getOPDSCoverHref(pub)).toBe('/cwa/opds/cover/572');
  });

  it('accepts a cover rel given as an array', () => {
    const pub = publicationWith([
      { rel: ['alternate', 'x-stanza-cover-image'], href: '/cover.jpg' },
    ]);
    expect(getOPDSCoverHref(pub)).toBe('/cover.jpg');
  });

  it('falls back to the thumbnail when no full cover is advertised', () => {
    const pub = publicationWith([
      { rel: 'http://opds-spec.org/image/thumbnail', href: '/cwa/opds/cover/572/thumb' },
    ]);
    expect(getOPDSCoverHref(pub)).toBe('/cwa/opds/cover/572/thumb');
  });

  it('falls back to the first image when no cover rel matches', () => {
    const pub = publicationWith([{ rel: 'alternate', href: '/some-image.png' }]);
    expect(getOPDSCoverHref(pub)).toBe('/some-image.png');
  });

  it('returns undefined when the publication advertises no image', () => {
    expect(getOPDSCoverHref(publicationWith([]))).toBeUndefined();
    expect(getOPDSCoverHref(publicationWith(undefined))).toBeUndefined();
    expect(
      getOPDSCoverHref(publicationWith([{ rel: 'http://opds-spec.org/image' }])),
    ).toBeUndefined();
  });
});

describe('applyOPDSCover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(downloadFile).mockResolvedValue({});
    vi.mocked(needsProxy).mockReturnValue(false);
    vi.mocked(getProxiedURL).mockImplementation((url: string) => url);
    vi.mocked(probeAuth).mockResolvedValue(null);
  });

  it('overwrites the extracted cover with the one from the OPDS feed', async () => {
    const appService = createMockAppService();
    const book = createBook();

    const applied = await applyOPDSCover({
      appService,
      book,
      coverUrl: 'https://cwa.example.com/cwa/opds/cover/572',
    });

    expect(applied).toBe(true);
    expect(downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://cwa.example.com/cwa/opds/cover/572' }),
    );
    expect(appService.writeFile).toHaveBeenCalledWith('h1/cover.png', 'Books', expect.anything());
    // Keeps the coverHash === partialMD5(cover.png) invariant (issue #4544).
    expect(book.coverHash).toBe('opds-cover-hash');
    expect(book.coverImageUrl).toBe('asset://books/h1/cover.png');
  });

  it('removes the temporary download once the cover is stored', async () => {
    const appService = createMockAppService();
    await applyOPDSCover({
      appService,
      book: createBook(),
      coverUrl: 'https://cwa.example.com/cover/1',
    });
    expect(appService.deleteFile).toHaveBeenCalled();
  });

  it('sends basic auth and custom headers through the same probe as the book download', async () => {
    vi.mocked(probeAuth).mockResolvedValue('Basic dXNlcjpwYXNz');
    const appService = createMockAppService();

    await applyOPDSCover({
      appService,
      book: createBook(),
      coverUrl: 'https://cwa.example.com/cover/1',
      username: 'user',
      password: 'pass',
      customHeaders: { 'X-Token': 'secret' },
    });

    expect(downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Basic dXNlcjpwYXNz',
          'X-Token': 'secret',
        }),
      }),
    );
  });

  it('sends the credential to the web proxy as a header, not in the proxied URL', async () => {
    vi.mocked(needsProxy).mockReturnValue(true);
    vi.mocked(probeAuth).mockResolvedValue('Basic dXNlcjpwYXNz');

    await applyOPDSCover({
      appService: createMockAppService(),
      book: createBook(),
      coverUrl: 'https://cwa.example.com/cover/1',
      username: 'user',
      password: 'pass',
    });

    expect(vi.mocked(getProxiedURL).mock.calls.flat()).not.toContain('Basic dXNlcjpwYXNz');
    expect(downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Basic dXNlcjpwYXNz' }),
      }),
    );
  });

  it('keeps the extracted cover when the OPDS cover fails to download', async () => {
    vi.mocked(downloadFile).mockRejectedValue(new Error('404 Not Found'));
    const appService = createMockAppService();
    const book = createBook();

    const applied = await applyOPDSCover({
      appService,
      book,
      coverUrl: 'https://cwa.example.com/cover/1',
    });

    expect(applied).toBe(false);
    expect(appService.writeFile).not.toHaveBeenCalled();
    expect(book.coverHash).toBe('embedded-cover-hash');
  });

  it('keeps the extracted cover when the server returns an empty body', async () => {
    const appService = createMockAppService(new ArrayBuffer(0));
    const book = createBook();

    const applied = await applyOPDSCover({
      appService,
      book,
      coverUrl: 'https://cwa.example.com/cover/1',
    });

    expect(applied).toBe(false);
    expect(appService.writeFile).not.toHaveBeenCalled();
    expect(book.coverHash).toBe('embedded-cover-hash');
  });

  it('rejects HTML disguised as application/octet-stream and accepts PNG, JPEG, and WebP', async () => {
    vi.mocked(downloadFile).mockResolvedValue({ 'content-type': 'application/octet-stream' });
    const htmlApp = createMockAppService(HTML_BYTES);
    const htmlBook = createBook();

    const htmlApplied = await applyOPDSCover({
      appService: htmlApp,
      book: htmlBook,
      coverUrl: 'https://cwa.example.com/cover/login',
    });
    expect(htmlApplied).toBe(false);
    expect(htmlApp.writeFile).not.toHaveBeenCalled();
    expect(htmlBook.coverHash).toBe('embedded-cover-hash');

    for (const bytes of [VALID_PNG_BYTES, VALID_JPEG_BYTES, VALID_WEBP_BYTES]) {
      const appService = createMockAppService(bytes);
      const applied = await applyOPDSCover({
        appService,
        book: createBook(),
        coverUrl: 'https://cwa.example.com/cover/valid',
      });
      expect(applied).toBe(true);
      expect(appService.writeFile).toHaveBeenCalledTimes(1);
    }
  });

  it('scopes allowSelfSignedCert to same-origin cover URLs', async () => {
    const appService = createMockAppService();

    await applyOPDSCover({
      appService,
      book: createBook(),
      coverUrl: 'https://cdn.other.com/cover.jpg',
      catalogUrl: 'https://books.example.com/opds',
      allowSelfSignedCert: true,
    });

    expect(downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://cdn.other.com/cover.jpg',
        skipSslVerification: false,
      }),
    );
  });
});

describe('getOPDSImageCacheFilename', () => {
  const url = 'https://catalog.example.com/covers/1.jpg';

  it('keeps the historical URL-only key when the entry has no updated value', () => {
    // Existing caches for catalogs without <updated> must stay valid.
    expect(getOPDSImageCacheFilename(url)).toBe(`img_${md5(url)}.png`);
  });

  it('changes the key when the updated value changes (issue #5492)', () => {
    const before = getOPDSImageCacheFilename(url, '2024-01-01T00:00:00Z');
    const after = getOPDSImageCacheFilename(url, '2025-06-01T00:00:00Z');
    expect(before).not.toBe(after);
    expect(before).not.toBe(getOPDSImageCacheFilename(url));
  });

  it('is stable for the same URL and updated value', () => {
    expect(getOPDSImageCacheFilename(url, '2025-06-01T00:00:00Z')).toBe(
      getOPDSImageCacheFilename(url, '2025-06-01T00:00:00Z'),
    );
  });
});

describe('fetchCachedOPDSImageUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(downloadFile).mockResolvedValue({ 'content-type': 'image/jpeg' });
    vi.mocked(needsProxy).mockReturnValue(false);
    vi.mocked(needsImageProxy).mockReturnValue(false);
    vi.mocked(needsNativeImageFetch).mockReturnValue(false);
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    vi.mocked(getProxiedURL).mockImplementation(
      (u: string) => `https://proxy.test/?url=${encodeURIComponent(u)}`,
    );
    vi.mocked(probeAuth).mockResolvedValue('Basic dXNlcjpwYXNz');
  });

  it('uses unauthenticated direct/proxied fast path without downloading', async () => {
    const appService = createMockAppService();
    const direct = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://public.example.com/cover.jpg',
    });
    expect(direct).toBe('https://public.example.com/cover.jpg');
    expect(downloadFile).not.toHaveBeenCalled();

    vi.mocked(needsImageProxy).mockReturnValueOnce(true);
    const proxied = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://public.example.com/cover2.jpg',
    });
    expect(proxied).toContain('proxy.test');
    expect(downloadFile).not.toHaveBeenCalled();

    // Rejects unsafe schemes
    const unsafe = await fetchCachedOPDSImageUrl({
      appService,
      url: 'javascript:alert(1)',
    });
    expect(unsafe).toBe('');
  });

  it('returns cached image URL immediately on cache hit', async () => {
    const appService = createMockAppService();
    vi.mocked(appService.exists).mockResolvedValueOnce(true);

    const url = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://auth.example.com/cover-hit.jpg',
      username: 'u',
      password: 'p',
    });
    expect(url).toMatch(/^asset:\/\//);
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it('rejects HTML disguised as application/octet-stream and 0-byte responses without committing to cache', async () => {
    const htmlApp = createMockAppService(HTML_BYTES);
    vi.mocked(downloadFile).mockResolvedValueOnce({ 'content-type': 'application/octet-stream' });

    await expect(
      fetchCachedOPDSImageUrl({
        appService: htmlApp,
        url: 'https://auth.example.com/login-redirect.jpg',
        username: 'u',
        password: 'p',
      }),
    ).rejects.toThrow('Invalid image response');
    expect(htmlApp.copyFile).not.toHaveBeenCalled();
    expect(htmlApp.deleteFile).toHaveBeenCalledTimes(1);

    // 0-byte body rejection
    const emptyApp = createMockAppService(new ArrayBuffer(0));
    vi.mocked(downloadFile).mockResolvedValueOnce({ 'content-type': 'image/png' });
    await expect(
      fetchCachedOPDSImageUrl({
        appService: emptyApp,
        url: 'https://auth.example.com/empty.png',
        username: 'u',
        password: 'p',
      }),
    ).rejects.toThrow('Empty response body');
    expect(emptyApp.copyFile).not.toHaveBeenCalled();
    expect(emptyApp.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('accepts PNG, JPEG, and WebP bytes in fetchCachedOPDSImageUrl', async () => {
    for (const [idx, bytes] of [VALID_PNG_BYTES, VALID_JPEG_BYTES, VALID_WEBP_BYTES].entries()) {
      const appService = createMockAppService(bytes);
      const resolved = await fetchCachedOPDSImageUrl({
        appService,
        url: `https://auth.example.com/magic-${idx}.img`,
        username: 'u',
        password: 'p',
      });
      expect(resolved).toMatch(/^asset:\/\//);
      expect(appService.copyFile).toHaveBeenCalledTimes(1);
    }
  });

  it('bypasses fast path for self-signed HTTPS on Tauri and for embedded URL credentials', async () => {
    const appService = createMockAppService();

    const selfSigned = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://selfsigned.local/cover.jpg',
      allowSelfSignedCert: true,
    });
    expect(selfSigned).toMatch(/^asset:\/\//);
    expect(downloadFile).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    vi.mocked(downloadFile).mockResolvedValue({ 'content-type': 'image/jpeg' });
    const embedded = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://user:pass@private.local/cover.jpg',
    });
    expect(embedded).toMatch(/^asset:\/\//);
    expect(downloadFile).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent in-flight fetches and allows retry after rejection', async () => {
    const appService = createMockAppService();
    let resolveDownload!: (value: Record<string, string>) => void;
    const downloadDeferred = new Promise<Record<string, string>>((resolve) => {
      resolveDownload = resolve;
    });
    vi.mocked(downloadFile).mockImplementationOnce(() => downloadDeferred);

    const p1 = fetchCachedOPDSImageUrl({
      appService,
      url: 'https://auth.example.com/dedup.jpg',
      username: 'u',
      password: 'p',
    });
    const p2 = fetchCachedOPDSImageUrl({
      appService,
      url: 'https://auth.example.com/dedup.jpg',
      username: 'u',
      password: 'p',
    });
    resolveDownload({ 'content-type': 'image/jpeg' });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    expect(downloadFile).toHaveBeenCalledTimes(1);

    // Rejection evicts in-flight entry so subsequent call retries
    vi.mocked(downloadFile)
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({ 'content-type': 'image/jpeg' });

    await expect(
      fetchCachedOPDSImageUrl({
        appService,
        url: 'https://auth.example.com/retry.jpg',
        username: 'u',
        password: 'p',
      }),
    ).rejects.toThrow('network blip');

    const retried = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://auth.example.com/retry.jpg',
      username: 'u',
      password: 'p',
    });
    expect(retried).toMatch(/^asset:\/\//);
    expect(downloadFile).toHaveBeenCalledTimes(3);
  });

  it('strips credentials, customHeaders, and allowSelfSignedCert when cover URL is cross-origin to catalogUrl', async () => {
    const appService = createMockAppService();
    const url = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://cdn.other.com/cover.jpg',
      catalogUrl: 'https://books.example.com/opds',
      username: 'alice',
      password: 'secret',
      customHeaders: { 'X-Token': 'secret' },
      allowSelfSignedCert: true,
    });
    expect(url).toBe('https://cdn.other.com/cover.jpg');
    expect(probeAuth).not.toHaveBeenCalled();
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it('extracts embedded URL credentials via probeAuth and strips them from downloadFile url', async () => {
    const appService = createMockAppService();
    vi.mocked(probeAuth).mockResolvedValueOnce('Basic dXNlcjpwYXNz');

    await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://user:pass@private.example.com/cover-creds.jpg',
    });

    expect(probeAuth).toHaveBeenCalledWith(
      'https://user:pass@private.example.com/cover-creds.jpg',
      '',
      '',
      false,
      {},
      false,
    );
    expect(downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://private.example.com/cover-creds.jpg',
        headers: expect.objectContaining({
          Authorization: 'Basic dXNlcjpwYXNz',
        }),
      }),
    );
  });

  it('notifies eviction listeners before revoking, handles LRU eviction, and protects retained URLs', async () => {
    const callOrder: string[] = [];
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => {
      callOrder.push(`revoke:${u}`);
    });
    const evicted: string[] = [];
    const unsubscribe = onOPDSBlobUrlEvicted((u) => {
      evicted.push(u);
      callOrder.push(`evict:${u}`);
    });

    const singleBlob = 'blob:https://app.test/cover-single-owner-1';
    const appService = createMockAppService();
    vi.mocked(appService.getImageURL).mockResolvedValueOnce(singleBlob);

    const resolved = await fetchCachedOPDSImageUrl({
      appService,
      url: 'https://auth.example.com/blob-owner.jpg',
      username: 'u',
      password: 'p',
    });
    expect(resolved).toBe(singleBlob);
    expect(isOPDSBlobUrlRevoked(singleBlob)).toBe(false);

    // Force-releasing twice notifies and revokes the blob URL only once, with notify before revoke
    releaseOPDSBlobUrl(singleBlob);
    releaseOPDSBlobUrl(singleBlob);
    expect(isOPDSBlobUrlRevoked(singleBlob)).toBe(true);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith(singleBlob);
    expect(evicted).toEqual([singleBlob]);
    expect(callOrder.slice(0, 2)).toEqual([`evict:${singleBlob}`, `revoke:${singleBlob}`]);

    // Non-blob URLs are ignored safely
    releaseOPDSBlobUrl('asset:///cache/img.png');
    releaseOPDSBlobUrl(null);
    expect(revokeSpy).toHaveBeenCalledTimes(1);

    // LRU eviction: retained URL must NOT be revoked while retained; oldest unreferenced URL IS evicted
    const retainedUrl = 'blob:https://app.test/lru-retained';
    const unreferencedOldest = 'blob:https://app.test/lru-oldest-unreferenced';
    setCachedBlobUrl('lru-key-retained', retainedUrl);
    retainOPDSBlobUrl(retainedUrl);
    setCachedBlobUrl('lru-key-unreferenced', unreferencedOldest);

    for (let i = 0; i < 200; i++) {
      setCachedBlobUrl(`lru-fill-${i}`, `blob:https://app.test/lru-fill-${i}`);
    }

    expect(isOPDSBlobUrlRevoked(unreferencedOldest)).toBe(true);
    expect(evicted).toContain(unreferencedOldest);
    expect(revokeSpy).toHaveBeenCalledWith(unreferencedOldest);

    expect(isOPDSBlobUrlRevoked(retainedUrl)).toBe(false);
    expect(revokeSpy).not.toHaveBeenCalledWith(retainedUrl);

    // Replacing a retained key defers revocation until released
    const replacementUrl = 'blob:https://app.test/lru-retained-replacement';
    setCachedBlobUrl('lru-key-retained', replacementUrl);
    expect(isOPDSBlobUrlRevoked(retainedUrl)).toBe(false);
    releaseOPDSBlobUrl(retainedUrl);
    expect(isOPDSBlobUrlRevoked(retainedUrl)).toBe(true);
    expect(evicted).toContain(retainedUrl);
    expect(revokeSpy).toHaveBeenCalledWith(retainedUrl);

    unsubscribe();
    revokeSpy.mockRestore();
  });

  it('bounds concurrent cover downloads to at most 6 active slots', async () => {
    const appService = createMockAppService();
    let started = 0;
    let active = 0;
    let peak = 0;
    const resolvers: Array<() => void> = [];

    vi.mocked(downloadFile).mockImplementation(
      () =>
        new Promise((resolve) => {
          started++;
          active++;
          peak = Math.max(peak, active);
          resolvers.push(() => {
            active--;
            resolve({ 'content-type': 'image/jpeg' });
          });
        }),
    );

    const pending = Array.from({ length: 10 }, (_, i) =>
      fetchCachedOPDSImageUrl({
        appService,
        url: `https://auth.example.com/slot-${i}.jpg`,
        username: 'u',
        password: 'p',
      }),
    );

    // Drain queued slots in waves until all 10 downloads have started
    let guard = 0;
    while (started < 10 && guard++ < 100) {
      await new Promise((r) => setTimeout(r, 5));
      while (resolvers.length > 0) {
        resolvers.shift()!();
      }
    }
    while (resolvers.length > 0) {
      resolvers.shift()!();
    }

    await Promise.all(pending);
    expect(started).toBe(10);
    expect(peak).toBeLessThanOrEqual(6);
    expect(peak).toBe(6);
  });

  it('defers blob revocation across store eviction until all retaining consumers release', () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const evicted: string[] = [];
    const unsubscribe = onOPDSBlobUrlEvicted((url) => evicted.push(url));
    const url = 'blob:https://app.example.com/shared-cover-evict-test';

    try {
      retainOPDSBlobUrl(url);
      retainOPDSBlobUrl(url);

      // Evicting from cache/store must not consume consumer references or revoke yet.
      evictOPDSBlobUrl(url);
      expect(revokeSpy).not.toHaveBeenCalled();
      expect(evicted).toEqual([]);

      // First consumer releases -> still retained by second consumer.
      releaseOPDSBlobUrl(url);
      expect(revokeSpy).not.toHaveBeenCalled();
      expect(evicted).toEqual([]);

      // Final consumer releases -> notifies and revokes exactly once.
      releaseOPDSBlobUrl(url);
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith(url);
      expect(evicted).toEqual([url]);
    } finally {
      unsubscribe();
      revokeSpy.mockRestore();
    }
  });
});
