// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AwsClient } from 'aws4fetch';
import { r2Storage } from '@/utils/r2';

const BUCKET = 'bucket';
const ENV = {
  R2_ACCOUNT_ID: 'account',
  R2_ACCESS_KEY_ID: 'key-id',
  R2_SECRET_ACCESS_KEY: 'secret',
  R2_REGION: 'auto',
};

const signer = () =>
  new AwsClient({
    service: 's3',
    region: ENV.R2_REGION,
    accessKeyId: ENV.R2_ACCESS_KEY_ID,
    secretAccessKey: ENV.R2_SECRET_ACCESS_KEY,
  });

// How R2 reads a signed request: the path is percent-decoded once, a `+`
// stays a plus, and the request is accepted only if signing that key gives
// the same signature. Re-sign with the key spelled unambiguously (every
// segment percent-encoded) to get the signature R2 expects.
const readByR2 = async (request: Request) => {
  const url = new URL(request.url);
  const key = decodeURIComponent(url.pathname).slice(`/${BUCKET}/`.length);
  const presigned = url.searchParams.has('X-Amz-Signature');
  const sent = presigned
    ? url.searchParams.get('X-Amz-Signature')
    : request.headers.get('Authorization');
  url.searchParams.delete('X-Amz-Signature');
  url.pathname = `/${BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const expected = await signer().sign(
    new Request(url, { method: request.method, headers: request.headers }),
    { aws: { signQuery: presigned } },
  );
  const wanted = presigned
    ? new URL(expected.url).searchParams.get('X-Amz-Signature')
    : expected.headers.get('Authorization');
  return { key, accepted: sent === wanted };
};

const KEYS = [
  'user/Readest/Books/h/a_b.epub',
  'user/Readest/Books/h/My Book (2024) & Co.epub',
  'user/Readest/Books/h/C++ Primer.epub',
  'user/Readest/Books/h/万物简史+趣味生活简史（比尔•布莱森经典简史套装）.epub',
];

describe('r2Storage keys (#8342)', () => {
  let sent: Request[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
    sent = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(request);
      return new Response(null, { status: 200 });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(KEYS)('signs the upload URL for the key R2 stores: %s', async (key) => {
    const url = await r2Storage.getUploadSignedUrl(BUCKET, key, 5, 1800);
    const request = new Request(url, { method: 'PUT', headers: { 'Content-Length': '5' } });
    expect(await readByR2(request)).toEqual({ key, accepted: true });
  });

  it.each(KEYS)('signs the download URL for the key R2 stores: %s', async (key) => {
    const url = await r2Storage.getDownloadSignedUrl(BUCKET, key, 600);
    expect(await readByR2(new Request(url))).toEqual({ key, accepted: true });
  });

  it.each(KEYS)('signs put, head, delete and copy requests for the key: %s', async (key) => {
    await r2Storage.putObject(BUCKET, key, 'hello', 'text/plain');
    await r2Storage.headObject(BUCKET, key);
    await r2Storage.deleteObject(BUCKET, key);
    await r2Storage.copyObject(BUCKET, 'user/src.epub', key);
    expect(sent).toHaveLength(4);
    for (const request of sent) {
      expect(await readByR2(request)).toEqual({ key, accepted: true });
    }
  });

  it('refuses a key with a dot segment', async () => {
    await expect(r2Storage.getDownloadSignedUrl(BUCKET, 'user/../a.epub', 600)).rejects.toThrow(
      'Unsafe object key',
    );
    await expect(r2Storage.deleteObject(BUCKET, 'user/../a.epub')).rejects.toThrow(
      'Unsafe object key',
    );
    expect(sent).toHaveLength(0);
  });

  it.each([
    ['user/Readest/Books/h/Wait... what.epub', 'user/Readest/Books/h/Wait... what.epub'],
    ['user/Readest/Books/h/a%20b.epub', 'user/Readest/Books/h/a b.epub'],
    ['user/Readest/Books/h/What?.epub', 'user/Readest/Books/h/What'],
    ['user/Readest/Books/h/C#.epub', 'user/Readest/Books/h/C'],
  ])('finds the object stored for %s with only the signing query', async (key, stored) => {
    const url = await r2Storage.getDownloadSignedUrl(BUCKET, key, 600);
    expect(await readByR2(new Request(url))).toEqual({ key: stored, accepted: true });
    const params = [...new URL(url).searchParams.keys()];
    expect(params.filter((name) => !name.startsWith('X-Amz-'))).toEqual([]);
  });

  it.each([
    ['user/Readest/Books/h/a ', 'user/Readest/Books/h/a '],
    ['user/Readest/Books/h/a #1.epub', 'user/Readest/Books/h/a '],
  ])('uploads, reads and deletes the same object for %j', async (key, stored) => {
    sent.push(new Request(await r2Storage.getDownloadSignedUrl(BUCKET, key, 600)));
    await r2Storage.putObject(BUCKET, key, 'hello', 'text/plain');
    await r2Storage.headObject(BUCKET, key);
    await r2Storage.deleteObject(BUCKET, key);
    await r2Storage.copyObject(BUCKET, 'user/src.epub', key);
    for (const request of sent) {
      expect(await readByR2(request)).toEqual({ key: stored, accepted: true });
    }
  });
});
