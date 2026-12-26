// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import * as webdav from '@/services/sync/providers/webdav/client';
import { buildGoogleDriveProvider } from '@/services/sync/providers/gdrive/buildGoogleDriveProvider';
import { buildOneDriveProvider } from '@/services/sync/providers/onedrive/buildOneDriveProvider';
import { buildDropboxProvider } from '@/services/sync/providers/dropbox/buildDropboxProvider';
import { createS3Provider } from '@/services/sync/providers/s3/S3Provider';

/**
 * Tauri's http plugin keeps each response, and the connection under it, until
 * its body is read to the end or cancelled. A sync request whose body nobody
 * reads leaks a socket, and a library-sized sync runs out of file descriptors
 * (#8740). The plugin is emulated over IPC below, so these tests drive the
 * real plugin `fetch` through every provider and count responses left open.
 */

vi.mock('@/services/sync/providers/gdrive/driveTokenStore', () => ({
  createDriveTokenPersistence: async () => ({}),
}));
vi.mock('@/services/sync/providers/gdrive/googleDriveAuth', () => ({
  createGoogleDriveAuth: () => ({ getAccessToken: async () => 'token' }),
}));
vi.mock('@/services/sync/providers/onedrive/onedriveTokenStore', () => ({
  createOneDriveTokenPersistence: async () => ({}),
}));
vi.mock('@/services/sync/providers/onedrive/onedriveAuth', () => ({
  createOneDriveAuth: () => ({ getAccessToken: async () => 'token' }),
}));
vi.mock('@/services/sync/providers/dropbox/dropboxAuth', () => ({
  createDropboxTokenPersistence: async () => ({}),
  createDropboxAuth: () => ({ getAccessToken: async () => 'token' }),
}));

interface Reply {
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

let route: (method: string, url: string) => Reply;
/** Responses the "Rust side" still holds. */
const open = new Set<number>();

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
  const requests = new Map<number, { method: string; url: string }>();
  const bodies = new Map<number, string>();
  let rid = 0;
  mockIPC((cmd, args) => {
    const { rid: id, clientConfig } = args as {
      rid: number;
      clientConfig: { method: string; url: string };
    };
    if (cmd === 'plugin:http|fetch') {
      requests.set(++rid, clientConfig);
      return rid;
    }
    if (cmd === 'plugin:http|fetch_send') {
      const { method, url } = requests.get(id)!;
      const reply = route(method, url);
      open.add(++rid);
      bodies.set(rid, method === 'HEAD' ? '' : (reply.body ?? ''));
      const headers = Object.entries(reply.headers ?? {});
      return { status: reply.status, statusText: '', url, headers, rid };
    }
    // A stream pulls its first chunk as soon as it's built, so an empty body
    // (HEAD, S3's PUT reply) reaches its end unread. A non-empty one doesn't.
    if (cmd === 'plugin:http|fetch_read_body') {
      const body = bodies.get(id);
      if (body) {
        bodies.set(id, '');
        return [...new TextEncoder().encode(body), 0];
      }
      open.delete(id); // end of body: the plugin closes the response
      return [1];
    }
    if (cmd === 'plugin:http|fetch_cancel_body') open.delete(id);
    return null;
  });
});

afterEach(() => {
  clearMocks();
  vi.unstubAllEnvs();
  open.clear();
});

const dav = { serverUrl: 'https://dav.example.com', username: 'alice', password: 'secret' };

const webdavCases: [string, number, () => Promise<unknown>][] = [
  ['putFile', 201, () => webdav.putFile(dav, '/a.json', '{}')],
  ['putFileBinary', 201, () => webdav.putFileBinary(dav, '/a.epub', new ArrayBuffer(1))],
  ['mkdir', 405, () => webdav.mkdir(dav, '/dir')],
  ['deleteFile', 200, () => webdav.deleteFile(dav, '/a.epub')],
  ['deleteDirectory', 207, () => webdav.deleteDirectory(dav, '/dir')],
  ['checkConnection', 207, () => webdav.checkConnection(dav, '/')],
  ['listDirectory error', 500, () => webdav.listDirectory(dav, '/')],
  ['getFile error', 500, () => webdav.getFile(dav, '/a.json')],
  ['getFileBinary error', 403, () => webdav.getFileBinary(dav, '/a.epub')],
];

