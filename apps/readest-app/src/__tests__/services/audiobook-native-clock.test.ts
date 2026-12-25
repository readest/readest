// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  addPluginListener: vi.fn(),
}));

import { addPluginListener, invoke, type PluginListener } from '@tauri-apps/api/core';
import { NativeAudiobookClock } from '@/services/audiobook/NativeAudiobookClock';
import { AudiobookController } from '@/services/audiobook/AudiobookController';
import type { ABSChapter } from '@/types/audiobookshelf';

describe('NativeAudiobookClock', () => {
  let playoutEvents: ((payload: unknown) => void) | null;
  let controlCalls: Array<Record<string, unknown>>;
  let position: {
    session: number;
    index: number;
    positionMs: number;
    playing: boolean;
    endedIndex?: number;
    failedIndex?: number;
    undecodable?: boolean;
    receivedBytes?: number;
  };
  let unregister: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    playoutEvents = null;
    controlCalls = [];
    unregister = vi.fn();
    position = { session: 5, index: 0, positionMs: 0, playing: true };
    vi.mocked(addPluginListener).mockImplementation((async (
      _plugin: string,
      event: string,
      cb: (payload: unknown) => void,
    ) => {
      if (event === 'playout_events') playoutEvents = cb;
      return { unregister } as unknown as PluginListener;
    }) as unknown as typeof addPluginListener);
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      const payload = (args as { payload?: Record<string, unknown> })?.payload ?? {};
      if (cmd === 'plugin:native-tts|playout_control') {
        controlCalls.push(payload);
        if (payload['action'] === 'start-session') return { session: 5 } as unknown;
        return { session: null } as unknown;
      }
      if (cmd === 'plugin:native-tts|playout_position') {
        return position as unknown;
      }
      return undefined as unknown;
    });
  });

  test('load() passes the remote URL straight through as the path, no staging', async () => {
    const clock = new NativeAudiobookClock();
    await clock.load('https://abs.example/api/items/1/file/1?token=t', 12.5);

    expect(controlCalls.some((c) => c['action'] === 'start-session')).toBe(true);
    const load = controlCalls.find((c) => c['action'] === 'load');
    expect(load?.['path']).toBe('https://abs.example/api/items/1/file/1?token=t');
    expect(load?.['positionMs']).toBe(12500);
    expect(clock.currentTime).toBe(12.5);
  });

  // The Linux player can't stream, so a catalog's track is downloaded first
  // (#9474), which can take minutes.
  describe('with a file to fetch first', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const fetching = () => {
      const files: Record<string, (path: string) => void> = {};
      const getFile = (url: string) => new Promise<string>((done) => (files[url] = done));
      const land = async (n: number) => {
        await vi.waitFor(() => expect(files[`http://x/${n}.m4b`]).toBeDefined());
        files[`http://x/${n}.m4b`]!(`/cache/${n}.m4b`);
      };
      return { land, clock: new NativeAudiobookClock({ getFile }) };
    };
    const loaded = () => controlCalls.filter((c) => c['action'] === 'load').map((c) => c['path']);

    test('loads the file, and reads the start position until then', async () => {
      const { land, clock } = fetching();
      const loading = clock.load('http://x/1.m4b', 90);
      expect(clock.currentTime).toBe(90);
      // A pause meanwhile saves this position.
      clock.pause();
      expect(clock.currentTime).toBe(90);
      expect(loaded()).toEqual([]);

      await land(1);
      await loading;
      expect(loaded()).toEqual(['/cache/1.m4b']);
      expect(clock.currentTime).toBe(90);
    });

    test('does not end the last track again while the next one is fetched', async () => {
      vi.useFakeTimers();
      const { land, clock } = fetching();
      const ended = vi.fn();
      clock.addEventListener('ended', ended);
      const first = clock.load('http://x/1.m4b', 0);
      await land(1);
      await first;
      await clock.play();
      position = { session: 5, index: -1, positionMs: 60_000, playing: false, endedIndex: 0 };
      await vi.advanceTimersByTimeAsync(300);
      expect(ended).toHaveBeenCalledTimes(1);

      const next = clock.load('http://x/2.m4b', 0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(ended).toHaveBeenCalledTimes(1);
      expect(clock.currentTime).toBe(0);
      await land(2);
      await next;
      clock.destroy();
    });

    // #9484
    test.each(['a newer load', 'destroy()'])('cancels the download on %s', async (by) => {
      const signals: AbortSignal[] = [];
      const getFile = (_: string, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<string>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      };
      const clock = new NativeAudiobookClock({ getFile });
      const first = clock.load('http://x/1.m4b', 0);
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      if (by === 'destroy()') clock.destroy();
      else void clock.load('http://x/2.m4b', 0);

      // Not a failure: the listener went elsewhere.
      await expect(first).resolves.toBeUndefined();
      expect(signals[0]!.aborted).toBe(true);
      expect(loaded()).toEqual([]);
      clock.destroy();
    });

    // Between the file and the load another book may take the player.
    test('leaves nothing to set up between the file and the load', async () => {
      const { land, clock } = fetching();
      const actions = () => controlCalls.map((c) => c['action']);
      const loading = clock.load('http://x/1.m4b', 0);
      await vi.waitFor(() => expect(actions()).toEqual(['start-session', 'abort']));
      await land(1);
      await loading;
      expect(actions()).toEqual(['start-session', 'abort', 'load', 'set-rate']);
    });

    test('plays nothing when it was destroyed meanwhile', async () => {
      const { land, clock } = fetching();
      const loading = clock.load('http://x/1.m4b', 0);
      const landing = land(1); // once it is asked for
      await new Promise((resolve) => setTimeout(resolve));
      clock.destroy();
      await landing;
      await loading;
      expect(loaded()).toEqual([]);
    });
  });

  // A skip while the clock still registers its listener.
  test.each([
    'streams',
    'fetches files',
  ])('a load overtaken early sends the player nothing: %s', async (how) => {
    let registered = () => {};
    vi.mocked(addPluginListener).mockImplementationOnce(
      () => new Promise((done) => (registered = () => done({ unregister } as never))),
    );
    const getFile = how === 'streams' ? undefined : async (url: string) => url;
    const clock = new NativeAudiobookClock({ getFile });
    const first = clock.load('http://x/1.m4b', 0);
    await clock.load('http://x/2.m4b', 0);
    const sent = controlCalls.length;

    registered();
    await first;
    expect(controlCalls.slice(sent)).toEqual([]);
  });

  test('load() resolves once the plugin accepts it, not once it starts buffering', async () => {
    const clock = new NativeAudiobookClock();
    // The mocked invoke resolves synchronously (no separate "ready" event is
    // awaited), which is exactly the "seekable on load-resolve" contract
    // AudiobookController relies on.
    await expect(clock.load('https://abs.example/f/1', 0)).resolves.toBeUndefined();
  });

  test('play/pause/seek/setRate issue the matching playout_control actions', async () => {
    const clock = new NativeAudiobookClock();
    await clock.load('https://abs.example/f/1', 0);

    await clock.play();
    expect(controlCalls.some((c) => c['action'] === 'resume')).toBe(true);
    expect(clock.paused).toBe(false);

    // Extrapolated against wall-clock while playing (mirrors
    // NativeNarrationPlayer): frozen here, since a busy CI runner let 6 ms
    // pass between the seek and the read.
    const now = vi.spyOn(performance, 'now').mockReturnValue(performance.now());
    await clock.seek(30);
    expect(controlCalls.some((c) => c['action'] === 'seek' && c['positionMs'] === 30000)).toBe(
      true,
    );
    expect(clock.currentTime).toBe(30);
    now.mockRestore();

    clock.playbackRate = 1.5;
    await vi.waitFor(() =>
      expect(controlCalls.some((c) => c['action'] === 'set-rate' && c['rate'] === 1.5)).toBe(true),
    );

    clock.pause();
    expect(controlCalls.some((c) => c['action'] === 'pause')).toBe(true);
    expect(clock.paused).toBe(true);
  });

  // Regression: page.tsx's handleSelectEpisode carries a previous episode's
  // rate onto a freshly claimed, not-yet-started controller via
  // controller.setRate() - before AudiobookController#start() ever calls
  // load(). At that point #nativeSession is still null, so setRate() could
  // only update the local #rate mirror and skipped the native invoke
  // entirely (its early return), silently leaving the AVPlayer at 1x while
  // #rate and the UI both reported the carried rate.
  test('setRate before load() replays the rate once the native session is established', async () => {
    const clock = new NativeAudiobookClock();

    await clock.setRate(1.5);
    expect(controlCalls.some((c) => c['action'] === 'set-rate')).toBe(false);

    await clock.load('https://abs.example/f/1', 0);

    expect(
      controlCalls.filter((c) => c['action'] === 'set-rate' && c['rate'] === 1.5),
    ).toHaveLength(1);
  });

  // The native player keeps its rate across sessions (Edge TTS relies on it),
  // so a clock at 1x must say so: after Read Aloud at 1.2x, a BookOrbit
  // audiobook opened at 1x played at 1.2x while the player showed 1x.
  test("load() sets 1x too, so an earlier session's rate does not carry over", async () => {
    const clock = new NativeAudiobookClock();

    await clock.load('https://abs.example/f/1', 0);

    const afterLoad = controlCalls.slice(controlCalls.findIndex((c) => c['action'] === 'load'));
    expect(afterLoad).toContainEqual({ action: 'set-rate', rate: 1 });
  });

  test('currentTime setter issues a native seek', async () => {
    const clock = new NativeAudiobookClock();
    await clock.load('https://abs.example/f/1', 0);

    clock.currentTime = 45;
    await vi.waitFor(() =>
      expect(controlCalls.some((c) => c['action'] === 'seek' && c['positionMs'] === 45000)).toBe(
        true,
      ),
    );
  });

  // #8958: the controller reads the position back right after setting it. A
  // paused clock has no poll to catch up later, so the chapter line kept the
  // old chapter and the old position was saved and synced.
  test('a seek while paused moves the chapter and the saved position', async () => {
    const onSeek = vi.fn();
    const controller = new AudiobookController(
      {
        itemId: 'i1',
        title: 'Book',
        author: 'A',
        tracks: [
          { index: 1, startOffset: 0, duration: 3000, contentUrl: '/f/1', mimeType: 'audio/mp4' },
        ],
        chapters: [
          { id: 0, start: 0, end: 1000, title: 'Two' },
          { id: 1, start: 2000, end: 3000, title: 'Five' },
        ] as ABSChapter[],
        resolveUrl: (p: string) => `https://abs.example${p}`,
        startAt: 600,
      },
      new NativeAudiobookClock(),
      { onSeek },
    );
    await controller.start();
    await controller.pause();
    const marks: string[] = [];
    controller.addEventListener('tts-speak-mark', ((e: CustomEvent<{ text: string }>) =>
      marks.push(e.detail.text)) as unknown as EventListener);

    await controller.seekToChapter(1);

    expect(marks).toEqual(['Five']);
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(2000);
    expect(controlCalls).toContainEqual({ action: 'seek', positionMs: 2000000 });
  });

  test('ended and error native events surface to the matching listeners', async () => {
    const clock = new NativeAudiobookClock();
    await clock.load('https://abs.example/f/1', 0);

    const ended = vi.fn();
    const error = vi.fn();
    clock.addEventListener('ended', ended);
    clock.addEventListener('error', error);

    // Confirmed by a position read: the event may be a late one.
    position = { session: 5, index: -1, positionMs: 100_000, playing: false, endedIndex: 0 };
    playoutEvents!({ type: 'ended', session: 5, index: 0 });
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    expect(error).not.toHaveBeenCalled();

    playoutEvents!({ type: 'error', session: 5, index: 0 });
    expect(error).toHaveBeenCalledOnce();
  });

  // #9511: the players that can tell say when the file itself is at fault.
  describe('undecodable', () => {
    test.each([
      ['Undecodable audio: ERROR_CODE_DECODING_FAILED', true],
      ['ERROR_CODE_IO_FILE_NOT_FOUND', false],
      // Linux, headphones unplugged
      ['The requested device is no longer available', false],
      [undefined, false],
    ])('goes by the message of an error event: %s', async (message, undecodable) => {
      const clock = new NativeAudiobookClock();
      const seen: unknown[] = [];
      clock.addEventListener('error', () => seen.push(clock.undecodable));
      await clock.load('/books/1.m4b', 0);
      playoutEvents!({ type: 'error', session: 5, index: 0, message });
      expect(seen).toEqual([undecodable]);
    });

    test.each([
      ['Native tts error: Undecodable audio: no supported audio track', true],
      ['Native tts error: No audio output device', false],
    ])('goes by the reason a load is refused for: %s', async (reason, undecodable) => {
      const clock = new NativeAudiobookClock();
      await clock.load('/books/1.m4b', 0);
      const play = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        const { payload } = (args ?? {}) as { payload?: { action?: string } };
        if (payload?.action === 'load') throw reason;
        return play(cmd, args);
      });
      await expect(clock.load('/books/2.opus', 0)).rejects.toBe(reason);
      expect(clock.undecodable).toBe(undecodable);
      vi.mocked(invoke).mockImplementation(play);
      await clock.load('/books/1.m4b', 0);
      expect(clock.undecodable).toBe(false);
    });

    test.each([true, undefined])('goes by the position read on iOS: %s', async (undecodable) => {
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const seen: unknown[] = [];
      clock.addEventListener('error', () => seen.push(clock.undecodable));
      await clock.load('https://abs.example/f/1', 0);
      position = { session: 5, index: -1, positionMs: 0, playing: false, failedIndex: 0 };
      position.undecodable = undecodable;
      playoutEvents!({ type: 'error', session: 5, index: 0 });
      await vi.waitFor(() => expect(seen).toEqual([undecodable === true]));
    });
  });

  test('stays where it was when paused while play() is on its way', async () => {
    vi.useFakeTimers();
    try {
      const clock = new NativeAudiobookClock();
      await clock.load('/books/1.m4b', 30);
      const playing = clock.play();
      clock.pause();
      await playing;
      await vi.advanceTimersByTimeAsync(5000);
      expect(clock.currentTime).toBe(30);
    } finally {
      vi.useRealTimers();
    }
  });

  test('does not resume the player when paused before its session is ready', async () => {
    const clock = new NativeAudiobookClock();
    const playing = clock.play();
    clock.pause();
    await playing;
    const sent = controlCalls.map((c) => c['action']);
    expect(sent.filter((action) => action === 'pause' || action === 'resume')).toEqual(['pause']);
  });

  // Single error signaling: a load() that the plugin itself rejects must only
  // reject the load() promise. It must never also drive the 'error'
  // listeners for the same failure - AudiobookController has no
  // re-entrancy guard and would otherwise both #finish (from the rejection)
  // and toast+retry (from the event) for one underlying failure.
  test('a rejected load() never also fires the error listeners', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      const payload = (args as { payload?: Record<string, unknown> })?.payload ?? {};
      if (cmd === 'plugin:native-tts|playout_control') {
        if (payload['action'] === 'start-session') return { session: 5 } as unknown;
        if (payload['action'] === 'load') throw new Error('invalid URL');
        return { session: null } as unknown;
      }
      return undefined as unknown;
    });

    const clock = new NativeAudiobookClock();
    const error = vi.fn();
    clock.addEventListener('error', error);

    await expect(clock.load('not a url', 0)).rejects.toThrow('invalid URL');
    expect(error).not.toHaveBeenCalled();
  });

  test('removeEventListener stops further delivery', async () => {
    const clock = new NativeAudiobookClock();
    await clock.load('https://abs.example/f/1', 0);

    const ended = vi.fn();
    clock.addEventListener('ended', ended);
    clock.removeEventListener('ended', ended);

    position = { session: 5, index: -1, positionMs: 100_000, playing: false, endedIndex: 0 };
    playoutEvents!({ type: 'ended', session: 5, index: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ended).not.toHaveBeenCalled();
  });

  test('extrapolates currentTime between polls using playbackRate', async () => {
    vi.useFakeTimers();
    try {
      const clock = new NativeAudiobookClock();
      await clock.load('https://abs.example/f/1', 0);
      clock.playbackRate = 2;
      await clock.play();

      position = { session: 5, index: 0, positionMs: 10_000, playing: true };
      await vi.advanceTimersByTimeAsync(250); // first poll lands: mediaSec = 10

      vi.advanceTimersByTime(500); // half a second of wall-clock elapses, no new poll
      // 10s base + 0.5s wall-clock * 2x rate = 11s
      expect(clock.currentTime).toBeCloseTo(11, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  test('polls the native clock only while playback is active', async () => {
    vi.useFakeTimers();
    try {
      const clock = new NativeAudiobookClock();
      await clock.load('https://abs.example/f/1', 0);

      await vi.advanceTimersByTimeAsync(1_000);
      const positionCalls = () =>
        vi
          .mocked(invoke)
          .mock.calls.filter(([command]) => command === 'plugin:native-tts|playout_position')
          .length;
      expect(positionCalls()).toBe(0);

      await clock.play();
      await vi.advanceTimersByTimeAsync(250);
      expect(positionCalls()).toBe(1);

      clock.pause();
      const pausedCalls = positionCalls();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(positionCalls()).toBe(pausedCalls);
    } finally {
      vi.useRealTimers();
    }
  });

  test('destroy() clears the poll interval and unregisters the native listener', async () => {
    vi.useFakeTimers();
    try {
      const clock = new NativeAudiobookClock();
      await clock.load('https://abs.example/f/1', 0);
      await clock.play();
      await vi.advanceTimersByTimeAsync(250);
      const callsBeforeDestroy = vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === 'plugin:native-tts|playout_position').length;
      expect(callsBeforeDestroy).toBeGreaterThan(0);

      clock.destroy();
      expect(controlCalls.some((c) => c['action'] === 'abort')).toBe(true);
      await vi.waitFor(() => expect(unregister).toHaveBeenCalledOnce());

      await vi.advanceTimersByTimeAsync(2_000);
      const callsAfterDestroy = vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === 'plugin:native-tts|playout_position').length;
      expect(callsAfterDestroy).toBe(callsBeforeDestroy);
    } finally {
      vi.useRealTimers();
    }
  });

  // Android's media service pauses the player itself while the WebView is
  // frozen (#8141). The page wakes with that event queued ahead of the Pause,
  // whose position is synced to the server: it must be where the audio
  // stopped, not the last poll plus the frozen time.
  test('stops the clock where a native pause stopped the audio', async () => {
    vi.useFakeTimers();
    try {
      const clock = new NativeAudiobookClock();
      await clock.load('https://abs.example/f/1', 0);
      await clock.play();
      position = { session: 5, index: 0, positionMs: 10_000, playing: true };
      await vi.advanceTimersByTimeAsync(250);

      const answer = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation((cmd, args) =>
        cmd === 'plugin:native-tts|playout_position' ? new Promise(() => {}) : answer(cmd, args),
      );
      vi.advanceTimersByTime(60_000);
      playoutEvents!({ type: 'paused', session: 5, index: 0, positionMs: 12_000 });
      clock.pause();

      expect(clock.currentTime).toBe(12);
    } finally {
      vi.useRealTimers();
    }
  });

  // And for a native resume: the page wakes with it queued ahead of the Play,
  // and the audio has played on meanwhile.
  test('reads where the audio got to after a native resume', async () => {
    const clock = new NativeAudiobookClock();
    await clock.load('https://abs.example/f/1', 12);
    position = { session: 5, index: 0, positionMs: 72_000, playing: true };
    playoutEvents!({ type: 'resumed', session: 5, index: 0 });
    await clock.play();

    expect(clock.currentTime).toBeCloseTo(72, 1);
  });

  test('freezes the clock when the native player reports no current item', async () => {
    const clock = new NativeAudiobookClock();
    await clock.load('https://abs.example/f/1', 0);
    await clock.play();
    expect(clock.paused).toBe(false);

    position = { session: 5, index: -1, positionMs: 0, playing: false };
    await vi.waitFor(() => expect(clock.paused).toBe(true));
  });

  // #9437: AVPlayer reports no error for a dropped connection. It waits for
  // data that never comes, also once the server is back.
  describe('a stream that goes silent (iOS)', () => {
    const URL_1 = 'https://bo.example/f/1';

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const playing = async () => {
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const stall = vi.fn();
      clock.onStall = stall;
      await clock.load(URL_1, 0);
      await clock.play();
      return { clock, stall };
    };

    test('reports a stall once no more data comes in', async () => {
      const { stall } = await playing();
      position = {
        session: 5,
        index: 0,
        positionMs: 42_000,
        playing: false,
        receivedBytes: 680_000,
      };

      await vi.advanceTimersByTimeAsync(19_000);
      expect(stall).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(stall).toHaveBeenCalledTimes(1);
    });

    test('leaves a slow stream alone while data comes in', async () => {
      const { stall } = await playing();
      for (let sec = 0; sec < 60; sec += 10) {
        position = {
          session: 5,
          index: 0,
          positionMs: 42_000,
          playing: false,
          receivedBytes: 680_000 + sec,
        };
        await vi.advanceTimersByTimeAsync(10_000);
      }
      expect(stall).not.toHaveBeenCalled();
    });

    test('leaves a player alone that is not waiting for data', async () => {
      const { stall } = await playing();
      position = { session: 5, index: 0, positionMs: 42_000, playing: false };
      await vi.advanceTimersByTimeAsync(60_000);
      expect(stall).not.toHaveBeenCalled();
    });

    test('does not count the time spent paused', async () => {
      const { clock, stall } = await playing();
      position = {
        session: 5,
        index: 0,
        positionMs: 42_000,
        playing: false,
        receivedBytes: 680_000,
      };
      await vi.advanceTimersByTimeAsync(15_000);
      clock.pause();
      await vi.advanceTimersByTimeAsync(60_000);
      await clock.play();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(stall).not.toHaveBeenCalled();
    });

    // A poll sent before the seek still reads the old position.
    test('starts counting again after a seek', async () => {
      const { clock, stall } = await playing();
      position = {
        session: 5,
        index: 0,
        positionMs: 42_000,
        playing: false,
        receivedBytes: 680_000,
      };
      await vi.advanceTimersByTimeAsync(19_000);
      await clock.seek(100);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(stall).not.toHaveBeenCalled();
    });

    // The player seeks in place when told to load the file it holds, and goes on
    // waiting on a connection that hangs.
    test('loads the same track into a new session after a stall', async () => {
      const { clock } = await playing();
      position = {
        session: 5,
        index: 0,
        positionMs: 42_000,
        playing: false,
        receivedBytes: 680_000,
      };
      await vi.advanceTimersByTimeAsync(21_000);

      const answer = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        const res = await answer(cmd, args);
        const action = (args as { payload?: Record<string, unknown> })?.payload?.['action'];
        return action === 'start-session' ? { session: 6 } : res;
      });
      controlCalls = [];
      await clock.load(URL_1, 42);
      expect(controlCalls.map((call) => call['action'])).toEqual([
        'start-session',
        'load',
        'set-rate',
      ]);

      controlCalls = [];
      await clock.load(URL_1, 50);
      expect(controlCalls.map((call) => call['action'])).toEqual(['load', 'set-rate']);

      // The dead stream's position no longer counts, the new one's does.
      await clock.play();
      position = { session: 5, index: 0, positionMs: 7_000, playing: false };
      await vi.advanceTimersByTimeAsync(250);
      expect(clock.currentTime).toBeGreaterThanOrEqual(50);
      position = { session: 6, index: 0, positionMs: 60_000, playing: false };
      await vi.advanceTimersByTimeAsync(250);
      expect(clock.currentTime).toBe(60);
    });

    // The page sleeps under the screen lock while the player plays on.
    test('reads where the audio got to when the track fails', async () => {
      const { clock } = await playing();
      const error = vi.fn(() => clock.currentTime);
      clock.addEventListener('error', error);
      position = { session: 5, index: 0, positionMs: 10_000, playing: true };
      await vi.advanceTimersByTimeAsync(250);
      position = { session: 5, index: -1, positionMs: 900_000, playing: false, failedIndex: 0 };
      await vi.advanceTimersByTimeAsync(250);

      expect(error).toHaveReturnedWith(900);
    });

    test('plays on from the same spot through the controller', async () => {
      const controller = new AudiobookController(
        {
          itemId: 'b1',
          title: 'Book',
          author: 'Author',
          tracks: [{ index: 1, startOffset: 0, duration: 600, contentUrl: '/f/1' }],
          chapters: [],
          resolveUrl: () => URL_1,
          startAt: 0,
        } as unknown as ConstructorParameters<typeof AudiobookController>[0],
        new NativeAudiobookClock({ queuesNext: true }),
      );
      await controller.start();
      position = {
        session: 5,
        index: 0,
        positionMs: 42_000,
        playing: false,
        receivedBytes: 680_000,
      };
      await vi.advanceTimersByTimeAsync(21_000);
      expect(controller.state).toBe('paused');

      controlCalls = [];
      await vi.advanceTimersByTimeAsync(3_000);
      expect(controller.state).toBe('playing');
      expect(controlCalls).toContainEqual({ action: 'load', path: URL_1, positionMs: 42_000 });
      await controller.shutdown();
    });
  });

  // #8686: the WebView sleeps under the iOS screen lock while the native
  // player plays, so it must hold the tracks that follow and play on itself.
  describe('tracks played on natively (iOS)', () => {
    const armNext = () => {
      const answer = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        const payload = (args as { payload?: Record<string, unknown> })?.payload ?? {};
        if (cmd === 'plugin:native-tts|playout_control' && payload['action'] === 'set-next') {
          controlCalls.push(payload);
          return { session: null, armed: true } as unknown;
        }
        return answer(cmd, args);
      });
    };

    test('hands the native player the tracks after the loaded one', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2', 'https://abs.example/f/3']);

      expect(controlCalls).toContainEqual({
        action: 'set-next',
        path: 'https://abs.example/f/1',
        paths: ['https://abs.example/f/2', 'https://abs.example/f/3'],
      });
    });

    test('sends nothing when the tracks it holds are unchanged', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2']);
      await clock.setNext(['https://abs.example/f/2']);
      await clock.setNext(['https://abs.example/f/2?token=new']);

      expect(controlCalls.filter((c) => c['action'] === 'set-next')).toHaveLength(2);
    });

    test('Android keeps advancing from JS: no tracks are handed over', async () => {
      const clock = new NativeAudiobookClock();
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2']);

      expect(controlCalls.some((c) => c['action'] === 'set-next')).toBe(false);
    });

    test('follows the player into the next track, never reloading it', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const advance = vi.fn();
      const ended = vi.fn();
      clock.addEventListener('advance', advance);
      clock.addEventListener('ended', ended);
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2', 'https://abs.example/f/3']);
      await clock.play();

      position = { session: 5, index: 1, positionMs: 5_000, playing: true };
      playoutEvents!({ type: 'item-ended', session: 5, index: 0 });
      await vi.waitFor(() => expect(advance).toHaveBeenCalledOnce());
      expect(clock.currentTime).toBeCloseTo(5, 0);
      expect(ended).not.toHaveBeenCalled();
      expect(controlCalls.filter((c) => c['action'] === 'load')).toHaveLength(1);

      // What follows is now set after the track it rolled into.
      await clock.setNext(['https://abs.example/f/3?token=new']);
      expect(controlCalls.at(-1)).toEqual({
        action: 'set-next',
        path: 'https://abs.example/f/2',
        paths: ['https://abs.example/f/3?token=new'],
      });
      clock.destroy();
    });

    // Woken after the lock screen: no events arrived, only what a position
    // read shows. Both tracks played and the playlist ended on the last one.
    test('catches up on every track and the end it slept through', async () => {
      vi.useFakeTimers();
      try {
        armNext();
        const clock = new NativeAudiobookClock({ queuesNext: true });
        const advance = vi.fn();
        const ended = vi.fn();
        clock.addEventListener('advance', advance);
        clock.addEventListener('ended', ended);
        await clock.load('https://abs.example/f/1', 0);
        await clock.setNext(['https://abs.example/f/2', 'https://abs.example/f/3']);
        await clock.play();

        position = { session: 5, index: -1, positionMs: 75_000, playing: false, endedIndex: 2 };
        await vi.advanceTimersByTimeAsync(1_000);

        expect(advance).toHaveBeenCalledTimes(2);
        expect(ended).toHaveBeenCalledOnce();
        expect(clock.currentTime).toBe(75);
        clock.destroy();
      } finally {
        vi.useRealTimers();
      }
    });

    // Headphones unplugged behind the lock screen, one track further than JS
    // knew: the Pause that follows saves the position (#9367).
    test('saves a native pause in the track it happened in', async () => {
      armNext();
      const onPause = vi.fn();
      const controller = new AudiobookController(
        {
          itemId: 'i1',
          title: 'Book',
          author: 'A',
          tracks: [
            { index: 1, startOffset: 0, duration: 100, contentUrl: '/f/1', mimeType: 'audio/mp4' },
            {
              index: 2,
              startOffset: 100,
              duration: 100,
              contentUrl: '/f/2',
              mimeType: 'audio/mp4',
            },
          ],
          chapters: [] as ABSChapter[],
          resolveUrl: (p: string) => `https://abs.example${p}`,
          startAt: 90,
        },
        new NativeAudiobookClock({ queuesNext: true }),
        { onPause },
      );
      await controller.start();
      await vi.waitFor(() =>
        expect(controlCalls.some((c) => c['action'] === 'set-next')).toBe(true),
      );

      position = { session: 5, index: 1, positionMs: 20_000, playing: false };
      playoutEvents!({ type: 'item-ended', session: 5, index: 0 });
      playoutEvents!({ type: 'paused', session: 5, index: 1, positionMs: 20_000 });
      await controller.pause();

      expect(onPause).toHaveBeenCalledExactlyOnceWith(120);
      controller.shutdown();
    });

    // A track it played on into failed, e.g. its token expired: the retry
    // must start there, not back on the track JS last knew of.
    test('goes to the track that failed before reporting the error', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const advance = vi.fn();
      let seen: { advances: number; time: number } | null = null;
      clock.addEventListener('advance', advance);
      clock.addEventListener('error', () => {
        seen = { advances: advance.mock.calls.length, time: clock.currentTime };
      });
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2', 'https://abs.example/f/3']);

      position = { session: 5, index: -1, positionMs: 4_000, playing: false, failedIndex: 2 };
      playoutEvents!({ type: 'error', session: 5, index: 0 });
      await vi.waitFor(() => expect(seen).toEqual({ advances: 2, time: 4 }));
    });

    // The error event can be lost while the WebView is suspended, as 'ended'
    // can: the poll must report the failure, once.
    test('reports a failure it slept through from a position read', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const advance = vi.fn();
      const error = vi.fn();
      clock.addEventListener('advance', advance);
      clock.addEventListener('error', error);
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2']);
      await clock.play();

      position = { session: 5, index: -1, positionMs: 2_000, playing: false, failedIndex: 1 };
      await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
      expect(advance).toHaveBeenCalledOnce();
      playoutEvents!({ type: 'error', session: 5, index: 0 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(error).toHaveBeenCalledOnce();
      clock.destroy();
    });

    // Reporting it without knowing where the player is would put the retry
    // back on the track JS last knew of.
    test('leaves the error to the next read when a position read fails', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const advance = vi.fn();
      let seen: { advances: number; time: number } | null = null;
      clock.addEventListener('advance', advance);
      clock.addEventListener('error', () => {
        seen = { advances: advance.mock.calls.length, time: clock.currentTime };
      });
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2']);
      await clock.play();

      position = { session: 5, index: -1, positionMs: 4_000, playing: false, failedIndex: 1 };
      vi.mocked(invoke).mockRejectedValueOnce(new Error('bridge busy'));
      playoutEvents!({ type: 'error', session: 5, index: 0 });
      await vi.waitFor(() => expect(seen).toEqual({ advances: 1, time: 4 }));
      clock.destroy();
    });

    test('drops the error once a load replaced the track while it read the position', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const error = vi.fn();
      clock.addEventListener('error', error);
      await clock.load('https://abs.example/f/1', 0);

      const answer = vi.mocked(invoke).getMockImplementation()!;
      let reply: (value: unknown) => void = () => {};
      vi.mocked(invoke).mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
      playoutEvents!({ type: 'error', session: 5, index: 0 });
      vi.mocked(invoke).mockImplementation(answer);
      await clock.load('https://abs.example/f/3', 0);
      reply({ session: 5, index: -1, positionMs: 0, playing: false, failedIndex: 0 });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(error).not.toHaveBeenCalled();
    });

    // The track being loaded can fail before load() resolves: that error is
    // the new track's, and must still be reported. The read it started goes
    // with the load it overlapped, so the next poll reports it.
    test('reports an error that arrives while a load is on its way', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const error = vi.fn();
      clock.addEventListener('error', error);
      await clock.load('https://abs.example/f/1', 0);

      const answer = vi.mocked(invoke).getMockImplementation()!;
      let finishLoad = () => {};
      let replyPosition: (value: unknown) => void = () => {};
      let reads = 0;
      const failed = { session: 5, index: -1, positionMs: 0, playing: false, failedIndex: 0 };
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        const payload = (args as { payload?: Record<string, unknown> })?.payload ?? {};
        if (cmd === 'plugin:native-tts|playout_control' && payload['action'] === 'load') {
          controlCalls.push(payload);
          await new Promise<void>((resolve) => (finishLoad = resolve));
          return { session: null } as unknown;
        }
        if (cmd === 'plugin:native-tts|playout_position') {
          if (reads++ > 0) return failed as unknown;
          return new Promise((resolve) => (replyPosition = resolve));
        }
        return answer(cmd, args);
      });
      const loading = clock.load('https://abs.example/f/2', 0);
      await vi.waitFor(() =>
        expect(controlCalls.filter((c) => c['action'] === 'load')).toHaveLength(2),
      );
      playoutEvents!({ type: 'error', session: 5, index: 0 });
      finishLoad();
      await loading;
      replyPosition(failed);
      await clock.play();

      await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
      clock.destroy();
    });

    test('a failure on the track it knows of keeps the clock where it was', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      const error = vi.fn();
      clock.addEventListener('error', error);
      await clock.load('https://abs.example/f/1', 1_800);

      position = { session: 5, index: -1, positionMs: 0, playing: false, failedIndex: 0 };
      playoutEvents!({ type: 'error', session: 5, index: 0 });
      await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
      expect(clock.currentTime).toBe(1_800);
    });

    // The player moved into the next track while a set-next was on its way:
    // it now plays the refreshed URL, which later set-nexts must name.
    test('keeps the tracks it set when the player moves into one meanwhile', async () => {
      armNext();
      const clock = new NativeAudiobookClock({ queuesNext: true });
      await clock.load('https://abs.example/f/1', 0);
      await clock.setNext(['https://abs.example/f/2', 'https://abs.example/f/3']);
      await clock.play();

      const answer = vi.mocked(invoke).getMockImplementation()!;
      let reply: (value: unknown) => void = () => {};
      vi.mocked(invoke).mockImplementationOnce(
        (_cmd, args) =>
          new Promise((resolve) => {
            controlCalls.push((args as { payload: Record<string, unknown> }).payload);
            reply = resolve;
          }),
      );
      const refreshed = clock.setNext([
        'https://abs.example/f/2?token=new',
        'https://abs.example/f/3?token=new',
      ]);
      vi.mocked(invoke).mockImplementation(answer);
      position = { session: 5, index: 1, positionMs: 1_000, playing: true };
      playoutEvents!({ type: 'item-ended', session: 5, index: 0 });
      await new Promise((resolve) => setTimeout(resolve, 0));
      reply({ session: null, armed: true });
      await refreshed;

      await clock.setNext(['https://abs.example/f/3?token=newer']);
      expect(controlCalls.at(-1)).toEqual({
        action: 'set-next',
        path: 'https://abs.example/f/2?token=new',
        paths: ['https://abs.example/f/3?token=newer'],
      });
      clock.destroy();
    });
  });

  // On Android the ended listener loads the next track: a time update after it
  // would put the old track's end time on the new one.
  test('sends no time update once an ended listener loaded the next track', async () => {
    const clock = new NativeAudiobookClock();
    const timeupdate = vi.fn();
    clock.addEventListener('timeupdate', timeupdate);
    clock.addEventListener('ended', () => void clock.load('https://abs.example/f/2', 0));
    await clock.load('https://abs.example/f/1', 0);

    position = { session: 5, index: -1, positionMs: 100_000, playing: false, endedIndex: 0 };
    playoutEvents!({ type: 'ended', session: 5, index: 0 });
    await vi.waitFor(() =>
      expect(controlCalls.filter((c) => c['action'] === 'load')).toHaveLength(2),
    );
    expect(timeupdate).not.toHaveBeenCalled();
  });

  // The `ended` event can be lost while the WebView is suspended; the poll
  // must not leave the clock frozen at the end of the track for good.
  test('ends the track when a position read shows it ended without the event', async () => {
    const clock = new NativeAudiobookClock();
    const ended = vi.fn();
    clock.addEventListener('ended', ended);
    await clock.load('https://abs.example/f/1', 0);
    await clock.play();

    position = { session: 5, index: -1, positionMs: 100_000, playing: false, endedIndex: 0 };
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    playoutEvents!({ type: 'ended', session: 5, index: 0 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ended).toHaveBeenCalledOnce();
    clock.destroy();
  });

  // An `ended` for the track a load has just replaced must not end the new one.
  test('ignores a late ended event once the player is on a new track', async () => {
    const clock = new NativeAudiobookClock();
    const ended = vi.fn();
    clock.addEventListener('ended', ended);
    await clock.load('https://abs.example/f/1', 0);
    await clock.load('https://abs.example/f/2', 0);

    playoutEvents!({ type: 'ended', session: 5, index: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ended).not.toHaveBeenCalled();
  });
});
