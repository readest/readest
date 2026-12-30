// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookOrbitClient } from '@/services/bookorbit/client';

const h = vi.hoisted(() => ({
  getMediaProxyBase: vi.fn(),
  invoke: vi.fn(),
  tauriFetch: vi.fn(),
  isIOSApp: false,
  client: null as unknown,
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: h.tauriFetch }));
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
  h.tauriFetch.mockReset().mockResolvedValue(new Response(null));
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

// #10135
describe('revokeBookOrbitStream', () => {
  const load = () => import('@/services/bookorbit/mediaProxy');

  it('takes the bearer and the headers from the proxy, and stops renewing them', async () => {
    h.client = makeClient();
    const { openBookOrbitMediaProxy, revokeBookOrbitStream, PROXY_REFRESH_MS } = await load();
    await openBookOrbitMediaProxy(makeClient());
    h.getMediaProxyBase.mockClear();

    await revokeBookOrbitStream();
    const cleared = { origin: 'https://home.example', authorization: '', headers: {} };
    expect(h.getMediaProxyBase.mock.calls).toEqual([[cleared]]);

    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS * 2);
    expect(h.getMediaProxyBase).toHaveBeenCalledTimes(1);
  });

  it('takes them from the native player on iOS', async () => {
    h.isIOSApp = true;
    const { openBookOrbitMediaProxy, revokeBookOrbitStream } = await load();
    await openBookOrbitMediaProxy(makeClient());
    h.invoke.mockClear();

    await revokeBookOrbitStream();
    expect(h.invoke.mock.calls).toEqual([
      ['plugin:native-tts|playout_control', { payload: { action: 'clear-stream-auth' } }],
    ]);
  });

  it('is not undone by a renewal that was under way', async () => {
    const client = makeClient();
    h.client = client;
    const { openBookOrbitMediaProxy, revokeBookOrbitStream, PROXY_REFRESH_MS } = await load();
    await openBookOrbitMediaProxy(client);
    let signedIn = () => {};
    vi.spyOn(client, 'refreshAccessToken').mockReturnValue(
      new Promise((resolve) => {
        signedIn = () => resolve(undefined as never);
      }),
    );
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);
    h.getMediaProxyBase.mockClear();

    await revokeBookOrbitStream();
    signedIn();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.getMediaProxyBase).toHaveBeenCalledTimes(1);
  });

  it('is not undone by a sign-in that was under way', async () => {
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://home.example',
        username: 'reader',
        password: 'pw',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: vi.fn() },
    );
    h.client = client;
    const { openBookOrbitMediaProxy, revokeBookOrbitStream, PROXY_REFRESH_MS } = await load();
    let signedIn = () => {};
    vi.spyOn(client, 'refreshAccessToken').mockReturnValue(
      new Promise((resolve) => {
        signedIn = () => resolve(undefined as never);
      }),
    );
    const opened = openBookOrbitMediaProxy(client);
    await revokeBookOrbitStream();
    signedIn();
    expect(await opened).toBeNull();
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);
    expect(h.getMediaProxyBase).not.toHaveBeenCalled();
  });

  // The app runs each command on a thread of its own: only one that is sent
  // after the answer to the other is certain to come after it.
  it('is not undone by the grant that was being given', async () => {
    const { openBookOrbitMediaProxy, revokeBookOrbitStream, PROXY_REFRESH_MS } = await load();
    let given = () => {};
    h.getMediaProxyBase.mockReturnValueOnce(
      new Promise((resolve) => {
        given = () => resolve('http://127.0.0.1:41234/s3cret');
      }),
    );
    const opened = openBookOrbitMediaProxy(makeClient());
    const revoked = revokeBookOrbitStream();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.getMediaProxyBase).toHaveBeenCalledTimes(1);
    given();
    await revoked;
    const cleared = { origin: 'https://home.example', authorization: '', headers: {} };
    expect(h.getMediaProxyBase.mock.lastCall).toEqual([cleared]);
    expect(await opened).toBeNull();
    h.client = makeClient();
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);
    expect(h.getMediaProxyBase).toHaveBeenCalledTimes(2);
  });

  it('clears the native player on iOS after a grant, and before the next', async () => {
    h.isIOSApp = true;
    const { openBookOrbitMediaProxy, revokeBookOrbitStream } = await load();
    const answers: Array<() => void> = [];
    h.invoke.mockImplementation(() => new Promise<void>((resolve) => answers.push(resolve)));
    const actions = () => h.invoke.mock.calls.map((call) => call[1].payload.action);

    void openBookOrbitMediaProxy(makeClient());
    await vi.advanceTimersByTimeAsync(0);
    void revokeBookOrbitStream();
    void openBookOrbitMediaProxy(makeClient());
    await vi.advanceTimersByTimeAsync(0);
    expect(actions()).toEqual(['set-stream-auth']);
    answers[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(actions()).toEqual(['set-stream-auth', 'clear-stream-auth']);
    answers[1]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(actions()).toEqual(['set-stream-auth', 'clear-stream-auth', 'set-stream-auth']);
  });

  // The renewal of the first server must not come back over the second one's.
  it('ends a renewal even when another server is connected meanwhile', async () => {
    const first = makeClient();
    h.client = first;
    const { openBookOrbitMediaProxy, revokeBookOrbitStream, PROXY_REFRESH_MS } = await load();
    await openBookOrbitMediaProxy(first);
    let signedIn = () => {};
    vi.spyOn(first, 'refreshAccessToken').mockReturnValue(
      new Promise((resolve) => {
        signedIn = () => resolve(undefined as never);
      }),
    );
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);
    await revokeBookOrbitStream();
    const second = new BookOrbitClient(
      {
        serverUrl: 'https://other.example',
        username: '',
        password: '',
        apiKey: 'key-2',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: vi.fn() },
    );
    h.client = second;
    await openBookOrbitMediaProxy(second);
    h.getMediaProxyBase.mockClear();
    signedIn();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.getMediaProxyBase).not.toHaveBeenCalled();
  });

  it('is not undone on iOS by a grant that was still being checked', async () => {
    h.isIOSApp = true;
    const client = new BookOrbitClient(
      {
        serverUrl: 'https://nas.home',
        username: '',
        password: '',
        apiKey: 'key-1',
        allowSelfSignedCert: true,
      },
      { onTokensUpdated: vi.fn() },
    );
    const { openBookOrbitMediaProxy, revokeBookOrbitStream } = await load();
    let reached = () => {};
    h.tauriFetch.mockReturnValue(
      new Promise((resolve) => {
        reached = () => resolve(new Response(null));
      }),
    );
    const opened = openBookOrbitMediaProxy(client);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.tauriFetch).toHaveBeenCalledTimes(1);

    await revokeBookOrbitStream();
    reached();
    expect(await opened).toBeNull();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('asks nothing of a player that was never used', async () => {
    const { revokeBookOrbitStream } = await load();
    await revokeBookOrbitStream();
    expect(h.getMediaProxyBase).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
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
    // The server it can't reach revokes the grant a previous server left.
    expect(h.invoke.mock.calls.map((call) => call[1].payload.action)).toEqual([
      'clear-stream-auth',
      'set-stream-auth',
    ]);
  });

  // A form can save "Https://Home.Example", which the native player would
  // read as a file path; the grant and the tracks share one lowercased base.
  it('lowercases the scheme and host for the grant and the tracks alike', async () => {
    h.isIOSApp = true;
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');
    const client = new BookOrbitClient(
      {
        serverUrl: 'Https://Home.Example/bookorbit/',
        username: '',
        password: '',
        apiKey: 'key-1',
        allowSelfSignedCert: false,
      },
      { onTokensUpdated: vi.fn() },
    );

    const streamUrl = await openBookOrbitMediaProxy(client);

    expect(streamUrl!('/api/v1/audiobooks/8/assets/a/content')).toBe(
      'https://home.example/bookorbit/api/v1/audiobooks/8/assets/a/content',
    );
    expect(h.invoke.mock.calls[0]![1].payload.path).toBe(
      'https://home.example/bookorbit/api/v1/audiobooks/',
    );
  });

  // ATS lets trust be relaxed only for hosts it has an exception for, so the
  // native loader can't accept a self-signed certificate on a named host: a
  // server allowed one is reached with verification on first.
  it('leaves a named host whose certificate the system rejects to the whole-track path', async () => {
    h.isIOSApp = true;
    h.tauriFetch.mockRejectedValue(new Error('invalid peer certificate: UnknownIssuer'));
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');
    const at = (serverUrl: string) =>
      openBookOrbitMediaProxy(
        new BookOrbitClient(
          { serverUrl, username: '', password: '', apiKey: 'k', allowSelfSignedCert: true },
          { onTokensUpdated: vi.fn() },
        ),
      );

    expect(await at('https://nas.home')).toBeNull();
    expect(h.tauriFetch).toHaveBeenCalledExactlyOnceWith('https://nas.home/', { method: 'HEAD' });
    expect(h.invoke).toHaveBeenCalledExactlyOnceWith('plugin:native-tts|playout_control', {
      payload: { action: 'clear-stream-auth' },
    });
    // An IP address is outside ATS, so the loader's own trust answer applies.
    expect(await at('https://192.168.1.5')).not.toBeNull();
    expect(h.tauriFetch).toHaveBeenCalledTimes(1);
  });

  // The audiobook and paired narration wait on this check before playing.
  it('gives up on a trust check that never answers', async () => {
    h.isIOSApp = true;
    h.tauriFetch.mockReturnValue(new Promise(() => {}));
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');

    const opened = openBookOrbitMediaProxy(
      new BookOrbitClient(
        {
          serverUrl: 'https://nas.home',
          username: '',
          password: '',
          apiKey: 'k',
          allowSelfSignedCert: true,
        },
        { onTokensUpdated: vi.fn() },
      ),
    );
    await vi.advanceTimersByTimeAsync(15_000);

    expect(await Promise.race([opened, Promise.resolve('still waiting')])).toBeNull();
    expect(h.invoke).toHaveBeenCalledExactlyOnceWith('plugin:native-tts|playout_control', {
      payload: { action: 'clear-stream-auth' },
    });
  });

  // The bearer has to win: a custom "authorization" beside "Authorization"
  // reached the server in whichever order the native dictionary iterated.
  it('drops a custom Authorization header in any case for the bearer', async () => {
    h.isIOSApp = true;
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');

    await openBookOrbitMediaProxy(
      new BookOrbitClient(
        {
          serverUrl: 'https://home.example',
          username: '',
          password: '',
          apiKey: 'key-1',
          customHeaders: { authorization: 'Basic cHJveHk=', 'X-Proxy': 'p1' },
          allowSelfSignedCert: false,
        },
        { onTokensUpdated: vi.fn() },
      ),
    );

    expect(h.invoke.mock.calls[0]![1].payload.headers).toEqual({
      'X-Proxy': 'p1',
      Authorization: 'Bearer key-1',
    });
  });

  const selfSignedAt = (serverUrl: string) =>
    new BookOrbitClient(
      { serverUrl, username: '', password: '', apiKey: 'k', allowSelfSignedCert: true },
      { onTokensUpdated: vi.fn() },
    );
  const actions = () => h.invoke.mock.calls.map((call) => call[1].payload.action);

  // A blip on a refresh's trust check must not cut off the stream it serves.
  it('keeps the grant when a refresh check fails for the same server', async () => {
    h.isIOSApp = true;
    h.client = selfSignedAt('https://nas.home');
    const { openBookOrbitMediaProxy, PROXY_REFRESH_MS } = await import(
      '@/services/bookorbit/mediaProxy'
    );
    await openBookOrbitMediaProxy(selfSignedAt('https://nas.home'));

    h.tauriFetch.mockRejectedValue(new Error('connection reset'));
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);

    expect(actions()).toEqual(['set-stream-auth']);
  });

  it('revokes the grant when the server switches to one it cannot reach', async () => {
    h.isIOSApp = true;
    h.client = selfSignedAt('https://nas.home');
    const { openBookOrbitMediaProxy, PROXY_REFRESH_MS } = await import(
      '@/services/bookorbit/mediaProxy'
    );
    await openBookOrbitMediaProxy(selfSignedAt('https://nas.home'));

    h.client = selfSignedAt('http://bookorbit.lan');
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);

    expect(actions()).toEqual(['set-stream-auth', 'clear-stream-auth']);
  });

  it('revokes the grant once BookOrbit is disconnected', async () => {
    h.isIOSApp = true;
    h.client = selfSignedAt('https://nas.home');
    const { openBookOrbitMediaProxy, PROXY_REFRESH_MS } = await import(
      '@/services/bookorbit/mediaProxy'
    );
    await openBookOrbitMediaProxy(selfSignedAt('https://nas.home'));

    h.client = null;
    await vi.advanceTimersByTimeAsync(PROXY_REFRESH_MS);

    expect(actions()).toEqual(['set-stream-auth', 'clear-stream-auth']);
  });

  // A check for the old server that lands after the switch owns nothing.
  it('ignores a trust check overtaken by a later grant', async () => {
    h.isIOSApp = true;
    let answer: (ok: boolean) => void = () => {};
    h.tauriFetch.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        answer = (ok) => (ok ? resolve(new Response(null)) : reject(new Error('reset')));
      }),
    );
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');

    const stale = openBookOrbitMediaProxy(selfSignedAt('https://old.home'));
    await openBookOrbitMediaProxy(selfSignedAt('https://192.168.1.5'));
    answer(false);

    expect(await stale).toBeNull();
    expect(actions()).toEqual(['set-stream-auth']);
    expect(h.invoke.mock.calls[0]![1].payload.path).toBe('https://192.168.1.5/api/v1/audiobooks/');
  });

  it('gives no stream URL when the native player refuses the headers', async () => {
    h.isIOSApp = true;
    h.invoke.mockRejectedValue(new Error('Unknown playout action: set-stream-auth'));
    const { openBookOrbitMediaProxy } = await import('@/services/bookorbit/mediaProxy');

    expect(await openBookOrbitMediaProxy(makeClient())).toBeNull();
  });
});
