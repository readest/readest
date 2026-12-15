// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as client from '@/services/sync/providers/webdav/client';
import type { WebDAVConfig } from '@/services/sync/providers/webdav/client';

/**
 * Tauri's http plugin holds each response, and with it the TCP connection,
 * until the body is read to the end or cancelled. A request whose body is
 * never touched leaks a connection; a library-sized sync then exhausts the
 * process's file descriptors ("Too many open files") and imports stall.
 * Every helper must read or cancel the body on every path.
 */

const ORIGINAL_FETCH = globalThis.fetch;
const config: WebDAVConfig = {
  serverUrl: 'https://dav.example.com',
  username: 'alice',
  password: 'secret',
};

let cancel: ReturnType<typeof vi.fn<() => void>>;

/** Answer every request with `status` and a body whose cancel is a spy. */
const respond = (status: number, text?: string) => {
  globalThis.fetch = vi.fn(async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        if (text === undefined) return;
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
      cancel: () => cancel(),
    });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
};

beforeEach(() => {
  cancel = vi.fn<() => void>();
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

const cases: [string, number, () => Promise<unknown>][] = [
  ['putFile', 201, () => client.putFile(config, '/a.json', '{}')],
  ['putFileBinary', 201, () => client.putFileBinary(config, '/a.epub', new ArrayBuffer(1))],
  ['headFile', 200, () => client.headFile(config, '/a.epub')],
  ['mkdir', 405, () => client.mkdir(config, '/dir')],
  ['exists', 200, () => client.exists(config, '/a.epub')],
  ['deleteFile', 200, () => client.deleteFile(config, '/a.epub')],
  ['deleteDirectory', 207, () => client.deleteDirectory(config, '/dir')],
  ['checkConnection', 207, () => client.checkConnection(config, '/')],
  ['listDirectory error', 500, () => client.listDirectory(config, '/')],
  ['getFile error', 500, () => client.getFile(config, '/a.json')],
  ['getFileBinary error', 403, () => client.getFileBinary(config, '/a.epub')],
];

test.each(cases)('%s releases the response body (status %i)', async (_name, status, run) => {
  respond(status);
  await run().catch(() => {});
  expect(cancel).toHaveBeenCalled();
});

test('a successful GET keeps its body for the caller', async () => {
  respond(200, '{"a":1}');
  await expect(client.getFile(config, '/a.json')).resolves.toBe('{"a":1}');
  respond(200, 'epub');
  const bytes = await client.getFileBinary(config, '/a.epub');
  expect(new TextDecoder().decode(bytes!)).toBe('epub');
  expect(cancel).not.toHaveBeenCalled();
});

test('a successful listing keeps its body for the caller', async () => {
  respond(
    207,
    '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dir/a.epub</d:href>' +
      '<d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response></d:multistatus>',
  );
  const entries = await client.listDirectory(config, '/dir');
  expect(entries.map((entry) => entry.name)).toEqual(['a.epub']);
  expect(cancel).not.toHaveBeenCalled();
});
