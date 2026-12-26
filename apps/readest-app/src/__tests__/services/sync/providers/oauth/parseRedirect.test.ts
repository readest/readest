// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { parseRedirect } from '@/services/sync/providers/oauth/parseRedirect';

const REDIRECT_URI = 'com.googleusercontent.apps.cid:/oauthredirect';
const ONEDRIVE_REDIRECT_URI = 'readest-onedrive://auth';

describe('parseRedirect', () => {
  test('returns the code when target, state and code are all valid', () => {
    const url = `${REDIRECT_URI}?code=AUTH_CODE&state=STATE`;
    expect(parseRedirect(url, 'STATE', REDIRECT_URI)).toEqual({ code: 'AUTH_CODE' });
  });

  test('rejects a URL aimed at a different scheme/path (target guard)', () => {
    const url = 'readest://auth-callback?code=AUTH_CODE&state=STATE';
    expect(() => parseRedirect(url, 'STATE', REDIRECT_URI)).toThrow(/target mismatch/i);
  });

  test('rejects a right-scheme but wrong-path redirect', () => {
    const url = 'com.googleusercontent.apps.cid:/somethingelse?code=AUTH_CODE&state=STATE';
    expect(() => parseRedirect(url, 'STATE', REDIRECT_URI)).toThrow(/target mismatch/i);
  });

  test('accepts a root slash added to an authority-style redirect URI', () => {
    const url = `${ONEDRIVE_REDIRECT_URI}/?code=AUTH_CODE&state=STATE`;
    expect(parseRedirect(url, 'STATE', ONEDRIVE_REDIRECT_URI)).toEqual({ code: 'AUTH_CODE' });
  });

  test('rejects a hostless redirect whose path names the authority', () => {
    const url = 'readest-onedrive:////auth?code=AUTH_CODE&state=STATE';
    expect(() => parseRedirect(url, 'STATE', ONEDRIVE_REDIRECT_URI)).toThrow(/target mismatch/i);
  });

  test('rejects a right-scheme but wrong-host redirect', () => {
    const url = 'readest-onedrive://attacker/?code=SECRET_CODE&state=SECRET_STATE';
    let thrown: unknown;
    try {
      parseRedirect(url, 'STATE', ONEDRIVE_REDIRECT_URI);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/target mismatch/i);
    expect((thrown as Error).message).not.toContain('SECRET_CODE');
    expect((thrown as Error).message).not.toContain('SECRET_STATE');
  });

  test('surfaces a provider error param ahead of the CSRF/code checks', () => {
    const url = `${REDIRECT_URI}?error=access_denied&state=WRONG`;
    expect(() => parseRedirect(url, 'STATE', REDIRECT_URI)).toThrow(/access_denied/);
  });

  test('rejects a state mismatch (CSRF guard)', () => {
    const url = `${REDIRECT_URI}?code=AUTH_CODE&state=WRONG`;
    expect(() => parseRedirect(url, 'STATE', REDIRECT_URI)).toThrow(/state mismatch/i);
  });

  test('rejects a redirect with no code', () => {
    const url = `${REDIRECT_URI}?state=STATE`;
    expect(() => parseRedirect(url, 'STATE', REDIRECT_URI)).toThrow(
      /missing the authorization code/i,
    );
  });
});

// Chromium < 130 (older Android System WebViews) parses non-special schemes such
// as `readest-onedrive://auth/` as an opaque path: empty host, `//auth/` path.
const RealURL = URL;
class LegacyOpaqueURL extends RealURL {
  override get host() {
    return this.isSpecial() ? super.host : '';
  }
  override get pathname() {
    return this.isSpecial() || !super.host ? super.pathname : `//${super.host}${super.pathname}`;
  }
  private isSpecial() {
    return ['http:', 'https:', 'ws:', 'wss:', 'ftp:', 'file:'].includes(this.protocol);
  }
}

describe('parseRedirect with an older opaque-path URL parser', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', LegacyOpaqueURL);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('parser stub reproduces the older WebView representation', () => {
    const url = new URL(`${ONEDRIVE_REDIRECT_URI}/`);
    expect(url.host).toBe('');
    expect(url.pathname).toBe('//auth/');
  });

  test('accepts a root slash added to an authority-style redirect URI', () => {
    const url = `${ONEDRIVE_REDIRECT_URI}/?code=AUTH_CODE&state=STATE`;
    expect(parseRedirect(url, 'STATE', ONEDRIVE_REDIRECT_URI)).toEqual({ code: 'AUTH_CODE' });
  });

  test('accepts the exact authority-style redirect URI', () => {
    const url = `${ONEDRIVE_REDIRECT_URI}?code=AUTH_CODE&state=STATE`;
    expect(parseRedirect(url, 'STATE', ONEDRIVE_REDIRECT_URI)).toEqual({ code: 'AUTH_CODE' });
  });

  test.each([
    'readest-onedrive://attacker/?code=AUTH_CODE&state=STATE',
    'readest-onedrive://auth/other?code=AUTH_CODE&state=STATE',
    'readest-onedrive://auth//?code=AUTH_CODE&state=STATE',
    'readest-onedrive://auth:8080/?code=AUTH_CODE&state=STATE',
    'readest-onedrive://user@auth/?code=AUTH_CODE&state=STATE',
  ])('rejects a different routing target: %s', (url) => {
    expect(() => parseRedirect(url, 'STATE', ONEDRIVE_REDIRECT_URI)).toThrow(/target mismatch/i);
  });

  test('still enforces the state check', () => {
    const url = `${ONEDRIVE_REDIRECT_URI}/?code=AUTH_CODE&state=OTHER`;
    expect(() => parseRedirect(url, 'STATE', ONEDRIVE_REDIRECT_URI)).toThrow(/state mismatch/i);
  });
});
