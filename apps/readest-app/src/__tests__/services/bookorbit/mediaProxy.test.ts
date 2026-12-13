// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRecoveringStreamClock,
  type RecoverableStreamClock,
} from '@/services/audiobook/AudiobookClock';
import { BookOrbitClient } from '@/services/bookorbit/client';
import type { BookOrbitTarget } from '@/services/bookorbit/client';

const mocks = vi.hoisted(() => ({
  getMediaProxyBase: vi.fn(),
  createBookOrbitClient: vi.fn(),
}));

vi.mock('@/services/audiobook/mediaProxy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/audiobook/mediaProxy')>();
  return {
    ...actual,
    getMediaProxyBase: mocks.getMediaProxyBase,
  };
});

vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: mocks.createBookOrbitClient,
}));

import {
  openBookOrbitMediaProxy,
  refreshBookOrbitMediaProxy,
} from '@/services/bookorbit/mediaProxy';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class FakeStreamClock implements RecoverableStreamClock {
  loads: Array<{ url: string; startAt: number }> = [];
  playCalls = 0;
  pauseCalls = 0;
  currentTime = 0;
  playbackRate = 1;
  paused = true;
  destroyed = false;
  #listeners = new Map<string, Set<() => void>>();

  async load(url: string, startAt: number): Promise<void> {
    this.loads.push({ url, startAt });
    this.currentTime = startAt;
    this.paused = true;
  }
  async play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
  }
  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }
  addEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void {
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
    this.#listeners.get(type)!.add(fn);
  }
  removeEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void {
    this.#listeners.get(type)?.delete(fn);
  }
  destroy(): void {
    this.destroyed = true;
  }
  emit(type: 'ended' | 'error' | 'timeupdate'): void {
    for (const fn of [...(this.#listeners.get(type) ?? [])]) fn();
  }
}

describe('BookOrbit mediaProxy (#8673)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mocks.getMediaProxyBase.mockReset();
    mocks.createBookOrbitClient.mockReset();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const makeClient = (overrides: Partial<BookOrbitTarget> = {}) =>
    new BookOrbitClient(
      {
        serverUrl: 'https://example.com/bookorbit/',
        username: 'admin',
        password: 'pw',
        accessToken: 'initial-token',
        customHeaders: { 'CF-Access-Client-Id': 'abc', 'X-Proxy': '1' },
        allowSelfSignedCert: false,
        ...overrides,
      },
      { onTokensUpdated: vi.fn() },
    );

  it('preserves full subpath serverUrl and forwards customHeaders to getMediaProxyBase', async () => {
    mocks.getMediaProxyBase.mockResolvedValue('http://127.0.0.1:45678/sec');
    const client = makeClient();

    const buildUrl = await openBookOrbitMediaProxy(client);
    expect(buildUrl).not.toBeNull();
    expect(mocks.getMediaProxyBase).toHaveBeenCalledWith({
      origin: 'https://example.com',
      authorization: 'Bearer initial-token',
      headers: { 'CF-Access-Client-Id': 'abc', 'X-Proxy': '1' },
      allowSelfSignedCert: false,
    });

    const proxied = buildUrl!('/api/v1/audiobooks/8/assets/a1/content');
    expect(proxied).toBe(
      `http://127.0.0.1:45678/sec/media?u=${encodeURIComponent(
        'https://example.com/bookorbit/api/v1/audiobooks/8/assets/a1/content',
      )}`,
    );
  });

  it('refreshBookOrbitMediaProxy re-authenticates, updates proxy grant, and dedupes concurrent calls', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ accessToken: 'refreshed-token' }),
    });
    mocks.getMediaProxyBase.mockResolvedValue('http://127.0.0.1:45678/sec');
    const client = makeClient();

    const [a, b] = await Promise.all([
      refreshBookOrbitMediaProxy(client),
      refreshBookOrbitMediaProxy(client),
    ]);

    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://example.com/bookorbit/api/v1/auth/login');
    expect(mocks.getMediaProxyBase).toHaveBeenCalledTimes(1);
    expect(mocks.getMediaProxyBase).toHaveBeenCalledWith({
      origin: 'https://example.com',
      authorization: 'Bearer refreshed-token',
      headers: { 'CF-Access-Client-Id': 'abc', 'X-Proxy': '1' },
      allowSelfSignedCert: false,
    });
  });

  it('refreshBookOrbitMediaProxy returns false when re-auth fails', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    const client = makeClient();

    await expect(refreshBookOrbitMediaProxy(client)).resolves.toBe(false);
    expect(mocks.getMediaProxyBase).not.toHaveBeenCalled();
  });
});

describe('createRecoveringStreamClock (#8673)', () => {
  it('refreshes auth, reloads at current position, and resumes transparently on first error', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);
    const onError = vi.fn();
    clock.addEventListener('error', onError);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 10);
    await clock.play();
    inner.currentTime = 42;

    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(1);
    expect(inner.loads.at(-1)).toEqual({ url: 'http://127.0.0.1:9/s/media?u=track1', startAt: 42 });
    expect(inner.playCalls).toBe(2);
    expect(onError).not.toHaveBeenCalled();

    // After playback advances, a later expiry recovers transparently again.
    inner.currentTime = 60;
    inner.emit('timeupdate');
    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(2);
    expect(inner.loads.at(-1)).toEqual({ url: 'http://127.0.0.1:9/s/media?u=track1', startAt: 60 });
    expect(onError).not.toHaveBeenCalled();
  });

  it('surfaces error without looping when recovery fails or a second immediate error occurs', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => false);
    const clock = createRecoveringStreamClock(inner, recover);
    const onError = vi.fn();
    clock.addEventListener('error', onError);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 0);
    await clock.play();

    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('does not ghost-play if paused while recovery is in flight', async () => {
    const inner = new FakeStreamClock();
    let finishRecover!: (ok: boolean) => void;
    const recover = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishRecover = resolve;
        }),
    );
    const clock = createRecoveringStreamClock(inner, recover);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 5);
    await clock.play();
    inner.emit('error');
    clock.pause();
    finishRecover(true);
    await flush();

    expect(inner.loads).toHaveLength(2);
    expect(inner.playCalls).toBe(1);
  });

  it('does not reload or emit error if destroyed while recovery is in flight', async () => {
    const inner = new FakeStreamClock();
    let finishRecover!: (ok: boolean) => void;
    const recover = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishRecover = resolve;
        }),
    );
    const clock = createRecoveringStreamClock(inner, recover);
    const onError = vi.fn();
    clock.addEventListener('error', onError);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 5);
    await clock.play();
    inner.emit('error');
    clock.destroy?.();
    finishRecover(true);
    await flush();

    expect(inner.loads).toHaveLength(1);
    expect(onError).not.toHaveBeenCalled();
    expect(inner.destroyed).toBe(true);
  });
});
