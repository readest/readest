// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isMissingInGrimmory, resolveGrimmoryBook } from '@/services/grimmory/bookMatch';
import { GrimmoryClient } from '@/services/grimmory/GrimmoryClient';
import { uploadBookToGrimmory } from '@/services/grimmory/upload';
import { partialMD5FromBytes } from '@/utils/md5';

const platform = vi.hoisted(() => ({ isTauri: false }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => platform.isTauri,
}));
const { tauriUpload } = vi.hoisted(() => ({
  tauriUpload: vi.fn(async (..._args: unknown[]) => ''),
}));
vi.mock('@/utils/transfer', () => ({ tauriUpload }));

const bytes = new TextEncoder().encode('A made-up book.').buffer as ArrayBuffer;
const file = new File([bytes], 'book.epub');
const hash = partialMD5FromBytes(bytes);
const target = { libraryId: 3, pathId: 4 };
const connection = { serverUrl: 'https://books.example.com/', username: 'alice', password: 'pw' };

/** The server: it has the book from the `arrivesAt`-th listing after the upload on. */
const server = { uploads: [] as RequestInit[], listings: 0, arrivesAt: 1, reply: () => 204 };
const serve = async (url: string, init: RequestInit = {}) => {
  const target = url.startsWith(connection.serverUrl)
    ? url.slice(connection.serverUrl.length - 1)
    : (JSON.parse(String(init.body)) as { path: string }).path;
  if (target === '/api/v1/auth/login') return Response.json({ accessToken: 'token' });
  if (target.startsWith('/api/v1/files/upload')) {
    server.uploads.push(init);
    const status = server.reply();
    if (status === 204) return new Response(null, { status });
    return Response.json({ message: 'File already exists' }, { status });
  }
  if (target === '/api/v1/books') {
    const isHere = server.uploads.length > 0 && ++server.listings >= server.arrivesAt;
    const primaryFile = { id: 70, bookType: 'EPUB', fileSizeKb: 0 };
    return Response.json(isHere ? [{ id: 7, primaryFile }] : []);
  }
  if (target.startsWith('/api/v1/books/7/content')) return new Response(bytes, { status: 206 });
  return new Response(null, { status: 404 });
};

