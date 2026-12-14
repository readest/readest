// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';

import {
  MultiTrackNarrationClock,
  type NarrationTrack,
  type NarrationTrackPlayer,
} from '@/services/tts/mediaOverlay/MultiTrackNarrationClock';

// A per-track player the composite drives: records loads/seeks/rates and lets
// the test fire the events a real element or native player would.
class FakeTrackPlayer implements NarrationTrackPlayer {
  loads: Array<{ url: string; startAt: number }> = [];
  seeks: number[] = [];
  rates: number[] = [];
  playCalls = 0;
  paused = true;
  currentTime = 0;
  playbackRate = 1;
  destroyed = false;
  // Resolved by the test when set, so a load can be held open.
  loadGate: Promise<void> | null = null;
  failNextLoads = 0;
  #listeners = new Map<string, Set<() => void>>();

  async load(url: string, startAt: number): Promise<void> {
    if (this.loadGate) await this.loadGate;
    if (this.failNextLoads > 0) {
      this.failNextLoads -= 1;
      throw new Error(`load failed for ${url}`);
    }
    this.loads.push({ url, startAt });
    this.currentTime = startAt;
    this.paused = true;
  }
  async play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
  }
  pause(): void {
    this.paused = true;
  }
  async seek(seconds: number): Promise<void> {
    this.seeks.push(seconds);
    this.currentTime = seconds;
  }
  async setRate(rate: number): Promise<void> {
    this.rates.push(rate);
    this.playbackRate = rate;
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

const TRACKS: NarrationTrack[] = [
  { url: 'http://abs/t2', startOffset: 100, duration: 50 },
  { url: 'http://abs/t1', startOffset: 0, duration: 100 },
];

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const setup = () => {
  const player = new FakeTrackPlayer();
  const clock = new MultiTrackNarrationClock(TRACKS, player);
  return { player, clock };
};

describe('MultiTrackNarrationClock', () => {
  test('seeking loads the track holding the global position at its in-track offset', async () => {
    const { player, clock } = setup();

    await clock.seek(120);

    expect(player.loads).toEqual([{ url: 'http://abs/t2', startAt: 20 }]);
    player.currentTime = 25;
    expect(clock.currentTime).toBe(125);
    expect(clock.duration).toBe(150);
  });

  test('seeks within the loaded track without reloading it', async () => {
    const { player, clock } = setup();
    await clock.seek(120);

    await clock.seek(130);

    expect(player.loads).toHaveLength(1);
    expect(player.seeks).toEqual([30]);
    expect(clock.currentTime).toBe(130);
  });

  test('assigning currentTime seeks like a media element', async () => {
    const { player, clock } = setup();

    clock.currentTime = 42;
    await flush();

    expect(player.loads).toEqual([{ url: 'http://abs/t1', startAt: 42 }]);
  });

  test('playing with nothing loaded starts from the first track', async () => {
    const { player, clock } = setup();

    await clock.play();

    expect(player.loads).toEqual([{ url: 'http://abs/t1', startAt: 0 }]);
    expect(player.playCalls).toBe(1);
    expect(clock.paused).toBe(false);
  });

  test('rolls into the next track when one ends, without reporting ended', async () => {
    const { player, clock } = setup();
    const ended = vi.fn();
    clock.addEventListener('ended', ended);
    await clock.seek(90);
    await clock.play();

    player.emit('ended');
    await flush();

    expect(player.loads.at(-1)).toEqual({ url: 'http://abs/t2', startAt: 0 });
    expect(player.playCalls).toBe(2);
    expect(ended).not.toHaveBeenCalled();
    expect(clock.paused).toBe(false);
    expect(clock.currentTime).toBe(100);
  });

  test('reports ended only when the last track runs out', async () => {
    const { player, clock } = setup();
    const ended = vi.fn();
    clock.addEventListener('ended', ended);
    await clock.seek(120);
    await clock.play();

    player.emit('ended');
    await flush();

    expect(ended).toHaveBeenCalledTimes(1);
    expect(player.loads).toHaveLength(1);
    expect(clock.paused).toBe(true);
  });

  test('relays errors and time updates from the track player', async () => {
    const { player, clock } = setup();
    const error = vi.fn();
    const timeupdate = vi.fn();
    clock.addEventListener('error', error);
    clock.addEventListener('timeupdate', timeupdate);

    player.emit('error');
    player.emit('timeupdate');
    clock.removeEventListener('timeupdate', timeupdate);
    player.emit('timeupdate');

    expect(error).toHaveBeenCalledTimes(1);
    expect(timeupdate).toHaveBeenCalledTimes(1);
  });

  test('applies the rate set before any load to each track it loads', async () => {
    const { player, clock } = setup();

    await clock.setRate(1.5);
    await clock.seek(10);
    await clock.seek(120);

    expect(clock.playbackRate).toBe(1.5);
    expect(player.rates.filter((rate) => rate === 1.5).length).toBeGreaterThanOrEqual(2);
    expect(player.playbackRate).toBe(1.5);
  });

  test('reports the requested position while its track is still loading', async () => {
    const { player, clock } = setup();
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const seeking = clock.seek(120);
    expect(clock.currentTime).toBe(120);

    open();
    await seeking;
    expect(clock.currentTime).toBe(120);
  });

  test('a pause during a pending load leaves the new track paused', async () => {
    const { player, clock } = setup();
    await clock.play();
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const seeking = clock.seek(120);
    clock.pause();
    open();
    await seeking;

    expect(player.playCalls).toBe(1);
    expect(clock.paused).toBe(true);
  });

  test('a same-track seek during a pending load lands after the load settles', async () => {
    const { player, clock } = setup();
    // Start a cross-track load and hold it open.
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const loading = clock.seek(120); // -> t2, in-track offset 20

    // Scrub again within the SAME track while the load is still in flight.
    const reseek = clock.seek(140); // -> t2, in-track offset 40
    open();
    await Promise.all([loading, reseek]);

    // The load set the playhead to 20; the seek must win, not be overwritten.
    expect(player.currentTime).toBe(40);
    expect(clock.currentTime).toBe(140);
  });

  test('a load superseded by a later seek never starts playing', async () => {
    const { player, clock } = setup();
    await clock.play();
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const stale = clock.seek(120);
    const fresh = clock.seek(10);
    open();
    await Promise.all([stale, fresh]);

    expect(player.loads.at(-1)).toEqual({ url: 'http://abs/t1', startAt: 10 });
    expect(player.playCalls).toBe(2);
  });

  test('clamps positions past the end to the final track', async () => {
    const { player, clock } = setup();

    await clock.seek(10_000);

    expect(player.loads).toEqual([{ url: 'http://abs/t2', startAt: 50 }]);
  });

  test('destroy silences and releases the track player', async () => {
    const { player, clock } = setup();
    await clock.play();

    clock.destroy();

    expect(player.paused).toBe(true);
    expect(player.destroyed).toBe(true);
    expect(clock.paused).toBe(true);
  });

  test('emits error and recovers cleanly when advancing to the next track fails (#8673)', async () => {
    const { player, clock } = setup();
    const error = vi.fn();
    clock.addEventListener('error', error);
    await clock.seek(90);
    await clock.play();

    player.failNextLoads = 1;
    player.emit('ended');
    await flush();

    expect(error).toHaveBeenCalledTimes(1);
    expect(clock.paused).toBe(true);
    expect(clock.currentTime).toBe(100);

    // Retrying play() reloads track 2 from offset 0 instead of stalling.
    await clock.play();
    expect(player.loads.at(-1)).toEqual({ url: 'http://abs/t2', startAt: 0 });
    expect(clock.paused).toBe(false);
  });

  test('clears loaded index when seek load fails so retrying the same track reloads it (#8673)', async () => {
    const { player, clock } = setup();
    player.failNextLoads = 1;

    await expect(clock.seek(120)).rejects.toThrow('load failed');

    await clock.seek(125);
    expect(player.loads).toEqual([{ url: 'http://abs/t2', startAt: 25 }]);
    expect(clock.currentTime).toBe(125);
  });

  test('play() paused while a load is pending never triggers ghost playback (#8673)', async () => {
    const { player, clock } = setup();
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const seeking = clock.seek(120);
    const playing = clock.play();
    clock.pause();
    open();
    await Promise.all([seeking, playing]);

    expect(player.playCalls).toBe(0);
    expect(clock.paused).toBe(true);
  });

  test('play() waiting on a pending load starts playback once without double-playing (#8673)', async () => {
    const { player, clock } = setup();
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const seeking = clock.seek(120);
    const playing = clock.play();
    open();
    await Promise.all([seeking, playing]);

    expect(player.playCalls).toBe(1);
    expect(clock.paused).toBe(false);
  });

  test('a delayed same-track seek recovers when the pending load fails (#8673)', async () => {
    const { player, clock } = setup();
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    player.failNextLoads = 1;

    const first = clock.seek(120);
    const second = clock.seek(140);
    open();

    await expect(first).rejects.toThrow('load failed');
    await second;
    expect(player.loads).toEqual([{ url: 'http://abs/t2', startAt: 40 }]);
    expect(clock.currentTime).toBe(140);
  });

  test('destroy during a pending load prevents setRate and play on the destroyed player (#8673)', async () => {
    const { player, clock } = setup();
    let open!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const playing = clock.play();
    clock.destroy();
    open();
    await playing;

    expect(player.playCalls).toBe(0);
    expect(player.rates).toHaveLength(0);
  });

  test('player error snapshots position and reloads on subsequent play() (#8673)', async () => {
    const { player, clock } = setup();
    const error = vi.fn();
    clock.addEventListener('error', error);
    await clock.seek(110);
    await clock.play();
    player.currentTime = 25;

    player.emit('error');
    expect(error).toHaveBeenCalledTimes(1);
    expect(clock.paused).toBe(true);
    expect(clock.currentTime).toBe(125);

    await clock.play();
    expect(player.loads.at(-1)).toEqual({ url: 'http://abs/t2', startAt: 25 });
    expect(clock.paused).toBe(false);
  });

  test('assigning currentTime emits error and pauses when track load fails (#8673)', async () => {
    const { player, clock } = setup();
    const error = vi.fn();
    clock.addEventListener('error', error);
    player.failNextLoads = 1;

    clock.currentTime = 120;
    await flush();

    expect(error).toHaveBeenCalledTimes(1);
    expect(clock.paused).toBe(true);
  });

  test('swallows superseded load rejection without clobbering the active track (#8673)', async () => {
    const { player, clock } = setup();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const origLoad = player.load.bind(player);
    let calls = 0;
    player.load = async (url: string, startAt: number) => {
      calls += 1;
      if (calls === 1) {
        await firstGate;
        throw new Error('stale load failed');
      }
      return origLoad(url, startAt);
    };

    const stale = clock.seek(120);
    const fresh = clock.seek(10);
    await fresh;
    releaseFirst();
    // Stale rejection must resolve cleanly (swallowed) without clearing #index.
    await expect(stale).resolves.toBeUndefined();
    expect(clock.currentTime).toBe(10);
    await clock.play();
    expect(player.playCalls).toBe(1);
    expect(clock.paused).toBe(false);
  });

  test('play() starts playback if pending load finished while player remained paused (#8673)', async () => {
    const { player, clock } = setup();
    let releaseFirstPlay!: () => void;
    const firstPlayGate = new Promise<void>((resolve) => {
      releaseFirstPlay = resolve;
    });
    const origPlay = player.play.bind(player);
    let call = 0;
    let pausedWhileFirstPlayPending = false;
    const origPause = player.pause.bind(player);
    player.pause = () => {
      pausedWhileFirstPlayPending = true;
      origPause();
    };
    player.play = async () => {
      call += 1;
      if (call === 1) {
        player.playCalls += 1;
        await firstPlayGate;
        // First play() was interrupted by pause(), so underlying player remains paused.
        if (!pausedWhileFirstPlayPending) player.paused = false;
        return;
      }
      return origPlay();
    };

    // Start load while playing so #load enters await this.#player.play() and stays pending.
    const seeking = clock.seek(120);
    const initialPlay = clock.play();
    await flush();
    expect(player.playCalls).toBe(1);

    // Pause interrupts the in-flight play(), then a new play() joins the still-pending #load.
    clock.pause();
    const resumedPlay = clock.play();
    releaseFirstPlay();
    await Promise.all([seeking, initialPlay, resumedPlay]);

    // #load settled with player.paused === true, so resumedPlay must fall through to #player.play().
    expect(player.paused).toBe(false);
    expect(clock.paused).toBe(false);
    expect(player.playCalls).toBe(2);
  });

  test('an old track play() rejection after seeking to another track does not pause the new track (#8673)', async () => {
    const { player, clock } = setup();
    await clock.seek(90);

    let rejectOldPlay!: (err: Error) => void;
    const origPlay = player.play.bind(player);
    let playCall = 0;
    player.play = async () => {
      playCall += 1;
      if (playCall === 1) {
        player.playCalls += 1;
        return new Promise<void>((_, reject) => {
          rejectOldPlay = reject;
        });
      }
      return origPlay();
    };

    // Start playing track 1, then scrub into track 2 while track 1's play() is in flight.
    const oldPlay = clock.play();
    let releaseTrack2Load!: () => void;
    player.loadGate = new Promise<void>((resolve) => {
      releaseTrack2Load = resolve;
    });
    const seekTrack2 = clock.seek(120);

    // Track 1's play() rejects with AbortError before track 2's load settles.
    rejectOldPlay(new DOMException('interrupted by new load', 'AbortError'));
    await expect(oldPlay).rejects.toThrow('interrupted by new load');

    releaseTrack2Load();
    await seekTrack2;

    // Track 2 must still autoplay at 120 without requiring another play() call.
    expect(clock.paused).toBe(false);
    expect(player.paused).toBe(false);
    expect(player.loads.at(-1)).toEqual({ url: 'http://abs/t2', startAt: 20 });
  });

  test('ended event arriving while #load awaits play() advances to the next track once settled (#8673)', async () => {
    const { player, clock } = setup();
    let releasePlay!: () => void;
    const origPlay = player.play.bind(player);
    let playCall = 0;
    player.play = async () => {
      playCall += 1;
      if (playCall === 1) {
        player.playCalls += 1;
        player.paused = false;
        return new Promise<void>((resolve) => {
          releasePlay = resolve;
        });
      }
      return origPlay();
    };

    const seeking = clock.seek(99);
    const playing = clock.play();
    await flush();

    // Track 1 ends while #load is still awaiting player.play().
    player.emit('ended');
    releasePlay();
    await Promise.all([seeking, playing]);
    await flush();

    // Track 2 must load and play automatically instead of dropping the end event.
    expect(player.loads.map((l) => l.url)).toEqual(['http://abs/t1', 'http://abs/t2']);
    expect(clock.paused).toBe(false);
  });
});
