// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ClientOptions } from '@tauri-apps/plugin-http';
import { allowsSelfSignedCert, tlsFetch, tlsFetchOptions } from '@/utils/tls';

describe('allowsSelfSignedCert', () => {
  it('keeps accepting self-signed certs for a server saved before the option existed', () => {
    expect(allowsSelfSignedCert({})).toBe(true);
  });

  it('follows an explicit choice', () => {
    expect(allowsSelfSignedCert({ allowSelfSignedCert: false })).toBe(false);
    expect(allowsSelfSignedCert({ allowSelfSignedCert: true })).toBe(true);
  });
});

describe('tlsFetchOptions', () => {
  it('relaxes certificate checks only when allowed', () => {
    expect(tlsFetchOptions(true)).toEqual({
      danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true },
    });
    expect(tlsFetchOptions(false)).toEqual({});
  });
});

describe('tlsFetch', () => {
  const relaxed = { danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true } };
  const redirect = (status: number, location: string) =>
    new Response(null, { status, headers: { Location: location } });
  const respond = (...responses: Response[]) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit & ClientOptions) => {
      const res = responses.shift();
      if (!res) throw new Error('unexpected request');
      return res;
    });
    return fetch;
  };

  it('checks the certificate on every hop of a request without the choice', async () => {
    const fetch = respond(redirect(302, '/feed/'), new Response('ok'));
    await tlsFetch(fetch, 'https://books.lan/feed', { method: 'GET' }, false);
    expect(fetch.mock.calls).toEqual([
      ['https://books.lan/feed', { method: 'GET', maxRedirections: 0 }],
      ['https://books.lan/feed/', { method: 'GET', maxRedirections: 0 }],
    ]);
  });

  it('passes a web proxy path through, where the browser follows redirects itself', async () => {
    const fetch = respond(new Response('feed'));
    const res = await tlsFetch(fetch, '/api/opds/proxy?url=x', {}, true);
    expect(await res.text()).toBe('feed');
  });

  it('keeps accepting self-signed certificates on redirects within the origin', async () => {
    const fetch = respond(redirect(302, '/opds/root'), new Response('feed'));
    const res = await tlsFetch(fetch, 'https://books.lan/opds', {}, true);
    expect(await res.text()).toBe('feed');
    expect(fetch.mock.calls.map(([url, init]) => [url, init.danger, init.maxRedirections])).toEqual(
      [
        ['https://books.lan/opds', relaxed.danger, 0],
        ['https://books.lan/opds/root', relaxed.danger, 0],
      ],
    );
  });

  it('verifies a redirect to another origin and sends it no credentials', async () => {
    const fetch = respond(redirect(302, 'https://cdn.example.com/book.epub'), new Response('epub'));
    const headers = { Authorization: 'Basic dTpw', Cookie: 's=1', Accept: '*/*' };
    const res = await tlsFetch(fetch, 'https://books.lan/get/1', { headers }, true);
    expect(await res.text()).toBe('epub');
    const [url, init] = fetch.mock.calls[1]!;
    expect(url).toBe('https://cdn.example.com/book.epub');
    expect(init.danger).toBeUndefined();
    expect(init.headers).toEqual({ accept: '*/*' });
  });

  const secrets = { 'X-Api-Key': 'k', 'X-Auth-Key': 'md5', Authorization: 'Basic dTpw' };
  const harmless = { Accept: '*/*', 'User-Agent': 'Readest', Origin: '', Range: 'bytes=0-1' };
  const kept = { accept: '*/*', 'user-agent': 'Readest', origin: '', range: 'bytes=0-1' };

  it.each([
    ['another host', true, 'https://books.lan/get', 'https://cdn.example.com/get'],
    ['another host, certificates checked', false, 'https://books.lan/get', 'https://cdn.lan/get'],
    ['another port', true, 'https://books.lan/get', 'https://books.lan:8443/get'],
    ['plain http', true, 'https://books.lan/get', 'http://books.lan/get'],
  ])("keeps a server's custom headers from %s", async (_name, allowed, from, to) => {
    const fetch = respond(redirect(302, to), new Response('ok'));
    await tlsFetch(fetch, from, { headers: { ...secrets, ...harmless } }, allowed);
    expect(fetch.mock.calls[1]![0]).toBe(to);
    expect(fetch.mock.calls[1]![1].headers).toEqual(kept);
  });

  // KOSync signs in with custom headers, and a server often answers plain http
  // with its own https address (#8888).
  it.each([
    true,
    false,
  ])('keeps custom headers when the same host upgrades to https (%s)', async (allowed) => {
    const fetch = respond(redirect(301, 'https://sync.lan:5001/syncs'), new Response('ok'));
    const headers = { 'X-Auth-User': 'u', 'X-Auth-Key': 'md5', Authorization: 'Basic dTpw' };
    await tlsFetch(fetch, 'http://sync.lan:5000/syncs', { headers }, allowed);
    expect(fetch.mock.calls[1]![1].headers).toEqual({ 'x-auth-user': 'u', 'x-auth-key': 'md5' });
    expect(fetch.mock.calls[1]![1].danger).toBeUndefined();
  });

  it('keeps custom headers from a host that a later redirect leads to', async () => {
    const fetch = respond(
      redirect(301, 'https://books.lan/get'),
      redirect(302, 'https://cdn.example.com/get'),
      redirect(302, 'https://books.lan/back'),
      new Response('ok'),
    );
    await tlsFetch(fetch, 'http://books.lan/get', { headers: { 'X-Api-Key': 'k' } }, true);
    expect(fetch.mock.calls.map(([, init]) => new Headers(init.headers).get('x-api-key'))).toEqual([
      'k',
      'k',
      null,
      null,
    ]);
  });

  it('turns a redirected POST into a GET unless the status keeps the method', async () => {
    const fetch = respond(
      redirect(303, '/done'),
      new Response('ok'),
      redirect(307, '/retry'),
      new Response('ok'),
    );
    await tlsFetch(fetch, 'https://books.lan/sync', { method: 'POST', body: '{}' }, true);
    await tlsFetch(fetch, 'https://books.lan/sync', { method: 'POST', body: '{}' }, true);
    expect(fetch.mock.calls.map(([, init]) => [init.method, init.body])).toEqual([
      ['POST', '{}'],
      ['GET', undefined],
      ['POST', '{}'],
      ['POST', '{}'],
    ]);
  });

  it.each([
    [301, 'PUT', 'PUT'],
    [302, 'PUT', 'PUT'],
    [301, 'PATCH', 'PATCH'],
    [303, 'PUT', 'GET'],
    [301, 'POST', 'GET'],
    [302, 'POST', 'GET'],
  ])('re-sends a %i-redirected %s as %s, as the HTTP client does', async (status, method, next) => {
    const fetch = respond(redirect(status, '/kosync/syncs/progress'), new Response('ok'));
    await tlsFetch(fetch, 'https://books.lan/syncs/progress', { method, body: '{}' }, true);
    const [url, init] = fetch.mock.calls[1]!;
    expect(url).toBe('https://books.lan/kosync/syncs/progress');
    expect([init.method, init.body]).toEqual([next, next === 'GET' ? undefined : '{}']);
  });

  it('gives up on a redirect loop', async () => {
    const fetch = vi.fn(async () => redirect(302, '/loop'));
    await expect(tlsFetch(fetch, 'https://books.lan/loop', {}, true)).rejects.toThrow(
      'Too many redirects',
    );
  });
});