const upload = (over: { isWatched?: boolean; source?: File | string; pathId?: number } = {}) => {
  const store = { getBook: vi.fn(async () => null), setBook: vi.fn(async () => {}) };
  const isAdded = uploadBookToGrimmory({
    client: new GrimmoryClient(connection),
    store,
    account: 'account',
    book: { hash, fileSize: bytes.byteLength, titles: ['A Book'] },
    file: { name: 'A Book.epub', source: over.source ?? file },
    target: { ...target, pathId: over.pathId ?? 4, isWatched: over.isWatched ?? true },
  });
  return { store, isAdded };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(serve));
  Object.assign(server, { uploads: [], listings: 0, arrivesAt: 1, reply: () => 204 });
  platform.isTauri = false;
  tauriUpload.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('uploading a book to Grimmory (#10186)', () => {
  it('sends the file from the web app straight to the server, not through the proxy', async () => {
    const { isAdded } = upload();
    await vi.runAllTimersAsync();
    expect(await isAdded).toBe(true);
    const [url] = vi.mocked(fetch).mock.calls.find(([, init]) => init === server.uploads[0])!;
    expect(url).toBe('https://books.example.com/api/v1/files/upload?libraryId=3&pathId=4');
    const { method, headers, body } = server.uploads[0]!;
    expect(method).toBe('POST');
    expect(new Headers(headers).get('Authorization')).toBe('Bearer token');
    // The browser adds the one with the form's boundary.
    expect(new Headers(headers).has('Content-Type')).toBe(false);
    const sent = (body as FormData).get('file') as File;
    expect(sent.name).toBe('A Book.epub');
    expect(await sent.arrayBuffer()).toEqual(bytes);
  });

  it('streams the file from disk in the apps, as a form', async () => {
    platform.isTauri = true;
    const client = new GrimmoryClient({ ...connection, allowSelfSignedCert: false });
    vi.spyOn(client as unknown as { login: () => Promise<string> }, 'login').mockResolvedValue('t');
    await client.uploadFile({ name: 'Bücher.epub', source: '/books/h/book.epub' }, 3, 4);
    const [url, path, method, , headers, , form] = tauriUpload.mock.calls[0] as unknown as [
      string,
      string,
      string,
      unknown,
      Record<string, string>,
      unknown,
      { head: string; tail: string; skipSslVerification: boolean },
    ];
    expect([url, path, method]).toEqual([
      'https://books.example.com/api/v1/files/upload?libraryId=3&pathId=4',
      '/books/h/book.epub',
      'POST',
    ]);
    expect(form.skipSslVerification).toBe(false);
    const encoded = new Response(`${form.head}the file${form.tail}`, { headers });
    const sent = (await encoded.formData()).get('file') as File;
    expect([sent.name, await sent.text()]).toEqual(['Bücher.epub', 'the file']);
  });

  it.each([
    [
      'request failed with status code 409: {"message":"File already exists"}',
      409,
      'File already exists',
    ],
    ['request failed with status code 502: <html>', 502, 'Grimmory request failed with status 502'],
  ])('reads the answer to a refused upload in the apps: %s', async (error, status, message) => {
    platform.isTauri = true;
    tauriUpload.mockRejectedValueOnce(error);
    const client = new GrimmoryClient(connection);
    vi.spyOn(client as unknown as { login: () => Promise<string> }, 'login').mockResolvedValue('t');
    await expect(client.uploadFile({ name: 'a', source: '/a' }, 3, 4)).rejects.toMatchObject({
      status,
      message,
    });
  });

  it('signs in again when the session has ended, and sends the file again', async () => {
    const replies = [401, 204];
    server.reply = () => replies.shift()!;
    const { isAdded } = upload();
    await vi.runAllTimersAsync();
    expect(await isAdded).toBe(true);
    expect(server.uploads).toHaveLength(2);
  });

  it('sends the file once when asked again meanwhile', async () => {
    const [first, second] = [upload(), upload()];
    await vi.runAllTimersAsync();
    expect(await Promise.all([first.isAdded, second.isAdded])).toEqual([true, true]);
    expect(server.uploads).toHaveLength(1);
  });

  it('sends it to another folder too when that one is chosen meanwhile', async () => {
    const [first, second] = [upload(), upload({ pathId: 5 })];
    await vi.runAllTimersAsync();
    expect(await Promise.all([first.isAdded, second.isAdded])).toEqual([true, true]);
    expect(server.uploads).toHaveLength(2);
  });

  it('waits for Grimmory to add the book, past a "not found" it remembered', async () => {
    server.arrivesAt = 3;
    const { store, isAdded } = upload();
    await vi.runAllTimersAsync();
    expect(await isAdded).toBe(true);
    expect(server.listings).toBe(3);
    expect(store.setBook).toHaveBeenCalledWith(
      'account',
      hash,
      expect.objectContaining({ bookId: 7, bookFileId: 70 }),
    );
    expect(isMissingInGrimmory('account', hash)).toBe(false);
  });

  it('gives up after a while, and looks again at the next sync', async () => {
    server.arrivesAt = Infinity;
    const { isAdded } = upload();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(await isAdded).toBe(false);
    expect(server.listings).toBeLessThanOrEqual(5);
    // Not remembered as missing, which would hold for 10 minutes.
    expect(isMissingInGrimmory('account', hash)).toBe(false);
  });

  it('does not wait when the library is only scanned by hand', async () => {
    const client = new GrimmoryClient(connection);
    const store = { getBook: async () => null, setBook: async () => {} };
    const book = { hash, fileSize: bytes.byteLength, titles: ['A Book'] };
    await resolveGrimmoryBook({ client, store, account: 'account', ...book });
    expect(isMissingInGrimmory('account', hash)).toBe(true);
    const { isAdded } = upload({ isWatched: false });
    await vi.runAllTimersAsync();
    expect(await isAdded).toBe(false);
    expect(server.listings).toBe(0);
    // The next sync looks for it, as the scan can be done by then.
    expect(isMissingInGrimmory('account', hash)).toBe(false);
  });

  it('goes on waiting when the server cannot be reached in between', async () => {
    server.arrivesAt = 2;
    const { isAdded } = upload();
    await vi.advanceTimersByTimeAsync(100);
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await vi.runAllTimersAsync();
    expect(await isAdded).toBe(true);
  });

  it('passes a refusal on, and does not wait for the book', async () => {
    server.reply = () => 409;
    const { isAdded } = upload();
    await expect(isAdded).rejects.toMatchObject({ status: 409, message: 'File already exists' });
    expect(server.listings).toBe(0);
  });
});
