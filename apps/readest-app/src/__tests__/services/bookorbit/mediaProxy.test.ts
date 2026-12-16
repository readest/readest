// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookOrbitClient } from '@/services/bookorbit/client';

const h = vi.hoisted(() => ({
  getMediaProxyBase: vi.fn(),
  client: null as unknown,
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