test.each(webdavCases)('WebDAV %s releases its response (%i)', async (_name, status, run) => {
  route = () => ({ status, body: 'Created' });
  await run().catch(() => {});
  expect(open.size).toBe(0);
});

test('WebDAV reads still get their bodies', async () => {
  route = () => ({ status: 200, body: '{"a":1}' });
  await expect(webdav.getFile(dav, '/a.json')).resolves.toBe('{"a":1}');
  const bytes = await webdav.getFileBinary(dav, '/a.json');
  expect(new TextDecoder().decode(bytes!)).toBe('{"a":1}');
  route = () => ({
    status: 207,
    body:
      '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dir/a.epub</d:href>' +
      '<d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response></d:multistatus>',
  });
  const entries = await webdav.listDirectory(dav, '/dir');
  expect(entries.map((e) => e.name)).toEqual(['a.epub']);
  expect(open.size).toBe(0);
});

test('Google Drive releases a retried 503 and a 404', async () => {
  let busy = true;
  route = (_method, url) => {
    if (url.includes('alt=media')) return { status: 404, body: '{"error":{"code":404}}' };
    if (busy) {
      busy = false;
      return { status: 503, body: 'busy', headers: { 'Retry-After': '0' } };
    }
    return { status: 200, body: '{"files":[{"id":"f1"}]}' };
  };
  const drive = await buildGoogleDriveProvider();
  await expect(drive!.readText('/Readest/a.json')).resolves.toBeNull();
  expect(busy).toBe(false);
  expect(open.size).toBe(0);
});

test('OneDrive releases a PUT reply and a 404', async () => {
  route = (method) =>
    method === 'PUT'
      ? { status: 201, body: '{"id":"i1","name":"a.json"}' }
      : { status: 404, body: '{"error":{"code":"itemNotFound"}}' };
  const onedrive = await buildOneDriveProvider();
  await onedrive!.writeText('/Readest/a.json', '{}');
  await expect(onedrive!.readText('/Readest/b.json')).resolves.toBeNull();
  expect(open.size).toBe(0);
});

test('Dropbox releases an upload reply, a retried 429 and a 409', async () => {
  let busy = true;
  route = (_method, url) => {
    if (url.endsWith('/files/download')) {
      return { status: 409, body: '{"error_summary":"path/not_found/.."}' };
    }
    if (busy) {
      busy = false;
      return { status: 429, body: '{"error_summary":"too_many_requests/"}' };
    }
    return { status: 200, body: '{"name":"a.json","rev":"r1"}' };
  };
  const dropbox = await buildDropboxProvider();
  await dropbox!.writeText('/Readest/a.json', '{}');
  await expect(dropbox!.readText('/Readest/b.json')).resolves.toBeNull();
  expect(busy).toBe(false);
  expect(open.size).toBe(0);
});

test('S3 releases a 404 error body, and keeps response headers', async () => {
  route = (method) =>
    method === 'PUT' ? { status: 200 } : { status: 404, body: '<Error>NoSuchKey</Error>' };
  const s3 = createS3Provider({
    endpoint: 'https://s3.example.com',
    bucket: 'readest',
    accessKeyId: 'AKID',
    secretAccessKey: 'SECRET',
  });
  await s3.writeText('/Readest/a.json', '{}');
  await expect(s3.head('/Readest/b.json')).resolves.toBeNull();
  await expect(s3.readText('/Readest/b.json')).resolves.toBeNull();
  route = () => ({ status: 200, headers: { 'content-length': '7', etag: '"e1"' } });
  await expect(s3.head('/Readest/a.json')).resolves.toEqual({ size: 7, etag: 'e1' });
  expect(open.size).toBe(0);
});
