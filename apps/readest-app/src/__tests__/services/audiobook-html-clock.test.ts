import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlobAudioClock, HtmlAudioClock } from '@/services/audiobook/AudiobookClock';
import { AudiobookController } from '@/services/audiobook/AudiobookController';

// The element is private to the clock; read its CORS mode as the load starts.
let crossOrigin: string | null | undefined;

beforeEach(() => {
  crossOrigin = undefined;
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    crossOrigin = this.crossOrigin;
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const load = async (platform: string, url: string, options?: { cors: boolean }) => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', platform);
  await new HtmlAudioClock(options).load(url, 0);
  return crossOrigin;
};

describe('HtmlAudioClock', () => {
  it('fetches a stream from another origin with CORS on the web app', async () => {
    expect(await load('web', 'https://abs.example/api/items/1/file/2?token=t')).toBe('anonymous');
  });

  it('matches the scheme of a track URL case-insensitively', async () => {
    expect(await load('web', 'HTTPS://abs.example/api/items/1/file/2?token=t')).toBe('anonymous');
  });

  it('leaves same-origin and blob URLs alone on the web app', async () => {
    expect(await load('web', `${location.origin}/audio/1.mp3`)).toBeNull();
    expect(await load('web', 'blob:track-1')).toBeNull();
  });

  it('leaves the request mode alone in the desktop and mobile apps', async () => {
    expect(await load('tauri', 'https://abs.example/api/items/1/file/2?token=t')).toBeNull();
  });

  it('leaves the request mode alone for a caller that turns CORS off', async () => {
    expect(await load('web', 'https://books.example/1.mp3', { cors: false })).toBeNull();
  });

  it('drops the CORS mode when the element moves on to a same-origin track', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    const clock = new HtmlAudioClock();
    await clock.load('https://abs.example/api/items/1/file/2', 0);
    await clock.load('blob:track-1', 0);
    expect(crossOrigin).toBeNull();
  });
});

// #9511: a file the element can't decode, told apart from one it can't fetch.
describe('undecodable', () => {
  let element: HTMLMediaElement;
  const fail = (code: number, message = '') => {
    Object.defineProperty(element, 'error', { configurable: true, value: { code, message } });
    element.dispatchEvent(new Event('error'));
  };

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      element = this;
      Reflect.deleteProperty(this, 'error'); // as a real one does
    });
  });

  // What Chromium 148 and WebKit 26.4 report.
  it.each([
    ['a file Chromium can’t open', 4, 'PipelineStatus::DEMUXER_ERROR_COULD_NOT_OPEN: open', true],
    ['a codec Chromium lacks', 4, 'DEMUXER_ERROR_NO_SUPPORTED_STREAMS: no streams', true],
    ['one it has no decoder for', 4, 'DECODER_ERROR_NOT_SUPPORTED: audio decoder', true],
    ['damage Chromium stops at', 3, 'PipelineStatus::PIPELINE_ERROR_DECODE: Failed', true],
    ['a 404 or a refused connection in Chromium', 4, 'MEDIA_ELEMENT_ERROR: Format error', false],
    ['a connection Chromium lost', 2, 'PipelineStatus::PIPELINE_ERROR_READ: read', false],
    ['either in WebKit, which names no cause', 4, '', false],
  ])('for a stream: %s', async (_, code, message, undecodable) => {
    const clock = new HtmlAudioClock();
    const seen: unknown[] = [];
    clock.addEventListener('error', () => seen.push(clock.undecodable));
    await clock.load('https://abs.example/api/items/1/file/2', 0);
    fail(code, message);
    expect(seen).toEqual([undecodable]);
  });

  it.each([3, 4])('is set for a file on the device, with code %i and no cause', async (code) => {
    const clock = new HtmlAudioClock();
    await clock.load('asset://localhost/book/1.m4b', 0);
    fail(code);
    expect(clock.undecodable).toBe(true);
  });

  it('is over with the next track, also one that can’t be fetched', async () => {
    URL.createObjectURL ??= () => '';
    URL.revokeObjectURL ??= () => {};
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:track-1');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
    const get = vi.fn(async (_: string) => new Blob());
    const clock = new BlobAudioClock(get);
    await clock.load('/1', 0);
    fail(4);
    expect(clock.undecodable).toBe(true);
    get.mockRejectedValueOnce(new Error('offline'));
    await expect(clock.load('/2', 0)).rejects.toThrow('offline');
    expect(clock.undecodable).toBe(false);
    await clock.load('/3', 0);
    expect(clock.undecodable).toBe(false);
    fail(4);
    expect(clock.undecodable).toBe(true);
  });
});

