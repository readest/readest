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
  stopBookOrbitMediaProxyRefresh,
} from '@/services/bookorbit/mediaProxy';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class FakeStreamClock implements RecoverableStreamClock {
  loads: Array<{ url: string; startAt: number }> = [];
  seeks: number[] = [];
  playCalls = 0;
  pauseCalls = 0;
  currentTime = 0;
  playbackRate = 1;
  paused = true;
  destroyed = false;
  failNextLoad = false;
  failNextPlayWithError = false;
  failNextPlayOnly = false;
  loadGate: Promise<void> | null = null;
  playGate: Promise<void> | null = null;
  #listeners = new Map<string, Set<() => void>>();

  async load(url: string, startAt: number): Promise<void> {
    if (this.loadGate) {
      const gate = this.loadGate;
      this.loadGate = null;
      await gate;
    }
    if (this.failNextLoad) {
      this.failNextLoad = false;
      throw new Error('reload failed');
    }
    this.loads.push({ url, startAt });
    this.currentTime = startAt;
    this.paused = true;
  }
  async play(): Promise<void> {
    this.playCalls += 1;
    if (this.failNextPlayWithError) {
      this.failNextPlayWithError = false;
      this.emit('error');
      throw new Error('401 play rejected');
    }
    if (this.failNextPlayOnly) {
      this.failNextPlayOnly = false;
      throw new Error('autoplay blocked');
    }
    this.paused = false;
  }
  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }
  async seek(seconds: number): Promise<void> {
    this.seeks.push(seconds);
    this.currentTime = seconds;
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
    stopBookOrbitMediaProxyRefresh();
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

  it('preserves full subpath serverUrl, strips query/fragment, and forwards customHeaders', async () => {
    mocks.getMediaProxyBase.mockResolvedValue('http://127.0.0.1:45678/sec');
    const client = makeClient({ serverUrl: ' https://example.com/bookorbit/?foo=1#bar ' });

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

  it('refreshBookOrbitMediaProxy dedupes per origin and allows distinct origins concurrently', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ accessToken: 'refreshed-token' }),
    });
    mocks.getMediaProxyBase.mockResolvedValue('http://127.0.0.1:45678/sec');
    const clientA = makeClient({ serverUrl: 'https://a.example.com/bookorbit' });
    const clientB = makeClient({ serverUrl: 'https://b.example.com/bookorbit' });

    const [a1, a2, b1] = await Promise.all([
      refreshBookOrbitMediaProxy(clientA),
      refreshBookOrbitMediaProxy(clientA),
      refreshBookOrbitMediaProxy(clientB),
    ]);

    expect([a1, a2, b1]).toEqual([true, true, true]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.getMediaProxyBase).toHaveBeenCalledTimes(2);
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

    // Even without 'timeupdate' (e.g. NativeNarrationPlayer on iOS/Android),
    // progress past lastStartAt + 1 re-arms recovery for a later expiry.
    inner.currentTime = 60;
    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(2);
    expect(inner.loads.at(-1)).toEqual({ url: 'http://127.0.0.1:9/s/media?u=track1', startAt: 60 });
    expect(onError).not.toHaveBeenCalled();
  });

  it('surfaces error once when max retries are exhausted (immediate second error after recovery)', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);
    const onError = vi.fn();
    clock.addEventListener('error', onError);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 10);
    await clock.play();

    inner.emit('error');
    await flush();
    expect(recover).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    // Immediate second error before playback advances > 1s surfaces error without re-calling recover.
    inner.emit('error');
    await flush();
    expect(recover).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('surfaces error once when inner.load() fails during recovery', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);
    const onError = vi.fn();
    clock.addEventListener('error', onError);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 15);
    await clock.play();
    inner.failNextLoad = true;

    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('suppresses concurrent duplicate error events while recovery is in flight', async () => {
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

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 10);
    await clock.play();

    inner.emit('error');
    // Duplicate error while recover() is still pending must be suppressed.
    inner.emit('error');
    expect(onError).not.toHaveBeenCalled();
    expect(recover).toHaveBeenCalledTimes(1);

    finishRecover(true);
    await flush();
    expect(onError).not.toHaveBeenCalled();
    expect(inner.loads).toHaveLength(2);
  });

  it('falls back to lastKnownTime from timeupdate when element resets currentTime to 0 on error', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 0);
    await clock.play();
    inner.currentTime = 33;
    inner.emit('timeupdate');
    // Media element resets currentTime to 0 on error (no intervening seek).
    inner.currentTime = 0;
    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(1);
    expect(inner.loads.at(-1)).toEqual({ url: 'http://127.0.0.1:9/s/media?u=track1', startAt: 33 });
    clock.destroy?.();
  });

  it('honors in-flight seek() during recover() and during inner.load()', async () => {
    const inner = new FakeStreamClock();
    let finishRecover!: (ok: boolean) => void;
    const recover = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishRecover = resolve;
        }),
    );
    const clock = createRecoveringStreamClock(inner, recover);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 0);
    await clock.play();
    inner.currentTime = 33;
    inner.emit('timeupdate');
    inner.currentTime = 0;
    inner.emit('error');

    // User seeks while recover() is in flight -> overrides stale resumeAt (33).
    await clock.seek?.(77);

    // Hold inner.load() open during recovery so we can also test a seek while inner.load() is in flight.
    let finishLoad!: () => void;
    inner.loadGate = new Promise<void>((resolve) => {
      finishLoad = resolve;
    });
    finishRecover(true);
    await Promise.resolve();
    await Promise.resolve();

    // User seeks again while inner.load() is still in flight -> must be applied after inner.load() resolves.
    await clock.seek?.(88);
    finishLoad();
    await flush();

    expect(inner.loads.at(-1)).toEqual({ url: 'http://127.0.0.1:9/s/media?u=track1', startAt: 77 });
    expect(inner.seeks).toContain(88);
    expect(inner.currentTime).toBe(88);
    expect(inner.paused).toBe(false);
    clock.destroy?.();
  });

  it('falls back to currentTime setter position when element resets currentTime to 0 on error', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);

    await clock.load('http://127.0.0.1:9/s/media?u=track2', 20);
    clock.currentTime = 64;
    inner.currentTime = 0;
    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(1);
    expect(inner.loads.at(-1)).toEqual({ url: 'http://127.0.0.1:9/s/media?u=track2', startAt: 64 });
    clock.destroy?.();
  });

  it('does not clobber userPaused when a superseded play() rejects with AbortError after a newer load() and play()', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);

    let rejectFirstPlay!: (err: Error) => void;
    const origPlay = inner.play.bind(inner);
    let playCall = 0;
    inner.play = async () => {
      playCall += 1;
      if (playCall === 1) {
        inner.playCalls += 1;
        return new Promise<void>((_resolve, reject) => {
          rejectFirstPlay = reject;
        });
      }
      return origPlay();
    };

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 0);
    const stalePlay = clock.play();
    // Newer load() + play() takes over before stale play() rejects with AbortError.
    await clock.load('http://127.0.0.1:9/s/media?u=track2', 10);
    await clock.play();

    rejectFirstPlay(new DOMException('interrupted by new load', 'AbortError'));
    await expect(stalePlay).rejects.toThrow('interrupted by new load');

    // Triggering recovery on track2 must still resume playback because userPaused was NOT clobbered.
    inner.emit('error');
    await flush();

    expect(recover).toHaveBeenCalledTimes(1);
    expect(inner.loads.at(-1)).toEqual({ url: 'http://127.0.0.1:9/s/media?u=track2', startAt: 10 });
    expect(inner.paused).toBe(false);
    clock.destroy?.();
  });

  it('intercepts play() rejection when 401 recovery succeeds, and resets userPaused on unrecovered play() rejection', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 12);
    inner.failNextPlayWithError = true;

    // play() rejects simultaneously with 'error' -> recovery reloads & plays -> play() resolves cleanly.
    await expect(clock.play()).resolves.toBeUndefined();
    expect(recover).toHaveBeenCalledTimes(1);
    expect(inner.paused).toBe(false);

    // Unrecovered play() rejection resets userPaused so a later recovery does not ghost-play.
    const inner2 = new FakeStreamClock();
    const recover2 = vi.fn(async () => true);
    const clock2 = createRecoveringStreamClock(inner2, recover2);
    await clock2.load('http://127.0.0.1:9/s/media?u=track2', 5);
    inner2.failNextPlayOnly = true;
    await expect(clock2.play()).rejects.toThrow('autoplay blocked');

    inner2.emit('error');
    await flush();
    expect(inner2.playCalls).toBe(1);
    expect(inner2.paused).toBe(true);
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

  it('emits at most one terminal error per attempt when repeated inner errors arrive after recovery', async () => {
    const inner = new FakeStreamClock();
    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);
    const onError = vi.fn();
    clock.addEventListener('error', onError);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 5);
    await clock.play();

    // First error triggers recovery.
    inner.emit('error');
    await flush();
    expect(recover).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    // Two consecutive post-recovery errors without progress must emit only once.
    inner.emit('error');
    inner.emit('error');
    expect(onError).toHaveBeenCalledTimes(1);

    // A fresh load resets the per-attempt guard.
    await clock.load('http://127.0.0.1:9/s/media?u=track2', 0);
    recover.mockResolvedValueOnce(false);
    inner.emit('error');
    await flush();
    expect(onError).toHaveBeenCalledTimes(2);
    clock.destroy?.();
  });

  it('defers and emits a replacement-item error arriving during the post-load seek', async () => {
    const inner = new FakeStreamClock();
    let releaseLoad!: () => void;
    let releaseSeek!: () => void;
    const seekGate = new Promise<void>((resolve) => {
      releaseSeek = resolve;
    });
    const origSeek = inner.seek.bind(inner);
    inner.seek = async (seconds: number) => {
      await origSeek(seconds);
      await seekGate;
    };

    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);
    const onError = vi.fn();
    clock.addEventListener('error', onError);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 5);
    await clock.play();
    inner.loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    inner.emit('error');
    await flush();

    // Stale error from original item before load settles stays suppressed.
    inner.emit('error');
    await clock.seek!(25);
    releaseLoad();
    await flush();

    // Replacement item fails during post-load seek.
    inner.emit('error');
    expect(onError).not.toHaveBeenCalled();
    releaseSeek();
    await flush();

    expect(onError).toHaveBeenCalledTimes(1);
    // Must not call play() on the failed replacement item.
    expect(inner.playCalls).toBe(1);
    clock.destroy?.();
  });

  it('applies a newer seek received while awaiting the post-load seek during recovery', async () => {
    const inner = new FakeStreamClock();
    let releaseLoad!: () => void;
    let releaseFirstSeek!: () => void;
    const firstSeekGate = new Promise<void>((resolve) => {
      releaseFirstSeek = resolve;
    });
    const origSeek = inner.seek.bind(inner);
    let seekCount = 0;
    inner.seek = async (seconds: number) => {
      seekCount += 1;
      await origSeek(seconds);
      if (seekCount === 1) await firstSeekGate;
    };

    const recover = vi.fn(async () => true);
    const clock = createRecoveringStreamClock(inner, recover);

    await clock.load('http://127.0.0.1:9/s/media?u=track1', 5);
    await clock.play();
    inner.loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    inner.emit('error');
    await flush();

    // First seek arrives during load -> triggers post-load seek(10).
    await clock.seek!(10);
    releaseLoad();
    await flush();
    expect(inner.seeks).toEqual([10]);

    // Second seek arrives while seek(10) is awaiting -> must be applied before play().
    await clock.seek!(20);
    releaseFirstSeek();
    await flush();

    expect(inner.seeks).toEqual([10, 20]);
    expect(inner.currentTime).toBe(20);
    expect(inner.paused).toBe(false);
    clock.destroy?.();
  });
});
