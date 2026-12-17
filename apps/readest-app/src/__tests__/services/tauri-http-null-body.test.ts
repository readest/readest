import { afterEach, expect, test } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { fetch } from '@tauri-apps/plugin-http';

/**
 * The http plugin keeps each response, and its connection, until the body is
 * read or cancelled. A null-body status (e.g. 204 from a WebDAV DELETE) has no
 * stream to read or cancel, so the plugin must drop the response itself, or
 * every such reply leaks a socket. Covers patches/@tauri-apps__plugin-http@2.6.0.patch,
 * a backport of upstream's fix (plugin-http 2.9.0); drop both on upgrading.
 */

let calls: [string, unknown][] = [];

const serve = (status: number) =>
  mockIPC((cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'plugin:http|fetch') return 1;
    if (cmd === 'plugin:http|fetch_send') {
      return { status, statusText: '', url: 'https://dav.example.com/x', headers: [], rid: 2 };
    }
    return null;
  });

const dropped = () =>
  calls.some(
    ([cmd, args]) => cmd === 'plugin:http|fetch_cancel_body' && (args as { rid: number }).rid === 2,
  );

afterEach(() => {
  clearMocks();
  calls = [];
});

test.each([204, 205, 304])('a %i response drops its body on the Rust side', async (status) => {
  serve(status);
  const res = await fetch('https://dav.example.com/x', { method: 'DELETE' });
  expect(res.status).toBe(status);
  expect(dropped()).toBe(true);
});

test('a response with a body is left for the reader', async () => {
  serve(200);
  await fetch('https://dav.example.com/x');
  expect(dropped()).toBe(false);
});