describe('play() on an element that is at its end', () => {
  const clockAt = (state: { paused: boolean; ended: boolean }) => {
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(state.paused);
    vi.spyOn(HTMLMediaElement.prototype, 'ended', 'get').mockReturnValue(state.ended);
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    return { clock: new HtmlAudioClock(), play };
  };

  // WebKit would start over from 0:00 instead of ending.
  it('leaves one that a skip took there while it plays', async () => {
    const { clock, play } = clockAt({ paused: false, ended: true });
    await clock.play();
    expect(play).not.toHaveBeenCalled();
  });

  it('starts one that has stopped there', async () => {
    const { clock, play } = clockAt({ paused: true, ended: true });
    await clock.play();
    expect(play).toHaveBeenCalledOnce();
  });
});

// #9452: WebKit fires no error for a stream that goes silent before it plays,
// and never asks for the rest.
describe('a stream that goes silent', () => {
  // What the element reports while it waits for data.
  let media: { paused: boolean; networkState: number; currentTime: number; bufferedTo: number[] };
  let onStall: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    media = {
      paused: true,
      networkState: HTMLMediaElement.NETWORK_LOADING,
      currentTime: 0,
      bufferedTo: [1.3],
    };
    const proto = HTMLMediaElement.prototype;
    vi.spyOn(proto, 'play').mockImplementation(async () => {
      media.paused = false;
    });
    vi.spyOn(proto, 'pause').mockImplementation(() => {
      media.paused = true;
    });
    vi.spyOn(proto, 'paused', 'get').mockImplementation(() => media.paused);
    vi.spyOn(proto, 'networkState', 'get').mockImplementation(() => media.networkState);
    vi.spyOn(proto, 'currentTime', 'get').mockImplementation(() => media.currentTime);
    vi.spyOn(proto, 'buffered', 'get').mockImplementation(() => ({
      length: media.bufferedTo.length,
      start: () => 0,
      end: (i: number) => media.bufferedTo[i]!,
    }));
    onStall = vi.fn<() => void>();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const play = async () => {
    const clock = new HtmlAudioClock();
    clock.onStall = onStall;
    await clock.load('http://127.0.0.1:1/secret/media', 0);
    await clock.play();
    return clock;
  };

  it('reports a stall once neither the position nor the buffer moves', async () => {
    await play();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(onStall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it('reports a stall when play() is still waiting for the first data', async () => {
    media.bufferedTo = [];
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => {
      media.paused = false;
      return new Promise(() => {});
    });
    void play();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  // WebKit holds the position for a minute or more while a slow stream buffers.
  it('leaves a slow stream alone while any of its buffer still grows', async () => {
    media.bufferedTo = [1, 500];
    await play();
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      media.bufferedTo[0]! += 1;
    }
    expect(onStall).not.toHaveBeenCalled();
  });

  it('leaves a paused clock and a fully loaded track alone', async () => {
    const clock = await play();
    clock.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    media.networkState = HTMLMediaElement.NETWORK_IDLE;
    await clock.play();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onStall).not.toHaveBeenCalled();
  });

  it('gets one automatic retry from the audiobook player, not one after another', async () => {
    const onPlay = vi.fn();
    const controller = new AudiobookController(
      {
        itemId: 'i1',
        title: 'Book',
        author: 'A',
        tracks: [
          { index: 1, startOffset: 0, duration: 100, contentUrl: '/f/1', mimeType: 'audio/mpeg' },
        ],
        chapters: [],
        resolveUrl: (path) => `http://127.0.0.1:1${path}`,
        startAt: 0,
      },
      new HtmlAudioClock(),
      { onPlay },
    );
    await controller.start();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(onPlay).toHaveBeenCalledTimes(2);
    expect(controller.state).toBe('paused');
    await controller.shutdown();
  });
});
