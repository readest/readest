// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

// Streaming is Tauri-only: force the platform probe on and stub the native
// transfer and fs plugins.
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => true }));
vi.mock('@/utils/transfer', () => ({
  tauriUpload: vi.fn(async () => ''),
  tauriDownload: vi.fn(async () => ({})),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({ stat: vi.fn(async () => ({ size: 42 })) }));

import {
  createDropboxProvider,
  type FetchFn,
} from '@/services/sync/providers/dropbox/DropboxProvider';
import { tauriDownload, tauriUpload } from '@/utils/transfer';
import { stat } from '@tauri-apps/plugin-fs';

const MiB = 1024 * 1024;
const BOOK = '/Readest/books/h/Café.epub';
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const make = (fetchMock = vi.fn()) =>
  createDropboxProvider({ getAccessToken: async () => 'TOKEN' }, fetchMock as unknown as FetchFn, {
    sleep: () => Promise.resolve(),
  });

const uploadCall = (n: number) => {
  const [url, path, method, , headers, range] = vi.mocked(tauriUpload).mock.calls[n]!;
  const h = headers as unknown as Record<string, string>;
  return { url, path, method, headers: h, arg: JSON.parse(h['Dropbox-API-Arg']!), range };
};

describe('DropboxProvider — streaming', () => {
  beforeEach(() => {
    vi.mocked(tauriUpload).mockClear();
    vi.mocked(tauriDownload).mockClear();
    vi.mocked(stat).mockResolvedValue({ size: 42 } as Awaited<ReturnType<typeof stat>>);
  });

  test('uploadStream sends a small file in one native upload', async () => {
    expect(await make().uploadStream!(BOOK, '/local/book.epub')).toBe(true);
    expect(tauriUpload).toHaveBeenCalledTimes(1);
    const call = uploadCall(0);
    expect(call.url).toBe('https://content.dropboxapi.com/2/files/upload');
    expect(call.path).toBe('/local/book.epub');
    expect(call.method).toBe('POST');
    expect(call.headers['Authorization']).toBe('Bearer TOKEN');
    expect(call.headers['Content-Type']).toBe('application/octet-stream');
    expect(call.headers['Dropbox-API-Arg']).toContain('\\u00e9');
    expect(call.arg).toEqual({ path: BOOK, mode: 'overwrite', mute: true });
    expect(call.range).toBeUndefined();
  });

  test('uploadStream sends a file over 150 MiB as byte ranges of an upload session', async () => {
    const size = 300 * MiB;
    vi.mocked(stat).mockResolvedValue({ size } as Awaited<ReturnType<typeof stat>>);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ session_id: 'S1' }))
      .mockResolvedValueOnce(json({ '.tag': 'file' }));
    expect(await make(fetchMock).uploadStream!(BOOK, '/local/big.pdf')).toBe(true);

    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'https://content.dropboxapi.com/2/files/upload_session/start',
      'https://content.dropboxapi.com/2/files/upload_session/finish',
    ]);
    expect(
      vi.mocked(tauriUpload).mock.calls.map((_, n) => [uploadCall(n).arg, uploadCall(n).range]),
    ).toEqual([
      [
        { cursor: { session_id: 'S1', offset: 0 }, close: false },
        { offset: 0, length: 128 * MiB },
      ],
      [
        { cursor: { session_id: 'S1', offset: 128 * MiB }, close: false },
        { offset: 128 * MiB, length: 128 * MiB },
      ],
      [
        { cursor: { session_id: 'S1', offset: 256 * MiB }, close: true },
        { offset: 256 * MiB, length: 44 * MiB },
      ],
    ]);
    expect(uploadCall(0).url).toBe(
      'https://content.dropboxapi.com/2/files/upload_session/append_v2',
    );
    const finishArg = JSON.parse(
      (fetchMock.mock.calls[1]![1] as RequestInit & { headers: Record<string, string> }).headers[
        'Dropbox-API-Arg'
      ]!,
    );
    expect(finishArg).toEqual({
      cursor: { session_id: 'S1', offset: size },
      commit: { path: BOOK, mode: 'overwrite', mute: true },
    });
  });

  test('uploadStream reports a failed native upload as false', async () => {
    vi.mocked(tauriUpload).mockRejectedValueOnce('request failed with status code 400: bad');
    expect(await make().uploadStream!(BOOK, '/local/book.epub')).toBe(false);
    expect(tauriUpload).toHaveBeenCalledTimes(1);
  });

  test("uploadStream retries a native 429 after the reply's retry_after", async () => {
    // The native transfer rejects with the status and Dropbox's JSON reply.
    vi.mocked(tauriUpload).mockRejectedValueOnce(
      'request failed with status code 429: {"error_summary": "too_many_write_operations/..", "error": {"reason": {".tag": "too_many_write_operations"}, "retry_after": 2}}',
    );
    const sleep = vi.fn(async () => {});
    const provider = createDropboxProvider(
      { getAccessToken: async () => 'TOKEN' },
      vi.fn() as unknown as FetchFn,
      { sleep },
    );
    expect(await provider.uploadStream!(BOOK, '/local/book.epub')).toBe(true);
    expect(tauriUpload).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([2000]);
  });

  test('downloadStream GETs the file straight to disk with the path in Dropbox-API-Arg', async () => {
    const onProgress = vi.fn();
    expect(await make().downloadStream!(BOOK, '/local/book.epub', onProgress)).toBe(true);
    const [url, path, progress, headers, body] = vi.mocked(tauriDownload).mock.calls[0]!;
    expect(url).toBe('https://content.dropboxapi.com/2/files/download');
    expect(path).toBe('/local/book.epub');
    expect(progress).toBe(onProgress);
    expect(headers!['Authorization']).toBe('Bearer TOKEN');
    expect(JSON.parse(headers!['Dropbox-API-Arg']!)).toEqual({ path: BOOK });
    // No body: the native transfer sends a GET, which allows ranged parts.
    expect(body).toBeUndefined();
  });

  test('downloadStream reports a failed download as false', async () => {
    vi.mocked(tauriDownload).mockRejectedValueOnce(
      'request failed with status code 409: {"error_summary": "path/not_found/.."}',
    );
    expect(await make().downloadStream!(BOOK, '/local/book.epub')).toBe(false);
    expect(tauriDownload).toHaveBeenCalledTimes(1);
  });

  test('downloadStream retries a native 503', async () => {
    vi.mocked(tauriDownload).mockRejectedValueOnce('request failed with status code 503: busy');
    expect(await make().downloadStream!(BOOK, '/local/book.epub')).toBe(true);
    expect(tauriDownload).toHaveBeenCalledTimes(2);
  });
});
