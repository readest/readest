// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import {
  openDesktopAuthSession,
  runDesktopDeepLinkOAuth,
  type DesktopDeepLinkDeps,
} from '@/services/sync/providers/oauth/oauthDesktop';
import type { OAuthClientConfig } from '@/services/sync/providers/oauth/oauthFlow';

const CLIENT_ID = 'cid.apps.googleusercontent.com';
const REDIRECT = 'com.googleusercontent.apps.cid:/oauthredirect';

const CONFIG: OAuthClientConfig = {
  clientId: CLIENT_ID,
  scope: 'drive.file',
  authEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  redirectUri: REDIRECT,
  redirectScheme: 'com.googleusercontent.apps.cid',
  authParams: { access_type: 'offline', prompt: 'consent' },
};

const tokenJson = (): Response =>
  new Response(JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600 }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const exchangeFetch = () => vi.fn(async () => tokenJson());

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const baseDeps = (over: Partial<DesktopDeepLinkDeps>): DesktopDeepLinkDeps => ({
  openDefaultBrowser: vi.fn(async () => {}),
  spawnFreshBrowser: vi.fn(async () => {}),
  subscribeRedirects: vi.fn(async () => () => {}),
  fallbackDelayMs: 25_000,
  connectDeadlineMs: 900_000,
  ...over,
});

// These tests use real (tiny) timeouts rather than fake timers: the PKCE
// challenge runs on `crypto.subtle.digest`, which resolves on Node's threadpool
// and is therefore not flushed by fake timers.
describe('runDesktopDeepLinkOAuth', () => {
  test('opens the default browser, captures the routed redirect, and exchanges the code', async () => {
    let onUrl!: (url: string) => void;
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async (cb) => {
        onUrl = cb;
        return () => {};
      }),
      // Simulate the OS routing the redirect back once consent opens, echoing
      // the exact `state` the flow generated (read off the consent URL).
      openDefaultBrowser: vi.fn(async (url) => {
        const state = new URL(url).searchParams.get('state');
        queueMicrotask(() => onUrl(`${REDIRECT}?code=CODE&state=${state}`));
      }),
    });
    const fetchFn = exchangeFetch();

    const tokens = await runDesktopDeepLinkOAuth(CONFIG, fetchFn, deps);

    expect(deps.openDefaultBrowser).toHaveBeenCalledTimes(1);
    expect(tokens.accessToken).toBe('AT');
    expect(tokens.refreshToken).toBe('RT');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // The redirect arrived in time, so the cold-browser fallback never fired.
    expect(deps.spawnFreshBrowser).not.toHaveBeenCalled();
  });

  test('passes a client secret from the config to the token exchange', async () => {
    let onUrl!: (url: string) => void;
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async (cb) => {
        onUrl = cb;
        return () => {};
      }),
      openDefaultBrowser: vi.fn(async (url) => {
        const state = new URL(url).searchParams.get('state');
        queueMicrotask(() => onUrl(`${REDIRECT}?code=CODE&state=${state}`));
      }),
    });
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => tokenJson());

    await runDesktopDeepLinkOAuth({ ...CONFIG, clientSecret: 'secret' }, fetchFn, deps);

    const form = new URLSearchParams(fetchFn.mock.calls[0]?.[1].body as string);
    expect(form.get('client_secret')).toBe('secret');
  });

  test('ignores another link on a shared scheme until its own redirect arrives', async () => {
    const config = { ...CONFIG, redirectUri: 'readest://neodb-auth', redirectScheme: 'readest' };
    let onUrl!: (url: string) => void;
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async (cb) => {
        onUrl = cb;
        return () => {};
      }),
      openDefaultBrowser: vi.fn(async (url) => {
        const state = new URL(url).searchParams.get('state');
        queueMicrotask(() => {
          onUrl('readest://book/abc');
          onUrl(`readest://neodb-auth?code=CODE&state=${state}`);
        });
      }),
    });

    const tokens = await runDesktopDeepLinkOAuth(config, exchangeFetch(), deps);

    expect(tokens.accessToken).toBe('AT');
  });

  test('fires the cold-browser fallback with the consent URL, then rejects at the deadline', async () => {
    const spawnFreshBrowser = vi.fn(async (_url: string) => {});
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async () => () => {}),
      spawnFreshBrowser,
      fallbackDelayMs: 10,
      connectDeadlineMs: 50,
    });
    const result = runDesktopDeepLinkOAuth(CONFIG, exchangeFetch(), deps).catch(
      (e: Error) => e.message,
    );

    await delay(90);
    expect(spawnFreshBrowser).toHaveBeenCalledTimes(1);
    expect(spawnFreshBrowser.mock.calls[0]![0]).toContain('accounts.google.com');
    expect(await result).toMatch(/did not complete in time/);
  });

  test('rejects when no redirect arrives before the hard deadline', async () => {
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async () => () => {}),
      fallbackDelayMs: 1_000_000,
      connectDeadlineMs: 20,
    });
    await expect(runDesktopDeepLinkOAuth(CONFIG, exchangeFetch(), deps)).rejects.toThrow(
      'Sign-in did not complete in time',
    );
  });
});

