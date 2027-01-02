// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';

const coep = (path: string, userAgent = '') =>
  middleware(
    new NextRequest(`http://localhost:3000${path}`, { headers: { 'user-agent': userAgent } }),
  ).headers.get('Cross-Origin-Embedder-Policy');

describe('middleware CORS preflight', () => {
  const preflight = (requestedHeaders?: string) =>
    middleware(
      new NextRequest('https://web.readest.com/api/sync', {
        method: 'OPTIONS',
        headers: {
          origin: 'http://tauri.localhost',
          'access-control-request-method': 'POST',
          ...(requestedHeaders && { 'access-control-request-headers': requestedHeaders }),
        },
      }),
    );

  it('echoes the requested headers instead of a wildcard so the preflight cache covers Authorization', () => {
    // The Fetch spec excludes Authorization from wildcard matching in the
    // preflight cache, so `Allow-Headers: *` forces a fresh OPTIONS round trip
    // before every authenticated API call despite Max-Age (readest-web was
    // serving ~4M preflights/day because of this).
    const res = preflight('authorization,content-type');
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('authorization,content-type');
    expect(res.headers.get('Vary')).toContain('Access-Control-Request-Headers');
    expect(res.headers.get('Access-Control-Max-Age')).toBe('86400');
  });

  it('allows Authorization and Content-Type when the preflight requests no headers', () => {
    const res = preflight();
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Authorization, Content-Type');
  });

  it('allows PATCH so the native apps can approve a pending Send to Readest sender', () => {
    // The apps call this API cross-origin, so the webview drops any method
    // missing from this list before the request reaches the route.
    const methods = preflight().headers.get('Access-Control-Allow-Methods')?.split(', ');
    expect(methods).toContain('PATCH');
  });
});

describe('middleware cross-origin isolation headers', () => {
  it('serves COEP credentialless on the /s share landing so the R2 cover <img> loads', () => {
    // The cover redirects to a cross-origin R2 URL that can't carry a CORP
    // header; credentialless keeps the page isolated while allowing it.
    expect(coep('/s')).toBe('credentialless');
    expect(coep('/s/Qmup0X1A8ovl2FmKJKA8mB')).toBe('credentialless');
  });

  it.each([
    [
      'Chrome',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
      'credentialless',
    ],
    [
      'a Chromium older than the header value',
      'Mozilla/5.0 (Linux; Android 8.1.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/95.0.4638.74 Safari/537.36',
      'require-corp',
    ],
    [
      'Safari',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
      'require-corp',
    ],
    [
      'Chrome on iOS, which is WebKit',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0.0.0 Mobile/15E148 Safari/604.1',
      'require-corp',
    ],
    ['an unknown client', '', 'require-corp'],
  ])('lets pictures from other sites load where the page stays isolated: %s', (_name, ua, expected) => {
    // A browser that doesn't know `credentialless` drops the isolation Turso needs.
    for (const path of ['/', '/library', '/reader', '/settings', '/search']) {
      expect(coep(path, ua)).toBe(expected);
    }
  });

  it('always pairs COOP same-origin on document responses', () => {
    const res = middleware(new NextRequest('http://localhost:3000/s/tok'));
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  });

  it('does not put COEP on /api routes', () => {
    const res = middleware(new NextRequest('http://localhost:3000/api/share/tok'));
    expect(res.headers.get('Cross-Origin-Embedder-Policy')).toBeNull();
  });

  // The site of an AI app opens the page in a popup and waits for its answer.
  // COOP cuts the two apart for good, even after the popup has left Readest.
  describe('connecting an AI app', () => {
    const coop = (path: string, cookie = '') =>
      middleware(
        new NextRequest(`http://localhost:3000${path}`, { headers: { cookie } }),
      ).headers.get('Cross-Origin-Opener-Policy');

    it('keeps the popup in touch with its site, also through a social sign-in', () => {
      expect(coop('/authorize?client_id=c1')).toBeNull();
      expect(coop('/auth/callback', 'sign_in_return=%2Fauthorize%3Fclient_id%3Dc1')).toBeNull();
    });

    it('leaves every other sign-in isolated', () => {
      expect(coop('/auth/callback')).toBe('same-origin');
      expect(coop('/library', 'sign_in_return=%2Fauthorize%3Fclient_id%3Dc1')).toBe('same-origin');
    });

    it('can not be framed by another site', () => {
      const { headers } = middleware(new NextRequest('http://localhost:3000/authorize'));
      expect(headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
      expect(headers.get('X-Frame-Options')).toBe('DENY');
    });
  });
});
