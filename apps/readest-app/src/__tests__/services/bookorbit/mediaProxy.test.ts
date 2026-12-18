// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookOrbitClient } from '@/services/bookorbit/client';

const h = vi.hoisted(() => ({
  getMediaProxyBase: vi.fn(),
  invoke: vi.fn(),
  isIOSApp: false,
  client: null as unknown,
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  getInitializedAppService: () => ({ isIOSApp: h.isIOSApp }),
}));

vi.mock('@/services/audiobook/mediaProxy', () => ({
  getMediaProxyBase: h.getMediaProxyBase,
  proxiedMediaUrl: (base: string, upstreamUrl: string) =>
    `${base}/media?u=${encodeURIComponent(upstreamUrl)}`,
}));
vi.mock('@/services/bookorbit/createClient', () => ({ createBookOrbitClient: () => h.client }));

// BookOrbit under a subpath of a reverse proxy that wants a header of its own.
const makeClient = () =>
  new BookOrbitClient(
    {
      serverUrl: 'https://home.example/bookorbit/',
      username: '',
      password: '',
      apiKey: 'key-1',
      customHeaders: { 'CF-Access-Client-Id': 'id-1' },
      allowSelfSignedCert: false,
    },
    { onTokensUpdated: vi.fn() },
  );

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  h.getMediaProxyBase.mockReset().mockResolvedValue('http://127.0.0.1:41234/s3cret');
  h.invoke.mockReset().mockResolvedValue({ session: null });
  h.isIOSApp = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('openBookOrbitMediaProxy', () => {
  it('streams from the server URL, its subpath kept', async () => {
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');

    const streamUrl = await openBookOrbitMediaProxy(makeClient());

    const upstream = 'https://home.example/bookorbit/api/v1/audiobooks/8/assets/a/content';
    expect(streamUrl!('/api/v1/audiobooks/8/assets/a/content')).toBe(
      `http://127.0.0.1:41234/s3cret/media?u=${encodeURIComponent(upstream)}`,
    );
  });

  // The proxy fetches the audio, not the page, so it has to send what the
  // reverse proxy asks for: on the first registration and on every refresh.
  it('registers the custom headers with the bearer, and again on each refresh', async () => {
    h.client = makeClient();
    const { openBookOrbitMediaProxy, PROXY_REFRESH_MS } = await import(
      '@/services/bookorbit/mediaProxy'
    );

    await openBookOrbitMediaProxy(makeClient());
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);

    const grant = {
      origin: 'https://home.example',
      authorization: 'Bearer key-1',
      headers: { 'CF-Access-Client-Id': 'id-1' },
      allowSelfSignedCert: false,
    };
    expect(h.getMediaProxyBase.mock.calls).toEqual([[grant], [grant]]);
  });
});

// iOS plays through the app's own AVPlayer, which has no loopback proxy to go
// through: it streams the server's URL and sends the headers itself (#8870).
describe('openBookOrbitMediaProxy on iOS', () => {
  const streamAuth = {
    action: 'set-stream-auth',
    // BookOrbit's audiobook route only: another service on the same host
    // never gets these headers.
    path: 'https://home.example/bookorbit/api/v1/audiobooks/',
    headers: { 'CF-Access-Client-Id': 'id-1', Authorization: 'Bearer key-1' },
    allowSelfSignedCert: false,
  };

  it('streams the server URL and hands its headers to the native player', async () => {
    h.isIOSApp = true;
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');

    const streamUrl = await openBookOrbitMediaProxy(makeClient());

    expect(streamUrl!('/api/v1/audiobooks/8/assets/a/content')).toBe(
      'https://home.example/bookorbit/api/v1/audiobooks/8/assets/a/content',
    );
    expect(h.getMediaProxyBase).not.toHaveBeenCalled();
    expect(h.invoke).toHaveBeenCalledExactlyOnceWith('plugin:native-tts|playout_control', {
      payload: streamAuth,
    });
  });

  // The access token lasts 15 minutes and a track far longer; the native
  // loader reads the headers on every request, so a refresh only re-registers.
  it('registers the headers again on each refresh', async () => {
    h.isIOSApp = true;
    h.client = makeClient();
    const { openBookOrbitMediaProxy, PROXY_REFRESH_MS } = await import(
      '@/services/bookorbit/mediaProxy'
    );

    await openBookOrbitMediaProxy(makeClient());
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);

    expect(h.invoke.mock.calls).toEqual([
      ['plugin:native-tts|playout_control', { payload: streamAuth }],
      ['plugin:native-tts|playout_control', { payload: streamAuth }],
    ]);
  });

  // A password login's token lasts 15 minutes, and the WebView renewing it is
  // suspended while the phone is locked: the native loader signs in itself.
  it('hands the native player a sign-in for a password login', async () => {
    h.isIOSApp = true;
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://home.example/bookorbit',
        username: 'reader',
        password: 'pw-1',
        apiKey: '',
        customHeaders: {},
        allowSelfSignedCert: true,
      },
      { onTokensUpdated: vi.fn() },
    );
    vi.spyOn(client, 'refreshAccessToken').mockResolvedValue();

    await openBookOrbitMediaProxy(client);

    expect(h.invoke.mock.calls[0]![1].payload).toMatchObject({
      allowSelfSignedCert: true,
      loginUrl: 'https://home.example/bookorbit/api/v1/auth/login',
      loginBody: JSON.stringify({ username: 'reader', password: 'pw-1' }),
    });
  });

  // App Transport Security refuses plain http to a named host for AVPlayer
  // and URLSession alike; the whole-track path goes through the HTTP plugin.
  it('leaves a plain-http named host to the whole-track path', async () => {
    h.isIOSApp = true;
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');
    const at = (serverUrl: string) =>
      openBookOrbitMediaProxy(
        new BookOrbitClient(
          { serverUrl, username: '', password: '', apiKey: 'k', allowSelfSignedCert: false },
          { onTokensUpdated: vi.fn() },
        ),
      );

    expect(await at('http://bookorbit.lan:6060')).toBeNull();
    expect((await at('http://192.168.1.5:6060'))!('/a')).toBe('http://192.168.1.5:6060/a');
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it('gives no stream URL when the native player refuses the headers', async () => {
    h.isIOSApp = true;
    h.invoke.mockRejectedValue(new Error('Unknown playout action: set-stream-auth'));
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');

    expect(await openBookOrbitMediaProxy(makeClient())).toBeNull();
  });
});