describe('openDesktopAuthSession', () => {
  test('opens the page and resolves with the redirect routed back to it', async () => {
    let onUrl!: (url: string) => void;
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async (cb) => {
        onUrl = cb;
        return () => {};
      }),
      openDefaultBrowser: vi.fn(async () => {
        queueMicrotask(() => {
          onUrl('readest://book/abc');
          onUrl('opds://authorize/#access_token=AT&state=S');
        });
      }),
    });

    const redirect = await openDesktopAuthSession(
      'https://auth.example/authorize?state=S',
      'opds://authorize/',
      deps,
    );

    expect(deps.openDefaultBrowser).toHaveBeenCalledWith('https://auth.example/authorize?state=S');
    expect(redirect).toBe('opds://authorize/#access_token=AT&state=S');
  });

  // A redirect that answers another sign-in (an earlier Sign In click's
  // browser tab) would end this one with a state mismatch.
  test('waits for the redirect carrying its own state', async () => {
    let onUrl!: (url: string) => void;
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async (cb) => {
        onUrl = cb;
        return () => {};
      }),
      openDefaultBrowser: vi.fn(async () => {
        queueMicrotask(() => {
          onUrl('opds://authorize/#access_token=OLD&state=EARLIER');
          onUrl('opds://authorize/?error=access_denied&state=EARLIER');
          onUrl('opds://authorize/#access_token=AT&state=S');
        });
      }),
    });

    expect(
      await openDesktopAuthSession(
        'https://auth.example/authorize?state=S',
        'opds://authorize/',
        deps,
      ),
    ).toBe('opds://authorize/#access_token=AT&state=S');
  });

  // The page abandons a sign-in when it is left or started again.
  test('stops waiting, and opens no fallback browser, once aborted', async () => {
    const unlisten = vi.fn();
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async () => unlisten),
      fallbackDelayMs: 10,
    });
    const abort = new AbortController();

    const session = openDesktopAuthSession(
      'https://auth.example/authorize',
      'opds://authorize/',
      deps,
      abort.signal,
    );
    await delay(0);
    abort.abort(new Error('left'));
    await expect(session).rejects.toThrow('left');
    expect(unlisten).toHaveBeenCalled();
    await delay(30);
    expect(deps.spawnFreshBrowser).not.toHaveBeenCalled();
  });

  // Abandoned while the browser is still starting: the caller hears at once,
  // and nothing is left rejecting unobserved.
  test('ends at once when aborted before the browser has opened', async () => {
    const unlisten = vi.fn();
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async () => unlisten),
      openDefaultBrowser: vi.fn(() => new Promise<void>(() => {})),
    });
    const abort = new AbortController();

    const session = openDesktopAuthSession(
      'https://auth.example/authorize',
      'opds://authorize/',
      deps,
      abort.signal,
    );
    await delay(0);
    abort.abort(new Error('left'));
    await expect(session).rejects.toThrow('left');
    expect(unlisten).toHaveBeenCalled();
  });

  test('stops waiting at once when the browser cannot be opened', async () => {
    const unlisten = vi.fn();
    const deps = baseDeps({
      subscribeRedirects: vi.fn(async () => unlisten),
      openDefaultBrowser: vi.fn(async () => {
        throw new Error('no browser');
      }),
      fallbackDelayMs: 10,
    });

    await expect(
      openDesktopAuthSession('https://auth.example/authorize', 'opds://authorize/', deps),
    ).rejects.toThrow('no browser');
    expect(unlisten).toHaveBeenCalled();
    // The cold-browser fallback would open the page for a sign-in nobody awaits.
    await delay(30);
    expect(deps.spawnFreshBrowser).not.toHaveBeenCalled();
  });
});
