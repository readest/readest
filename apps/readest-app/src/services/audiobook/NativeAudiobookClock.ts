// AVPlayer-backed AudiobookClock for iOS Tauri. WebKit's HTMLMediaElement /
// WebAudio cannot own the app's non-mixable audio session (same constraint
// documented on NativeNarrationPlayer, which this mirrors), so streamed
// Audiobookshelf playback goes through the native-tts plugin's continuous
// playout_control surface in the app process instead.
//
// Unlike NativeNarrationPlayer, there is no blob staging: load() hands the
// plugin the remote track URL (with its `?token=` query) directly as the
// "path" argument, and AVPlayer streams it over HTTP.

import { addPluginListener, invoke, PluginListener } from '@tauri-apps/api/core';
import type { AudiobookClock, AudiobookClockEvent } from './AudiobookClock';

interface PlayoutPosition {
  session: number;
  index: number;
  positionMs: number;
  playing: boolean;
  // The item the playlist ended on, once nothing is current.
  endedIndex?: number;
  // The item that failed, once nothing is current (iOS).
  failedIndex?: number;
  // It failed because it can't be decoded (iOS).
  undecodable?: boolean;
  // The bytes that have come in for the item, while it waits for data (iOS).
  receivedBytes?: number;
}

interface PlayoutEvent {
  type: string;
  session: number;
  index?: number;
  positionMs?: number;
  // Why, for an 'error' (Android, Linux).
  message?: string;
}

// How the Android and Linux players start the message of an error in the file
// itself (NativeTTSPlugin.kt, linux/mod.rs), rather than one in reading it or
// in the sound output.
const UNDECODABLE = 'Undecodable audio';

// Matches NativeNarrationPlayer: the JS clock is extrapolated between polls,
// so this only corrects drift and does not need to run at boundary-check rate.
const POLL_INTERVAL_MS = 250;

// A stream that waits for data while none comes in for this many polls (20 s)
// has dropped (#9437). Counted in polls, not by the clock on the wall, which
// runs on while the WebView is suspended.
const STALL_POLLS = 80;

export class NativeAudiobookClock implements AudiobookClock {
  readonly nativePlayout = true;
  undecodable = false;
  // The player plays on into the tracks set after the current one (iOS).
  readonly queuesNext: boolean;
  // Gets the file to play for a URL, where the player can't stream it (Linux).
  readonly #getFile: ((url: string, signal: AbortSignal) => Promise<string>) | undefined;
  #abort: AbortController | null = null;
  onStall?: () => void;
  #nativeSession: Promise<number> | null = null;
  #resolvedSession: number | null = null;
  #listener: PluginListener | null = null;
  #listenerStarted = false;
  #rate = 1;
  #userPaused = true;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #cache = { mediaSec: 0, playing: false, at: 0 };
  // Android's media service resumed the player itself (#8141): the audio may
  // have played on while this page was frozen.
  #nativeResumed = false;
  // The native playlist since the last load: the track playing, its index
  // (the loaded one is 0), and the tracks set to follow it.
  #url: string | null = null;
  #index = 0;
  #next: string[] = [];
  // Counts loads, so a position read that overlapped one is dropped: it may
  // describe the track the load replaced.
  #loads = 0;
  #ended = false;
  #failed = false;
  // What the last poll read of a stream waiting for data, and how many polls in
  // a row read the same.
  #waitingAt: string | null = null;
  #stillPolls = 0;
  #stalled = false;
  #endedListeners = new Set<() => void>();
  #errorListeners = new Set<() => void>();
  #timeupdateListeners = new Set<() => void>();
  #advanceListeners = new Set<() => void>();

  constructor({
    queuesNext = false,
    getFile,
  }: {
    queuesNext?: boolean;
    getFile?: (url: string, signal: AbortSignal) => Promise<string>;
  } = {}) {
    this.queuesNext = queuesNext;
    this.#getFile = getFile;
  }

  get paused(): boolean {
    return this.#userPaused || !this.#cache.playing;
  }

