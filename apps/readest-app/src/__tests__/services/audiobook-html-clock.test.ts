import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HtmlAudioClock } from '@/services/audiobook/AudiobookClock';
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
