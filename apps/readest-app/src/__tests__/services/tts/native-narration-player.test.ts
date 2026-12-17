// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  addPluginListener: vi.fn(),
}));

vi.mock('@tauri-apps/api/path', () => ({
  appCacheDir: vi.fn(async () => '/data/user/0/com.bilingify.readest/cache'),
  join: vi.fn(async (...parts: string[]) => parts.join('/')),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { Temp: 1, AppCache: 2 },
  writeFile: vi.fn(async () => undefined),
  remove: vi.fn(async () => undefined),
}));

import { addPluginListener, invoke, type PluginListener } from '@tauri-apps/api/core';
import { BaseDirectory, remove, writeFile } from '@tauri-apps/plugin-fs';
import { NativeNarrationPlayer } from '@/services/tts/mediaOverlay/NativeNarrationPlayer';

describe('NativeNarrationPlayer', () => {
  let playoutEvents: ((payload: unknown) => void) | null;
  let controlCalls: Array<Record<string, unknown>>;
  let position: { session: number; index: number; positionMs: number; playing: boolean };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(writeFile).mockResolvedValue(undefined);
    playoutEvents = null;
    controlCalls = [];
    position = { session: 3, index: 0, positionMs: 1500, playing: true };
    vi.mocked(addPluginListener).mockImplementation((async (
      _plugin: string,
      event: string,
      cb: (payload: unknown) => void,
    ) => {
      if (event === 'playout_events') playoutEvents = cb;
      return { unregister: vi.fn() } as unknown as PluginListener;
    }) as unknown as typeof addPluginListener);
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      const payload = (args as { payload?: Record<string, unknown> })?.payload ?? {};
      if (cmd === 'plugin:native-tts|playout_control') {
        controlCalls.push(payload);
        if (payload['action'] === 'start-session') return { session: 3 } as unknown;
        return { session: null } as unknown;
      }
      if (cmd === 'plugin:native-tts|playout_position') {
        return position as unknown;
      }
      return undefined as unknown;
    });
  });

  test('stages the blob once and loads via playout control', async () => {
    const player = new NativeNarrationPlayer();
    await player.load('Audio/ch1.mp4', new Blob([new Uint8Array(4)]), 12.5);

    expect(writeFile).toHaveBeenCalledOnce();
    expect(controlCalls.some((c) => c['action'] === 'start-session')).toBe(true);
    const load = controlCalls.find((c) => c['action'] === 'load');
    expect(load?.['path']).toMatch(/mo-narration-.*\.mp4$/);
    expect(load?.['positionMs']).toBe(12500);

    await player.play();
    expect(controlCalls.some((c) => c['action'] === 'resume')).toBe(true);

    player.pause();
    expect(controlCalls.some((c) => c['action'] === 'pause')).toBe(true);

    await player.seek(30);
    expect(controlCalls.some((c) => c['action'] === 'seek' && c['positionMs'] === 30000)).toBe(
      true,
    );

    await player.shutdown();
  });

  test('stages embedded narration in the app cache', async () => {
    // Android 10 resolves Temp to /data/local/tmp, which ordinary apps cannot write.
    vi.mocked(writeFile).mockImplementation(async (_path, _bytes, options) => {
      if (options?.baseDir === BaseDirectory.Temp) {
        throw new Error('Permission denied (os error 13)');
      }
    });
    const player = new NativeNarrationPlayer();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const blob = new Blob([bytes]);
    const directory = '/data/user/0/com.bilingify.readest/cache';
    try {
      await player.load('Audio/ch1.mp4', blob);
      const name = vi.mocked(writeFile).mock.calls[0]![0];
      expect(vi.mocked(writeFile).mock.calls[0]![2]).toMatchObject({
        baseDir: BaseDirectory.AppCache,
      });
      expect(controlCalls.find((call) => call['action'] === 'load')?.['path']).toBe(
        `${directory}/${name}`,
      );

      await player.load('Audio/ch1.mp4', blob, 10);
      expect(writeFile).toHaveBeenCalledOnce();
    } finally {
      await player.shutdown();
    }
    expect(remove).toHaveBeenCalledWith(`${directory}/${vi.mocked(writeFile).mock.calls[0]![0]}`);
  });

  test('streams a staged recording rather than sending it through the IPC whole', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const blob = new Blob([bytes]);
    const wholeRead = vi.spyOn(blob, 'arrayBuffer');
    const player = new NativeNarrationPlayer();

    await player.load('Audio/ch1.mp4', blob);

    expect(wholeRead).not.toHaveBeenCalled();
    const [, data, options] = vi.mocked(writeFile).mock.calls[0]!;
    expect(data).toBeInstanceOf(ReadableStream);
    const written = await new Response(data as ReadableStream<Uint8Array>).arrayBuffer();
    expect(new Uint8Array(written)).toEqual(bytes);
    // Staged names come from the href alone and Storyteller's repeat across
    // books, so a shorter recording must not keep the end of a longer one.
    expect(options).toMatchObject({ truncate: true });

    await player.shutdown();
  });

  test('a load that overtakes its queued preload waits for the same write', async () => {
    let finishWrite = () => {};
    vi.mocked(writeFile).mockImplementation(
      () => new Promise<void>((resolve) => (finishWrite = resolve)),
    );
    const player = new NativeNarrationPlayer();
    const blob = new Blob([new Uint8Array(4)]);

    const first = player.load('Audio/ch1.mp4', blob);
    const second = player.load('Audio/ch1.mp4', blob, 5);
    await vi.waitFor(() => expect(writeFile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));

    expect(writeFile).toHaveBeenCalledOnce();
    expect(controlCalls.some((call) => call['action'] === 'load')).toBe(false);

    finishWrite();
    await Promise.all([first, second]);
    expect(writeFile).toHaveBeenCalledOnce();
    await player.shutdown();
  });

  test('stages again after a failed write', async () => {
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('No space left on device'));
    const player = new NativeNarrationPlayer();
    const blob = new Blob([new Uint8Array(4)]);

    await expect(player.load('Audio/ch1.mp4', blob)).rejects.toThrow('No space left');
    await player.load('Audio/ch1.mp4', blob);

    expect(writeFile).toHaveBeenCalledTimes(2);
    await player.shutdown();
  });

  test('loads an existing local audiobook path without copying or deleting it', async () => {
    const player = new NativeNarrationPlayer();
    await player.loadPath('hash/audiobook/book.m4b', '/books/hash/audiobook/book.m4b', 20);

    expect(writeFile).not.toHaveBeenCalled();
    expect(controlCalls.find((call) => call['action'] === 'load')).toMatchObject({
      path: '/books/hash/audiobook/book.m4b',
      positionMs: 20_000,
    });

    await player.shutdown();
    expect(remove).not.toHaveBeenCalledWith('/books/hash/audiobook/book.m4b');
  });

  test('stages a copy of an entry it last played from the book file', async () => {
    const player = new NativeNarrationPlayer();
    await player.loadPath('Audio/track.mp3', '/books/hash/book.epub', 0, {
      start: 64,
      end: 72,
      contentType: 'audio/mpeg',
    });
    await player.load('Audio/track.mp3', new Blob([new Uint8Array(8)]), 0);

    expect(writeFile).toHaveBeenCalledOnce();
    const loads = controlCalls.filter((call) => call['action'] === 'load');
    expect(loads.at(-1)?.['path']).toMatch(/mo-narration-.*\.mp3$/);
    expect(loads.at(-1)).not.toHaveProperty('start');

    await player.shutdown();
  });

  test('ended events notify listeners', async () => {
    const player = new NativeNarrationPlayer();
    await player.ensureReady();
    const ended = vi.fn();
    player.addEventListener('ended', ended);
    // Both plugins clear the current item before they send `ended`.
    position = { session: 3, index: -1, positionMs: 18000, playing: false };
    playoutEvents!({ type: 'ended', session: 3, index: 0 });
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    await player.shutdown();
  });

  test('an ended event while a file is still current does not end it', async () => {
    const player = new NativeNarrationPlayer();
    await player.ensureReady();
    const ended = vi.fn();
    player.addEventListener('ended', ended);
    playoutEvents!({ type: 'ended', session: 3, index: 0 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).not.toHaveBeenCalled();
    await player.shutdown();
  });

  // Without this the JS side has no failure channel at all: a native load that
  // never produces audio would leave speak() waiting on a clock that is never
  // going to move, with no error yielded and no auto-advance.
  test('native error events surface to error listeners', async () => {
    const player = new NativeNarrationPlayer();
    await player.ensureReady();
    const onError = vi.fn();
    player.addEventListener('error', onError);
    playoutEvents!({ type: 'error', session: 3, index: 0 });
    expect(onError).toHaveBeenCalledOnce();
    expect(player.paused).toBe(true);
    await player.shutdown();
  });

  test('recovers an ended event missed while the WebView was suspended', async () => {
    const player = new NativeNarrationPlayer();
    await player.load('ch1.mp3', new Blob([new Uint8Array(4)]), 0);
    const ended = vi.fn();
    player.addEventListener('ended', ended);
    await player.play();
    expect(player.paused).toBe(false);

    position = { session: 3, index: -1, positionMs: 0, playing: false };
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    expect(player.paused).toBe(true);
    playoutEvents!({ type: 'ended', session: 3, index: 0 });
    expect(ended).toHaveBeenCalledOnce();
    await player.shutdown();
  });

  test('queues the next file and detects its native transition after suspension', async () => {
    const player = new NativeNarrationPlayer();
    await player.loadPath('one.mp3', '/books/one.mp3');
    await player.queuePath('two.mp3', '/books/two.mp3', 'one.mp3');
    expect(controlCalls.find((call) => call['action'] === 'queue')).toMatchObject({
      path: '/books/two.mp3',
    });

    const ended = vi.fn();
    player.addEventListener('ended', ended);
    await player.play();
    position = { session: 3, index: 1, positionMs: 4000, playing: true };
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    await player.shutdown();
  });

  // Android's media service pauses the player itself while the WebView is
  // frozen (#8141). The page wakes with that event queued ahead of the Pause:
  // the clock must stop where the audio stopped, not at the last poll plus
  // the frozen time.
  test('stops the clock where a native pause stopped the audio', async () => {
    vi.useFakeTimers();
    try {
      const player = new NativeNarrationPlayer();
      await player.loadPath('one.mp3', '/books/one.mp3');
      await player.play();
      position = { session: 3, index: 0, positionMs: 10_000, playing: true };
      await vi.advanceTimersByTimeAsync(250);

      const answer = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation((cmd, args) =>
        cmd === 'plugin:native-tts|playout_position' ? new Promise(() => {}) : answer(cmd, args),
      );
      vi.advanceTimersByTime(60_000);
      playoutEvents!({ type: 'paused', session: 3, index: 0, positionMs: 12_000 });
      player.pause();

      expect(player.currentTime).toBe(12);
    } finally {
      vi.useRealTimers();
    }
  });

  // And for a native resume: the page wakes with it queued ahead of the Play,
  // and the audio has played on meanwhile.
  test('reads where the audio got to after a native resume', async () => {
    const player = new NativeNarrationPlayer();
    await player.loadPath('one.mp3', '/books/one.mp3');
    position = { session: 3, index: 0, positionMs: 72_000, playing: true };
    playoutEvents!({ type: 'resumed', session: 3, index: 0 });
    await player.play();

    expect(player.currentTime).toBeCloseTo(72, 1);
    await player.shutdown();
  });

  test('reads where a native pause stopped in a file played on into while frozen', async () => {
    const player = new NativeNarrationPlayer();
    await player.loadPath('one.mp3', '/books/one.mp3');
    await player.queuePath('two.mp3', '/books/two.mp3', 'one.mp3');
    await player.play();
    position = { session: 3, index: 1, positionMs: 4000, playing: false };
    playoutEvents!({ type: 'paused', session: 3, index: 1, positionMs: 4000 });
    player.pause();

    await vi.waitFor(() => expect(player.href).toBe('two.mp3'));
    expect(player.currentTime).toBe(4);
    await player.shutdown();
  });

  test('keeps the new file clock when an older position response arrives after rollover', async () => {
    const player = new NativeNarrationPlayer();
    await player.loadPath('one.mp3', '/books/one.mp3');
    await player.queuePath('two.mp3', '/books/two.mp3', 'one.mp3');
    let respond!: (sample: typeof position) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          respond = resolve;
        }),
    );
    try {
      const pending = player.sync();
      position = { session: 3, index: 1, positionMs: 4000, playing: true };
      expect(await player.sync()).toEqual(position);
      respond({ session: 3, index: 0, positionMs: 90_000, playing: true });

      expect(await pending).toEqual(position);
      expect(player.href).toBe('two.mp3');
      expect(player.currentTime).toBeCloseTo(4, 1);
    } finally {
      await player.shutdown();
    }
  });

  test('drops a position read from before queuing renumbered the playlist', async () => {
    const player = new NativeNarrationPlayer();
    await player.loadPath('one.mp3', '/books/one.mp3');
    await player.queuePath('two.mp3', '/books/two.mp3', 'one.mp3');
    try {
      position = { session: 3, index: 1, positionMs: 4000, playing: true };
      await player.sync();
      let respond!: (sample: typeof position) => void;
      vi.mocked(invoke).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            respond = resolve;
          }),
      );
      const pending = player.sync();
      await player.queuePath('three.mp3', '/books/three.mp3', 'two.mp3');
      respond(position);

      expect(await pending).toBeNull();
      expect(player.href).toBe('two.mp3');
    } finally {
      await player.shutdown();
    }
  });

  test('invalidateSession forces a fresh native session on next load', async () => {
    const player = new NativeNarrationPlayer();
    await player.load('ch1.mp3', new Blob([new Uint8Array(4)]), 0);
    const sessionsBefore = controlCalls.filter((c) => c['action'] === 'start-session').length;
    expect(sessionsBefore).toBe(1);

    player.invalidateSession();
    await player.load('ch1.mp3', new Blob([new Uint8Array(4)]), 0);
    expect(controlCalls.filter((c) => c['action'] === 'start-session').length).toBe(2);
    await player.shutdown();
  });

  test('polls the native clock only while playback is active', async () => {
    vi.useFakeTimers();
    try {
      const player = new NativeNarrationPlayer();
      await player.loadPath('hash/audiobook/book.m4b', '/books/hash/audiobook/book.m4b', 0);

      await vi.advanceTimersByTimeAsync(1_000);
      const positionCalls = () =>
        vi
          .mocked(invoke)
          .mock.calls.filter(([command]) => command === 'plugin:native-tts|playout_position')
          .length;
      expect(positionCalls()).toBe(0);

      await player.play();
      await vi.advanceTimersByTimeAsync(250);
      expect(positionCalls()).toBe(1);

      player.pause();
      const pausedCalls = positionCalls();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(positionCalls()).toBe(pausedCalls);
      await player.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
});