  // Extrapolated media time between native polls (AVPlayer item time).
  get currentTime(): number {
    const elapsed = this.#cache.playing
      ? ((performance.now() - this.#cache.at) / 1000) * this.#rate
      : 0;
    return this.#cache.mediaSec + elapsed;
  }

  set currentTime(seconds: number) {
    void this.seek(seconds);
  }

  get playbackRate(): number {
    return this.#rate;
  }

  set playbackRate(rate: number) {
    void this.setRate(rate);
  }

  addEventListener(type: AudiobookClockEvent, fn: () => void): void {
    this.#listeners(type).add(fn);
  }

  removeEventListener(type: AudiobookClockEvent, fn: () => void): void {
    this.#listeners(type).delete(fn);
  }

  #listeners(type: AudiobookClockEvent): Set<() => void> {
    if (type === 'ended') return this.#endedListeners;
    if (type === 'error') return this.#errorListeners;
    if (type === 'advance') return this.#advanceListeners;
    return this.#timeupdateListeners;
  }

  // Resolves once the plugin has accepted the load (mirrors
  // NativeNarrationPlayer), not once AVPlayer has buffered enough to play, so
  // AudiobookController's "load resolved => seekable" assumption never blocks
  // on network buffering.
  //
  // Single error signaling: an invoke rejection here (bad args, malformed
  // remote URL) only rejects this promise. The native side never gets far
  // enough to emit an async playout_events 'error' for a load it rejected
  // outright, so a failure is never surfaced both by rejecting load() and by
  // firing the 'error' listeners for the same event. A load the plugin does
  // accept can still fail later (bad host, 404, decode failure) - that
  // surfaces exclusively through the async 'error' native event in
  // #onNativeEvent (on iOS, the position read it starts), once load() has
  // already resolved.
  async load(url: string, startAt: number): Promise<void> {
    const loads = ++this.#loads;
    this.#abort?.abort();
    const { signal } = (this.#abort = new AbortController());
    this.#ended = false;
    this.#failed = false;
    this.undecodable = false;
    let path = url;
    if (this.#getFile) {
      // This can take minutes: silence the track before it, whose end a poll
      // would report again, and read the new position meanwhile.
      this.#stopPolling();
      this.#cache = { mediaSec: Math.max(0, startAt), playing: false, at: performance.now() };
    }
    // Told to load the file it holds, the player only seeks in it, and goes on
    // waiting on a connection that hangs. A new session opens the file afresh.
    if (this.#stalled) {
      this.#stalled = false;
      this.#nativeSession = null;
    }
    await this.#ensureReady();
    // A newer load may have reached the player already.
    if (signal.aborted) return;
    if (this.#getFile) {
      await invoke('plugin:native-tts|playout_control', { payload: { action: 'abort' } });
      if (signal.aborted) return;
      try {
        path = await this.#getFile(url, signal);
      } catch (error) {
        if (loads !== this.#loads) return;
        throw error;
      }
      // Destroyed meanwhile: another book may have the player.
      if (loads !== this.#loads) return;
    }
    const positionMs = Math.max(0, startAt) * 1000;
    await invoke('plugin:native-tts|playout_control', {
      payload: { action: 'load', path, positionMs },
    }).catch((err) => {
      if (loads === this.#loads) this.undecodable = String(err).includes(UNDECODABLE);
      throw err;
    });
    // #rate is the authoritative value: a setRate() call before this load()
    // (e.g. page.tsx carrying a previous episode's rate onto a freshly
    // claimed, not-yet-started controller - see openAudiobook.ts) landed
    // before #ensureReady() ever established the native session, so its own
    // invoke was skipped and only this mirror updated. Replay it now that
    // the session exists, mirroring how HtmlAudioClock.load() re-applies
    // its rate across a src reset. Sent at 1x too: the native player keeps
    // its rate across sessions (Edge TTS relies on it), so an audiobook opened
    // after Read Aloud at 1.2x would otherwise play at 1.2x.
    await invoke('plugin:native-tts|playout_control', {
      payload: { action: 'set-rate', rate: this.#rate },
    });
    // A newer load took over meanwhile.
    if (loads !== this.#loads) return;
    this.#loads++;
    this.#url = url;
    this.#index = 0;
    this.#next = [];
    this.#cache = {
      mediaSec: Math.max(0, startAt),
      playing: !this.#userPaused,
      at: performance.now(),
    };
  }

  // Set for the track JS last knew of: the player may have moved on, and then
  // keeps the tracks it held, which still follow it.
  async setNext(urls: string[]): Promise<void> {
    if (!this.queuesNext || !this.#url) return;
    if (urls.length === this.#next.length && urls.every((url, i) => url === this.#next[i])) return;
    const loads = this.#loads;
    const index = this.#index;
    const res = await invoke<{ armed?: boolean }>('plugin:native-tts|playout_control', {
      payload: { action: 'set-next', path: this.#url, paths: urls },
    });
    if (!res?.armed || loads !== this.#loads) return;
    // The player may have moved into some of them while this was on its way.
    const moved = this.#index - index;
    if (moved > 0) this.#url = urls[moved - 1] ?? this.#url;
    this.#next = urls.slice(moved);
  }

  async seek(seconds: number): Promise<void> {
    if (!this.#nativeSession) return;
    // Before any await: the controller reads the time back right after
    // setting it, and a paused clock has no poll to catch up later (#8958).
    this.#cache = {
      mediaSec: Math.max(0, seconds),
      playing: this.#cache.playing,
      at: performance.now(),
    };
    this.#waitingAt = null;
    await this.#nativeSession;
    await invoke('plugin:native-tts|playout_control', {
      payload: { action: 'seek', positionMs: Math.max(0, seconds) * 1000 },
    });
  }

  async play(): Promise<void> {
    this.#userPaused = false;
    await this.#ensureReady();
    // Paused meanwhile: its own command has gone out already.
    if (this.#userPaused) return;
    await invoke('plugin:native-tts|playout_control', { payload: { action: 'resume' } });
    if (this.#userPaused) return;
    this.#cache.playing = true;
    this.#cache.at = performance.now();
    if (this.#nativeResumed) {
      this.#nativeResumed = false;
      await this.#poll();
    }
    this.#startPolling();
  }

  pause(): void {
    const mediaSec = this.currentTime;
    this.#userPaused = true;
    this.#cache = { mediaSec, playing: false, at: performance.now() };
    this.#stopPolling();
    void invoke('plugin:native-tts|playout_control', { payload: { action: 'pause' } }).catch(
      () => {},
    );
  }

  async setRate(rate: number): Promise<void> {
    this.#rate = rate;
    if (!this.#nativeSession) return;
    await invoke('plugin:native-tts|playout_control', {
      payload: { action: 'set-rate', rate },
    });
  }

  destroy(): void {
    this.#loads++;
    this.#abort?.abort();
    this.pause();
    this.#nativeSession = null;
    this.#resolvedSession = null;
    void invoke('plugin:native-tts|playout_control', { payload: { action: 'abort' } }).catch(
      () => {},
    );
    if (this.#listener) {
      const listener = this.#listener;
      this.#listener = null;
      this.#listenerStarted = false;
      void Promise.resolve(listener.unregister()).catch(() => {});
    }
  }

  async #ensureReady(): Promise<void> {
    await this.#ensureListener();
    // Await an in-flight start-session too: returning early would let a
    // concurrent load/seek invoke race ahead of the session it belongs to.
    if (this.#nativeSession) {
      await this.#nativeSession;
      return;
    }
    this.#nativeSession = invoke<{ session: number }>('plugin:native-tts|playout_control', {
      payload: { action: 'start-session' },
    }).then((res) => {
      this.#resolvedSession = res.session;
      return res.session;
    });
    await this.#nativeSession;
  }

  async #ensureListener(): Promise<void> {
    if (this.#listenerStarted) return;
    this.#listenerStarted = true;
    try {
      this.#listener = await addPluginListener('native-tts', 'playout_events', (event: unknown) =>
        this.#onNativeEvent(event as PlayoutEvent),
      );
    } catch (err) {
      this.#listenerStarted = false;
      throw err;
    }
  }

  #onNativeEvent(event: PlayoutEvent): void {
    if (this.#resolvedSession !== null && event.session !== this.#resolvedSession) return;
    if (event.type === 'ended' || event.type === 'item-ended') {
      // A late event can belong to a track a load has replaced since: go by
      // where the player is.
      void this.#sync().catch(() => {});
    } else if (event.type === 'error') {
      // The item failed to load or play after load() already resolved
      // (see load()'s doc).
      this.#cache.playing = false;
      // iOS goes by where the player is, as for 'ended': it may have failed on
      // a track it played on into, and a load may have replaced it since.
      if (this.queuesNext) void this.#sync().catch(() => {});
      else {
        this.undecodable = !!event.message?.startsWith(UNDECODABLE);
        for (const fn of [...this.#errorListeners]) fn();
      }
    } else if (event.type === 'paused' && event.positionMs !== undefined) {
      // Android's media service, or iOS losing its headphones (#9367), paused
      // the player itself, maybe while this page was frozen (#8141), and the
      // Pause it relayed comes next: stop the clock where the audio stopped,
      // not at the frozen time on top of the last poll.
      this.#cache = { mediaSec: event.positionMs / 1000, playing: false, at: performance.now() };
      // It may have played on into this track meanwhile (iOS).
      this.#advanceTo(event.index ?? 0);
    } else if (event.type === 'resumed') {
      // The same for a resume: play() reads where the audio has got to.
      this.#nativeResumed = true;
    }
  }

  #startPolling(): void {
    this.#stopPolling();
    this.#waitingAt = null;
    this.#stillPolls = 0;
    this.#pollTimer = setInterval(() => {
      void this.#poll();
    }, POLL_INTERVAL_MS);
  }

  #stopPolling(): void {
    if (this.#pollTimer !== null) {
      clearInterval(this.#pollTimer);
      this.#pollTimer = null;
    }
  }

  async #poll(): Promise<void> {
    if (this.#userPaused) return;
    try {
      await this.#sync();
    } catch {
      // Transient invoke failures must not kill the poll loop.
    }
  }

  #advanceTo(index: number): void {
    while (this.#index < index) {
      const [url, ...next] = this.#next;
      if (!url) break;
      this.#index++;
      this.#url = url;
      this.#next = next;
      for (const fn of [...this.#advanceListeners]) fn();
    }
  }

  // Read where the native player really is. Events sent while the WebView
  // was suspended can arrive late or not at all, so this is what catches up
  // on the tracks it played on into and the end it reached.
  async #sync(): Promise<void> {
    if (this.#resolvedSession === null) return;
    const loads = this.#loads;
    const pos = await invoke<PlayoutPosition>('plugin:native-tts|playout_position');
    if (pos.session !== this.#resolvedSession || loads !== this.#loads) return;
    const ended = pos.index < 0 && pos.endedIndex !== undefined;
    const failed = pos.index < 0 && pos.failedIndex !== undefined;
    // Take the position a track failed at, also one it played on into: this page
    // may have slept since the last poll. The current track reads 0 if it never
    // opened, and then the position it was sent to holds.
    const failedAt = failed && ((pos.failedIndex ?? -1) > this.#index || pos.positionMs > 0);
    if (pos.index >= 0 || ended || failedAt) {
      this.#cache = {
        mediaSec: pos.positionMs / 1000,
        playing: pos.playing && !this.#userPaused,
        at: performance.now(),
      };
    } else {
      // No current item (it failed): freeze the extrapolated clock on the
      // last known position rather than letting it run away.
      this.#cache.playing = false;
    }
    const reached = pos.index >= 0 ? pos.index : (pos.endedIndex ?? pos.failedIndex ?? -1);
    this.#advanceTo(reached);
    if (failed && !this.#failed) {
      // Once, whether the event or a poll saw it first (iOS).
      this.#failed = true;
      this.undecodable = pos.undecodable === true;
      for (const fn of [...this.#errorListeners]) fn();
      return;
    }
    if (ended && !this.#ended) {
      this.#ended = true;
      for (const fn of [...this.#endedListeners]) fn();
      // A listener loaded the next track: this time is the old one's.
      if (loads !== this.#loads) return;
    }
    for (const fn of [...this.#timeupdateListeners]) fn();
    this.#checkForStall(pos);
  }

  #checkForStall({ index, positionMs, receivedBytes }: PlayoutPosition): void {
    if (this.#userPaused) return;
    const at = receivedBytes === undefined ? null : [index, positionMs, receivedBytes].join();
    this.#stillPolls = at !== null && at === this.#waitingAt ? this.#stillPolls + 1 : 0;
    this.#waitingAt = at;
    if (this.#stillPolls < STALL_POLLS) return;
    this.#stillPolls = 0;
    this.#stalled = true;
    this.onStall?.();
  }
}
