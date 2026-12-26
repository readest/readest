// @vitest-environment node
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { AudiobookController } from '@/services/audiobook/AudiobookController';
import { SKIP_FORWARD_SEC } from '@/services/playback/playbackSource';
import type { AudiobookClock } from '@/services/audiobook/AudiobookClock';
import type { ABSChapter, ABSTrack } from '@/types/audiobookshelf';
import { eventDispatcher } from '@/utils/event';
import i18n from '@/i18n/i18n';

class FakeClock implements AudiobookClock {
  currentTime = 0;
  playbackRate = 1;
  paused = true;
  undecodable = false;
  url: string | null = null;
  #listeners = new Map<string, Set<() => void>>();
  async load(url: string, startAt: number) {
    this.url = url;
    this.currentTime = startAt;
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
  addEventListener(t: string, fn: () => void) {
    if (!this.#listeners.has(t)) this.#listeners.set(t, new Set());
    this.#listeners.get(t)!.add(fn);
  }
  removeEventListener(t: string, fn: () => void) {
    this.#listeners.get(t)?.delete(fn);
  }
  destroy() {
    this.#listeners.clear();
  }
  emit(t: 'ended' | 'error' | 'timeupdate' | 'advance') {
    this.#listeners.get(t)?.forEach((fn) => fn());
  }
}

const track = (index: number, startOffset: number, duration: number): ABSTrack => ({
  index,
  startOffset,
  duration,
  contentUrl: `/f/${index}`,
  mimeType: 'audio/mpeg',
});
const source = () => ({
  itemId: 'i1',
  title: 'Book',
  author: 'A',
  tracks: [track(1, 0, 100), track(2, 100, 100)],
  chapters: [
    { id: 0, start: 0, end: 90, title: 'One' },
    { id: 1, start: 90, end: 200, title: 'Two' },
  ] as ABSChapter[],
  resolveUrl: (p: string) => `http://x${p}?token=t`,
  startAt: 0,
});

describe('AudiobookController', () => {
  let clock: FakeClock;
  let controller: AudiobookController;
  const states: string[] = [];

  beforeEach(() => {
    states.length = 0;
    clock = new FakeClock();
    controller = new AudiobookController(source(), clock);
    controller.addEventListener('tts-state-change', ((e: CustomEvent<{ state: string }>) =>
      states.push(e.detail.state)) as unknown as EventListener);
  });

  it('start loads the first track at the resume point and plays', async () => {
    await controller.start();
    expect(clock.url).toBe('http://x/f/1?token=t');
    expect(clock.paused).toBe(false);
    expect(controller.state).toBe('playing');
  });

  it('resumes mid-book across the track boundary', async () => {
    controller = new AudiobookController({ ...source(), startAt: 150 }, clock);
    await controller.start();
    expect(clock.url).toBe('http://x/f/2?token=t');
    expect(clock.currentTime).toBe(50);
  });

  it('getPlaybackInfo reports global position with measuredFraction 1', async () => {
    await controller.start();
    clock.currentTime = 40;
    expect(controller.getPlaybackInfo()).toEqual({
      position: 40,
      duration: 200,
      measuredFraction: 1,
    });
  });

  it('advances to the next track on ended and finishes the book on the last', async () => {
    await controller.start();
    clock.currentTime = 100; // end of track 1
    clock.emit('ended');
    await vi.waitFor(() => expect(clock.url).toBe('http://x/f/2?token=t'));
    await new Promise((resolve) => setTimeout(resolve)); // the load lands
    // Transit invariant the bridge depends on: 'stopped' must never appear as
    // a mid-session value, only as the initial or terminal one.
    expect(states).not.toContain('stopped');
    const ended = vi.fn();
    controller.addEventListener('tts-session-ended', ended);
    clock.currentTime = 100;
    clock.emit('ended');
    await vi.waitFor(() => expect(ended).toHaveBeenCalled());
    expect(controller.terminated).toBe(true);
  });

  it('forward(true) skips 30s inside the track; forward() jumps to the next chapter', async () => {
    await controller.start();
    clock.currentTime = 10;
    await controller.forward(true);
    expect(controller.getPlaybackInfo()!.position).toBe(10 + SKIP_FORWARD_SEC);
    await controller.backward(); // 40 -> restart chapter One (40 > 3s into it)
    expect(controller.getPlaybackInfo()!.position).toBe(0);
    await controller.forward(); // next chapter
    expect(controller.getPlaybackInfo()!.position).toBe(90);
  });

  it('seekToTime crossing tracks reloads the right track and preserves rate', async () => {
    await controller.start();
    await controller.setRate(1.5);
    await controller.seekToTime(150);
    expect(clock.url).toBe('http://x/f/2?token=t');
    expect(clock.currentTime).toBe(50);
    expect(clock.playbackRate).toBe(1.5);
  });

  it('pause and start round-trip states for the bridge', async () => {
    await controller.start();
    await controller.pause();
    expect(controller.state).toBe('paused');
    await controller.start();
    expect(controller.state).toBe('playing');
  });

  it('stopAtChapterEnd pauses at the chapter boundary', async () => {
    await controller.start();
    controller.stopAtChapterEnd = true;
    clock.currentTime = 91; // past chapter One's end
    clock.emit('timeupdate');
    await vi.waitFor(() => expect(controller.state).toBe('paused'));
  });

  // #8141: after a native resume, play() reads where the audio got to, which
  // can be past a chapter end with the stop armed. That stop must hold.
  it('keeps a chapter stop raised while play() catches up with a native resume', async () => {
    await controller.start();
    await controller.pause();
    controller.stopAtChapterEnd = true;
    clock.play = async () => {
      clock.paused = false;
      clock.currentTime = 95;
      clock.emit('timeupdate');
    };
    await controller.start();
    expect(controller.state).toBe('paused');
    expect(clock.paused).toBe(true);
  });

  it('emits a chapter mark on chapter change', async () => {
    const marks: string[] = [];
    controller.addEventListener('tts-speak-mark', ((e: CustomEvent<{ text: string }>) =>
      marks.push(e.detail.text)) as unknown as EventListener);
    await controller.start();
    clock.currentTime = 95;
    clock.emit('timeupdate');
    await vi.waitFor(() => expect(marks).toContain('Two'));
  });

  it('clock error pauses at position instead of terminating; start() reloads a fresh URL', async () => {
    await controller.start();
    clock.currentTime = 42;
    clock.emit('error');
    await vi.waitFor(() => expect(controller.state).toBe('paused'));
    expect(controller.terminated).toBe(false);
    expect(controller.getPlaybackInfo()!.position).toBe(42);
    // Resume reloads the track (fresh resolveUrl call covers token rotation)
    // at the captured position.
    clock.url = null;
    await controller.start();
    expect(clock.url).toBe('http://x/f/1?token=t');
    expect(clock.currentTime).toBe(42);
  });

  // #9452: a stalled stream takes a while to be noticed, so time passing between
  // two errors doesn't mean the stream played in between.
  it('retries a dropped stream by itself once, and again only after it has played on', async () => {
    vi.useFakeTimers();
    try {
      await controller.start();
      clock.currentTime = 5;
      clock.emit('error');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(controller.state).toBe('playing');

      await vi.advanceTimersByTimeAsync(60_000);
      clock.emit('error');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(controller.state).toBe('paused');

      await controller.start();
      clock.currentTime = 40;
      clock.emit('error');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(controller.state).toBe('playing');
    } finally {
      await controller.shutdown();
      vi.useRealTimers();
    }
  });

  // #8141: Android's media service resumes the native player itself while the
  // WebView is frozen, but a pause after a clock error needs the page to
  // reload the track first.
  it('reports native playout for a native clock unless an error must reload it', async () => {
    expect(controller.nativePlayout).toBe(false);
    const native = Object.assign(new FakeClock(), { nativePlayout: true });
    controller = new AudiobookController(source(), native);
    await controller.start();
    await controller.pause();
    expect(controller.nativePlayout).toBe(true);

    await controller.start();
    native.emit('error');
    await vi.waitFor(() => expect(controller.state).toBe('paused'));
    expect(controller.nativePlayout).toBe(false);
    await controller.start();
    expect(controller.nativePlayout).toBe(true);
  });

  it('progress hooks fire on pause and seek', async () => {
    const onPause = vi.fn();
    const onSeek = vi.fn();
    controller = new AudiobookController(source(), clock, { onPause, onSeek });
    await controller.start();
    clock.currentTime = 42;
    await controller.pause();
    expect(onPause).toHaveBeenCalledWith(42);
    await controller.seekToTime(120);
    expect(onSeek).toHaveBeenCalledWith(120);
  });

  // A track that has to be downloaded can take minutes, or fail (#9474).
  describe('while a track loads', () => {
    let land: () => void;
    let play: ReturnType<typeof vi.spyOn>;
    const download = () => {
      vi.spyOn(clock, 'load').mockReturnValue(new Promise<void>((done) => (land = done)));
    };
    beforeEach(() => {
      play = vi.spyOn(clock, 'play');
    });

    it('waits for it when Play is pressed', async () => {
      download();
      const starts = [controller.start(), controller.start()];
      await new Promise((done) => setTimeout(done));
      expect(play).not.toHaveBeenCalled();
      expect(controller.state).toBe('stopped');
      land();
      await Promise.all(starts);
      expect(controller.state).toBe('playing');
    });

    it('stays paused after it when paused meanwhile', async () => {
      download();
      const starts = [controller.start(), controller.start()];
      await controller.pause();
      land();
      await Promise.all(starts);
      expect(play).not.toHaveBeenCalled();
      expect(controller.state).toBe('paused');
    });

    it('plays after it when paused and played meanwhile', async () => {
      download();
      const starts = [controller.start()];
      await controller.pause();
      starts.push(controller.start());
      land();
      await Promise.all(starts);
      expect(controller.state).toBe('playing');
    });
  });

  describe('when a track fails to load', () => {
    const toasts: string[] = [];
    const onToast = (e: CustomEvent) => {
      toasts.push(e.detail.message);
    };
    beforeEach(() => {
      toasts.length = 0;
      eventDispatcher.on('toast', onToast);
    });
    afterEach(() => {
      vi.useRealTimers();
      eventDispatcher.off('toast', onToast);
    });

    it('says so when it is the first one', async () => {
      vi.spyOn(clock, 'load').mockRejectedValue(new Error('404'));
      await controller.start();
      expect(controller.terminated).toBe(true);
      expect(toasts).toEqual(['Failed to load the audiobook.']);
    });

    it('says nothing when the session was shut down meanwhile', async () => {
      let fail = (_: Error) => {};
      vi.spyOn(clock, 'load').mockReturnValue(new Promise<void>((_, no) => (fail = no)));
      const starting = controller.start();
      await controller.shutdown();
      fail(new Error('404'));
      await starting;
      expect(toasts).toEqual([]);
    });

    it('keeps the position for the next Play when a retry fails', async () => {
      await controller.start();
      clock.currentTime = 40;
      await controller.pause();
      clock.emit('error');
      const load = vi.spyOn(clock, 'load').mockRejectedValueOnce(new Error('404'));
      await controller.start();
      expect(controller.state).toBe('paused');
      await controller.start();
      expect(load).toHaveBeenLastCalledWith('http://x/f/1?token=t', 40);
      expect(controller.state).toBe('playing');
    });

    it('shows and saves the place to retry, not where the clock stands', async () => {
      const onEnd = vi.fn();
      controller = new AudiobookController(source(), clock, { onEnd });
      await controller.start();
      clock.currentTime = 40;
      vi.spyOn(clock, 'load').mockRejectedValueOnce(new Error('404'));
      await controller.seekToTime(150);
      expect(controller.getPlaybackInfo()?.position).toBe(150);
      await controller.shutdown();
      expect(onEnd).toHaveBeenCalledWith(150);
    });

    // #9511: trying the same file again can't help.
    it("says a file that can't be decoded can't be played, and leaves it at that", async () => {
      vi.useFakeTimers();
      await controller.start();
      clock.currentTime = 40;
      const load = vi.spyOn(clock, 'load');
      clock.undecodable = true;
      clock.emit('error');
      expect(toasts).toEqual(["This audio file can't be played"]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(controller.state).toBe('paused');
      expect(load).not.toHaveBeenCalled();
      await controller.shutdown();
    });

    it('says so when the first one, or one it moves on to, fails to load that way', async () => {
      const undecodable = async () => {
        clock.undecodable = true;
        throw new Error('unsupported');
      };
      await controller.start();
      vi.spyOn(clock, 'load').mockImplementationOnce(undecodable);
      clock.emit('ended');
      await vi.waitFor(() => expect(toasts).toEqual(["This audio file can't be played"]));

      vi.spyOn(clock, 'load').mockImplementationOnce(undecodable);
      controller = new AudiobookController(source(), clock);
      await controller.start();
      expect(controller.terminated).toBe(true);
      expect(toasts[1]).toBe("This audio file can't be played");
    });

    it('cancels the retry of a lost connection when the listener moves on to such a file', async () => {
      vi.useFakeTimers();
      await controller.start();
      clock.emit('error');
      const load = vi.spyOn(clock, 'load').mockImplementation(async () => {
        clock.undecodable = true;
        throw new Error('unsupported');
      });
      await controller.seekToTime(150);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(load).toHaveBeenCalledTimes(1);
      expect(toasts).toEqual([
        'Playback interrupted, tap play to retry',
        "This audio file can't be played",
      ]);
      await controller.shutdown();
    });

    // AVPlayer finds out within milliseconds, while Play is still starting.
    it.each(['load', 'play'] as const)('stays paused when it fails during %s()', async (step) => {
      const run = clock[step].bind(clock) as (...args: unknown[]) => Promise<void>;
      vi.spyOn(clock, step).mockImplementationOnce((async (...args: unknown[]) => {
        await run(...args);
        clock.undecodable = true;
        clock.emit('error');
      }) as never);
      await controller.start();
      expect(controller.state).toBe('paused');
      expect(clock.paused).toBe(true);
      expect(toasts).toEqual(["This audio file can't be played"]);
      await controller.shutdown();
    });

    it('does not show the first Play as playing once a second one reloads the track', async () => {
      const release: (() => void)[] = [];
      const wait = () => new Promise<void>((resolve) => release.push(resolve));
      vi.spyOn(clock, 'play').mockImplementationOnce(wait);
      const first = controller.start();
      await vi.waitFor(() => expect(release).toHaveLength(1));
      clock.emit('error');
      vi.spyOn(clock, 'load').mockImplementationOnce(wait);
      const second = controller.start();
      await vi.waitFor(() => expect(release).toHaveLength(2));
      release[0]!();
      await first;
      expect(controller.state).toBe('paused');
      release[1]!();
      await second;
      expect(controller.state).toBe('playing');
      await controller.shutdown();
    });

    // Closing the player makes the element refuse a Play that is under way.
    it.each([
      'starts',
      'is refused',
    ])('stays silent when Play %s after it was closed', async (how) => {
      vi.useFakeTimers();
      const onPlay = vi.fn();
      controller = new AudiobookController(source(), clock, { onPlay });
      let settle!: () => void;
      vi.spyOn(clock, 'play').mockImplementationOnce(
        () =>
          new Promise<void>((resolve, reject) => {
            settle = how === 'starts' ? resolve : () => reject(new Error('AbortError'));
          }),
      );
      const starting = controller.start();
      await vi.waitFor(() => expect(settle).toBeDefined());
      await controller.shutdown();
      const told = vi.fn();
      controller.addEventListener('tts-state-change', told);
      settle();
      await starting;
      await Promise.resolve();
      expect(told).not.toHaveBeenCalled();
      expect(onPlay).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    });

    it("speaks the listener's language", async () => {
      const t = vi.spyOn(i18n, 't').mockImplementation(((key: string) => `de: ${key}`) as never);
      await controller.start();
      clock.undecodable = true;
      clock.emit('error');
      t.mockRestore();
      expect(toasts).toEqual(["de: This audio file can't be played"]);
      await controller.shutdown();
    });

    describe('and the listener then goes elsewhere', () => {
      const failInTrack2 = async () => {
        await controller.start();
        vi.spyOn(clock, 'load').mockRejectedValueOnce(new Error('404'));
        await controller.seekToTime(150);
      };
      const at = () => [clock.url, clock.currentTime, controller.state];

      it('plays from there when Play is pressed', async () => {
        await failInTrack2();
        await controller.pause();
        await controller.seekToTime(20);
        expect(controller.getPlaybackInfo()?.position).toBe(20);
        await controller.start();
        expect(at()).toEqual(['http://x/f/1?token=t', 20, 'playing']);
        await controller.shutdown();
      });

      it('retries there by itself when it was playing', async () => {
        vi.useFakeTimers();
        await failInTrack2();
        await controller.seekToTime(20);
        await vi.advanceTimersByTimeAsync(3000);
        expect(at()).toEqual(['http://x/f/1?token=t', 20, 'playing']);
        await controller.shutdown();
      });

      it('loads the failed track again for another place in it', async () => {
        await failInTrack2();
        await controller.seekToTime(170);
        await controller.start();
        expect(at()).toEqual(['http://x/f/2?token=t', 70, 'playing']);
        await controller.shutdown();
      });
    });

    it('pauses at the target when a seek into it fails', async () => {
      await controller.start();
      const load = vi.spyOn(clock, 'load').mockRejectedValueOnce(new Error('404'));
      await controller.seekToTime(150);
      expect(controller.state).toBe('paused');
      expect(toasts).toEqual(['Playback interrupted, tap play to retry']);
      await controller.start();
      expect(load).toHaveBeenLastCalledWith('http://x/f/2?token=t', 50);
      expect(controller.state).toBe('playing');
      await controller.shutdown();
    });
  });

  // A track that has to be downloaded can take minutes, and another book may be
  // playing on the same native player by the time it lands (#9474).
  it.each(['start', 'seek'])('does not play when shut down during the load of a %s', async (by) => {
    if (by === 'seek') await controller.start();
    let land = () => {};
    vi.spyOn(clock, 'load').mockReturnValue(new Promise<void>((done) => (land = done)));
    const play = vi.spyOn(clock, 'play');
    const loading = by === 'seek' ? controller.seekToTime(150) : controller.start();
    await controller.shutdown();
    land();
    await loading;
    expect(play).not.toHaveBeenCalled();
  });

  it('shutdown after a natural end does not re-fire onEnd, and stops listening on the clock', async () => {
    const onEnd = vi.fn();
    controller = new AudiobookController(source(), clock, { onEnd });
    await controller.start();
    clock.currentTime = 100; // end of track 1
    clock.emit('ended');
    await vi.waitFor(() => expect(clock.url).toBe('http://x/f/2?token=t'));
    await new Promise((resolve) => setTimeout(resolve)); // the load lands
    clock.currentTime = 100; // end of track 2 (last track)
    clock.emit('ended');
    await vi.waitFor(() => expect(controller.terminated).toBe(true));
    // `true`: played to its end, not shut down there (#9435).
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(200, true);

    await controller.shutdown();
    expect(onEnd).toHaveBeenCalledTimes(1); // not re-fired by shutdown

    const marks: string[] = [];
    controller.addEventListener('tts-speak-mark', ((e: CustomEvent<{ text: string }>) =>
      marks.push(e.detail.text)) as unknown as EventListener);
    states.length = 0;
    // The clock still has these registered per its own bookkeeping only if
    // the controller failed to unregister them; shutdown() must have removed
    // them, so emitting must produce no observable effect at all.
    clock.emit('ended');
    clock.emit('timeupdate');
    expect(marks).toHaveLength(0);
    expect(states).toHaveLength(0);
  });

  // Chrome's autoplay policy rejects play() outright and fires no element
  // 'error' event, so #onError never runs: the rejection escaped unhandled
  // and the UI sat on 'playing' over silence with no way back.
  it('a rejected clock.play() lands in paused instead of escaping unhandled', async () => {
    const onPlay = vi.fn();
    controller = new AudiobookController(source(), clock, { onPlay });
    clock.play = async () => {
      throw new DOMException('play() failed', 'NotAllowedError');
    };

    await expect(controller.start()).resolves.toBeUndefined();

    expect(controller.state).toBe('paused');
    expect(controller.terminated).toBe(false);
    expect(onPlay).not.toHaveBeenCalled();

    // Recovery is one tap: the user's click is a gesture the policy accepts.
    clock.play = async () => {
      clock.paused = false;
    };
    await controller.start();
    expect(controller.state).toBe('playing');
  });

  // #8872: a session that never loaded a track has no position of its own.
  // Its clock reads 0, and the old code saved that (or the whole duration on a
  // failed load) over the listener's progress.
  it('a session ended before its first track loads reports no position', async () => {
    const onEnd = vi.fn();
    controller = new AudiobookController({ ...source(), startAt: 150 }, clock, { onEnd });
    await controller.shutdown();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('a session ended while its first track is still loading reports no position', async () => {
    const onEnd = vi.fn();
    controller = new AudiobookController({ ...source(), startAt: 150 }, clock, { onEnd });
    clock.load = () => new Promise<void>(() => {});
    void controller.start();
    await controller.shutdown();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('a first track that fails to load ends the session without a position', async () => {
    const onEnd = vi.fn();
    const ended = vi.fn();
    controller = new AudiobookController({ ...source(), startAt: 150 }, clock, { onEnd });
    controller.addEventListener('tts-session-ended', ended);
    clock.load = async () => {
      throw new Error('404');
    };
    await controller.start();
    await vi.waitFor(() => expect(ended).toHaveBeenCalled());
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('a session ended after its track loaded reports where it is', async () => {
    const onEnd = vi.fn();
    controller = new AudiobookController({ ...source(), startAt: 150 }, clock, { onEnd });
    await controller.start();
    clock.currentTime = 60;
    await controller.shutdown();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(160);
  });

  it('getTitle returns the source title (the episode title when playing a podcast episode)', () => {
    controller = new AudiobookController(
      { ...source(), episodeId: 'ep1', title: 'Episode One' },
      clock,
    );
    expect(controller.getTitle()).toBe('Episode One');
  });

  it('a seek before start survives the initial load', async () => {
    await controller.seekToTime(150); // lands in track 2, before start() ever ran
    expect(clock.url).toBe('http://x/f/2?token=t');
    expect(clock.currentTime).toBe(50);

    await controller.start();
    // start() must not reload source.startAt (track 1) over the earlier seek.
    expect(clock.url).toBe('http://x/f/2?token=t');
    expect(clock.currentTime).toBe(50);
    expect(controller.state).toBe('playing');
  });

  // #8686: an iOS clock plays on into the tracks that follow while the
  // WebView sleeps under the screen lock.
  describe('with a clock that plays on into the next tracks', () => {
    const threeTracks = () => ({
      ...source(),
      tracks: [track(1, 0, 100), track(2, 100, 100), track(3, 200, 100)],
    });
    let setNext: ReturnType<typeof vi.fn>;
    let loads: string[];

    beforeEach(() => {
      setNext = vi.fn(async () => {});
      loads = [];
      const load = clock.load.bind(clock);
      Object.assign(clock, {
        setNext,
        load: async (url: string, startAt: number) => {
          loads.push(url);
          await load(url, startAt);
        },
      });
    });

    it('hands it every track after the one it loads', async () => {
      controller = new AudiobookController(threeTracks(), clock);
      await controller.start();
      expect(setNext).toHaveBeenLastCalledWith(['http://x/f/2?token=t', 'http://x/f/3?token=t']);

      await controller.seekToTime(250);
      expect(setNext).toHaveBeenLastCalledWith([]);
    });

    it('follows it into the next track without reloading', async () => {
      controller = new AudiobookController(threeTracks(), clock);
      await controller.start();

      clock.currentTime = 5;
      clock.emit('advance');

      expect(controller.getPlaybackInfo()!.position).toBe(105);
      expect(loads).toEqual(['http://x/f/1?token=t']);

      clock.emit('advance');
      const ended = vi.fn();
      controller.addEventListener('tts-session-ended', ended);
      clock.currentTime = 100;
      clock.emit('ended');
      await vi.waitFor(() => expect(ended).toHaveBeenCalled());
      expect(loads).toEqual(['http://x/f/1?token=t']);
    });

    // An Audiobookshelf token expires within the hour: the URLs the player
    // holds must not be the ones it was given an hour ago.
    it('hands it the tracks again while playing, with the current token', async () => {
      vi.useFakeTimers();
      try {
        let token = 't';
        controller = new AudiobookController(
          { ...threeTracks(), resolveUrl: (p: string) => `http://x${p}?token=${token}` },
          clock,
        );
        await controller.start();
        clock.emit('advance');
        token = 'fresh';

        await vi.advanceTimersByTimeAsync(15_000);
        expect(setNext).toHaveBeenLastCalledWith(['http://x/f/3?token=fresh']);
      } finally {
        await controller.shutdown();
        vi.useRealTimers();
      }
    });
  });

  // #8957: the blob and native clocks read 0 until a load lands, and the load
  // then puts the clock where it was told to start, over any seek made meanwhile.
  describe('controls used while the first track loads', () => {
    let land: () => void;
    let fail: (error: Error) => void;
    let loads: number;
    let onSeek: ReturnType<typeof vi.fn<(positionSec: number) => void>>;

    beforeEach(() => {
      onSeek = vi.fn<(positionSec: number) => void>();
      void controller.shutdown(); // it listens to the same clock
      loads = 0;
      clock.load = (url: string, startAt: number) =>
        new Promise<void>((resolve, reject) => {
          loads++;
          fail = reject;
          land = () => {
            clock.url = url;
            clock.currentTime = startAt;
            resolve();
          };
        });
      controller = new AudiobookController({ ...source(), startAt: 50 }, clock, { onSeek });
      void controller.start();
    });

    it('skips from the resume position, not from 0:00', async () => {
      const skip = controller.forward(true);
      land();
      await skip;
      expect(controller.getPlaybackInfo()!.position).toBe(50 + SKIP_FORWARD_SEC);
      expect(onSeek).toHaveBeenCalledExactlyOnceWith(50 + SKIP_FORWARD_SEC);
    });

    it('jumps to the next chapter after the resume position', async () => {
      const next = controller.forward();
      land();
      await next;
      expect(controller.getPlaybackInfo()!.position).toBe(90);
      expect(onSeek).toHaveBeenCalledExactlyOnceWith(90);
    });

    it('keeps a chapter picked in the same track once the load lands', async () => {
      const jump = controller.seekToChapter(1);
      land();
      await jump;
      expect(controller.getPlaybackInfo()!.position).toBe(90);
      expect(onSeek).toHaveBeenCalledExactlyOnceWith(90);
    });

    // Audiobookshelf's offsets can leave a gap after a track with a variable bitrate.
    it("keeps a seek into the gap after a track at that track's end", async () => {
      void controller.shutdown();
      const tracks = [track(1, 0, 100), track(2, 105, 50)];
      controller = new AudiobookController({ ...source(), tracks, startAt: 50 }, clock);
      void controller.start();
      const jump = controller.seekToTime(103);
      land();
      await jump;
      expect(clock.currentTime).toBe(100);
    });

    it('counts a control queued behind another from where that one went', async () => {
      const jump = controller.seekToTime(120); // into track 2: a second load
      const skip = controller.forward(true);
      expect(loads).toBe(2);
      land();
      await Promise.all([jump, skip]);
      expect(controller.getPlaybackInfo()!.position).toBe(120 + SKIP_FORWARD_SEC);
      expect(onSeek).toHaveBeenLastCalledWith(120 + SKIP_FORWARD_SEC);
    });

    it('drops a seek still waiting when the session shuts down', async () => {
      void controller.seekToTime(70);
      await controller.shutdown();
      land();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onSeek).not.toHaveBeenCalled();
    });

    // #9484: a track can take minutes to download.
    it('goes to another track without waiting for the one it loads', async () => {
      const landFirst = land;
      const jump = controller.seekToTime(150);
      expect(loads).toBe(2);
      expect(controller.getPlaybackInfo()!.position).toBe(150);
      land();
      await jump;
      await vi.waitFor(() => expect(controller.state).toBe('playing'));
      expect(clock.url).toBe('http://x/f/2?token=t');
      expect(onSeek).toHaveBeenCalledExactlyOnceWith(150);
      const play = vi.spyOn(clock, 'play');
      landFirst();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(play).not.toHaveBeenCalled();
    });

    it('loads only the last of several tracks it was sent to', async () => {
      const jumps = [controller.seekToTime(150), controller.seekToTime(20)];
      jumps.push(controller.seekToTime(180));
      land();
      await Promise.all(jumps);
      expect(controller.getPlaybackInfo()!.position).toBe(180);
      expect(onSeek).toHaveBeenCalledExactlyOnceWith(180);
    });

    it('stays paused when the track it was sent to fails', async () => {
      const jump = controller.seekToTime(150);
      fail(new Error('404'));
      await jump;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(controller.state).toBe('paused');
      expect(controller.terminated).toBe(false);
      expect(controller.getPlaybackInfo()!.position).toBe(150);
    });

    it('stays at the last place asked for when the track fails', async () => {
      const failAt = async (seconds: number) => {
        const seek = controller.seekToTime(seconds);
        fail(new Error('404'));
        await seek;
        await new Promise((resolve) => setTimeout(resolve, 0));
      };
      void controller.seekToTime(150);
      await failAt(180);
      expect(controller.getPlaybackInfo()!.position).toBe(180);

      void controller.start(); // tries again
      await failAt(170);
      expect(controller.getPlaybackInfo()!.position).toBe(170);
    });

    it('stays at the start of the next track when that fails', async () => {
      land();
      await vi.waitFor(() => expect(controller.state).toBe('playing'));
      clock.currentTime = 100; // the end of track 1
      clock.emit('ended');
      fail(new Error('404'));
      await vi.waitFor(() => expect(controller.state).toBe('paused'));
      expect(controller.getPlaybackInfo()!.position).toBe(100);
    });

    it('ignores the end of the track before while the next one loads', async () => {
      const jump = controller.seekToTime(150);
      clock.emit('ended');
      expect(controller.terminated).toBe(false);
      expect(loads).toBe(2);
      land();
      await jump;
      expect(controller.getPlaybackInfo()!.position).toBe(150);
    });
  });

  it('updates rate and emits tts-rate-change on setRate', async () => {
    controller = new AudiobookController(source(), clock);
    await controller.start();
    const rateChanged = vi.fn();
    controller.addEventListener('tts-rate-change', rateChanged);

    await controller.setRate(1.5);
    expect(controller.rate).toBe(1.5);
    expect(rateChanged).toHaveBeenCalledTimes(1);
    expect((rateChanged.mock.calls[0]![0] as CustomEvent).detail).toEqual({ rate: 1.5 });
  });
});
