// Continuous long-file playout for Media Overlay on mobile and Linux Tauri.
//
// Edge TTS already plays through an in-process AVPlayer (NativeAudioPlayer)
// because WebKit HTMLMediaElement / WebAudio cannot own the app's non-mixable
// playback session. Android uses the same interface so local audiobooks stream
// through ExoPlayer rather than being copied into a WebView Blob. This player
// stages container blobs to a temp file, while paired audiobooks can hand the
// native player their existing path directly.

import { addPluginListener, invoke, PluginListener } from '@tauri-apps/api/core';
import { appCacheDir, join } from '@tauri-apps/api/path';
import { BaseDirectory, remove, writeFile, type WriteFileOptions } from '@tauri-apps/plugin-fs';
import type { BookMediaSource } from '@/libs/document';
import type { AppService } from '@/types/system';

export interface NativeNarrationSource {
  loadBlob: (href: string) => Promise<Blob>;
  getMediaSource?: (href: string, type: string) => Promise<BookMediaSource | null>;
  resolvePath?: (href: string) => Promise<string | null>;
}

interface PlayoutPosition {
  session: number;
  index: number;
  positionMs: number;
  playing: boolean;
  // The item the playlist ended on, once nothing is current.
  endedIndex?: number;
}

type FileSource =
  | { start: number; end: number; contentType: string }
  | { entry: string; contentType: string };

interface NativeLoop {
  href: string;
  begin: number;
  end: number;
}

interface PlayoutEvent {
  type: string;
  session: number;
  index?: number;
  positionMs?: number;
}

// Matches NativeAudioPlayer: the JS clock is extrapolated between polls, so
// this only corrects drift and does not need to run at the boundary-check rate.
const POLL_INTERVAL_MS = 250;

const hashHref = (href: string): string => {
  let h = 0;
  for (let i = 0; i < href.length; i++) h = (Math.imul(31, h) + href.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
};

const fileExtension = (href: string): string => {
  const ext = href.split('.').pop()?.toLowerCase() ?? '';
  return /^[a-z0-9]{2,5}$/.test(ext) ? ext : 'mp3';
};

export class NativeNarrationPlayer {
  readonly supportsStreaming: boolean;
  readonly queuesNext: boolean;
  readonly cancelsPendingLoads: boolean;
  // Android repeats an A-B span itself (see setLoop).
  readonly loopsNatively: boolean;
  // On iOS a load drops every file queued, even one after the file loaded.
  readonly #loadDropsQueue: boolean;

  constructor(appService?: AppService | null) {
    this.supportsStreaming = !appService?.isLinuxApp;
    this.queuesNext = !!(appService?.isAndroidApp || appService?.isIOSApp);
    this.cancelsPendingLoads = !!appService?.isLinuxApp;
    this.loopsNatively = !!appService?.isAndroidApp;
    this.#loadDropsQueue = !!appService?.isIOSApp;
  }

  static isSupported(appService?: AppService | null): boolean {
    return !!(appService?.isAndroidApp || appService?.isIOSApp || appService?.isLinuxApp);
  }

  #nativeSession: Promise<number> | null = null;
  #resolvedSession: number | null = null;
  #listener: PluginListener | null = null;
  #listenerStarted = false;
  #href: string | null = null;
  // The native playlist by index, as hrefs: the loaded file and any queued
  // after it. #nativeIndex is the item the native player is on. It follows
  // the plugin's rules, which depend only on the order of loads and queues
  // (never on when a file happens to roll over), so the two cannot drift.
  #playlist: string[] = [];
  #nativeIndex = -1;
  // The item index the last position read reported.
  #seenIndex = -1;
  // Counts loads, so a position read that overlapped one is dropped: it may
  // describe the playlist the load replaced.
  #loads = 0;
  #positionRequest = 0;
  #latestPosition: { request: number; position: PlayoutPosition } | null = null;
  // Staged copies of book audio this player wrote, by href.
  #staged = new Map<string, string>();
  // Writes in flight, by href. Streaming a chapter takes long enough for a
  // load to overtake its queued preload; a second write would truncate the
  // file under the first, and the first would hand the player a partial one.
  #staging = new Map<string, Promise<string>>();
  #rate = 1;
  #userPaused = true;
  #ended = false;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #cache = { mediaSec: 0, playing: false, at: 0 };
  // Android's media service resumed the player itself (#8141): the audio may
  // have played on while this page was frozen.
  #nativeResumed = false;
  #endedListeners = new Set<() => void>();
  #errorListeners = new Set<() => void>();
  #loopListeners = new Set<() => void>();
  // The A-B span the native player repeats, on the file `href`, once it has
  // confirmed it; and how many times it has jumped back to the span's start.
  #loop: NativeLoop | null = null;
  #loopRequest: NativeLoop | null = null;
  #loopCount = 0;
  // What each href was handed to the plugin as, which is how the plugin names
  // its playlist items: set-loop names the file its span belongs to with it.
  #nativeFiles = new Map<string, { path: string; start?: number; end?: number }>();

  // The file the native player is on: the one loaded, or the queued one it
  // rolled into by itself.
  get href(): string | null {
    return this.#href;
  }

  get ended(): boolean {
    return this.#ended;
  }

  // Whether `href` is loaded or queued.
  has(href: string): boolean {
    return this.#playlist.includes(href);
  }

  // Whether the native player has already played `href` out and moved on to a
  // file queued after it.
  playedPast(href: string): boolean {
    const index = this.#playlist.indexOf(href);
    return index >= 0 && index < this.#nativeIndex;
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

  addEventListener(type: 'ended' | 'error' | 'timeupdate' | 'loop', fn: () => void): void {
    if (type === 'ended') this.#endedListeners.add(fn);
    else if (type === 'error') this.#errorListeners.add(fn);
    else if (type === 'loop') this.#loopListeners.add(fn);
    // 'timeupdate' is unused: MediaOverlayClient polls currentTime on an interval.
  }

  removeEventListener(type: 'ended' | 'error' | 'timeupdate' | 'loop', fn: () => void): void {
    if (type === 'ended') this.#endedListeners.delete(fn);
    else if (type === 'error') this.#errorListeners.delete(fn);
    else if (type === 'loop') this.#loopListeners.delete(fn);
  }

  // The A-B span being repeated natively on the file now playing, if any.
  get loop(): NativeLoop | null {
    return this.#loop && this.#loop.href === this.#href ? this.#loop : null;
  }

  get loopCount(): number {
    return this.#loopCount;
  }

  // Repeat [begin, end) seconds of the file now playing, or stop repeating.
  // The WebView's timers are throttled to about once a minute after the screen
  // has been off a few minutes, which made the JS check for the end of B fire
  // far too late: playback read on past B. The native player jumps back to A
  // on its own and reports each jump with a 'loop' event.
  async setLoop(loop: { begin: number; end: number } | null): Promise<void> {
    if (!this.loopsNatively) return;
    const want = loop && this.#href ? { href: this.#href, ...loop } : null;
    const current = this.#loopRequest;
    if (
      want === current ||
      (want &&
        current &&
        want.href === current.href &&
        want.begin === current.begin &&
        want.end === current.end)
    ) {
      return;
    }
    if (!this.#nativeSession) {
      // Nothing to send it to: no request is outstanding, so the next call
      // for the same span still goes through.
      this.#loop = null;
      this.#loopRequest = null;
      return;
    }
    const file = want ? this.#nativeFiles.get(want.href) : undefined;
    if (want && !file) {
      this.#loop = null;
      this.#loopRequest = null;
      return;
    }
    this.#loopRequest = want;
    try {
      await this.#nativeSession;
      if (!want) {
        // The confirmed span stays until Android has dropped it: a failed
        // clear leaves it repeating there.
        await invoke('plugin:native-tts|playout_control', { payload: { action: 'clear-loop' } });
        if (this.#loopRequest === want) this.#loop = null;
        return;
      }
      // The plugin arms the span only if this file is still the one playing:
      // playback may have rolled into the next file since `want` was taken.
      const res = await invoke<{ armed?: boolean }>('plugin:native-tts|playout_control', {
        payload: {
          action: 'set-loop',
          ...file,
          loopStartMs: want.begin * 1000,
          loopEndMs: want.end * 1000,
        },
      });
      if (this.#loopRequest === want) {
        this.#loop = res?.armed ? want : null;
        // Not armed: send it again once the file is playing.
        if (!res?.armed) this.#loopRequest = null;
      }
    } catch (e) {
      // Back to what Android is known to hold, so the next call retries.
      if (this.#loopRequest === want) this.#loopRequest = this.#loop;
      throw e;
    }
  }

  #rememberNativeFile(href: string, path: string, bytes?: FileSource): void {
    this.#nativeFiles.set(
      href,
      bytes && 'start' in bytes ? { path, start: bytes.start, end: bytes.end } : { path },
    );
  }

  #forgetLoop(): void {
    // The native side drops the span with its playlist.
    this.#loop = null;
    this.#loopRequest = null;
  }

  async ensureReady(): Promise<void> {
    await this.#ensureListener();
    // Await an in-flight start-session too: returning early would let a
    // concurrent load/resume invoke race ahead of the session it belongs to.
    if (this.#nativeSession) {
      await this.#nativeSession;
      return;
    }
    this.#ended = false;
    this.#forgetLoop();
    // A new session starts with an empty native playlist.
    this.#playlist = [];
    this.#nativeIndex = -1;
    const session = invoke<{ session: number }>('plugin:native-tts|playout_control', {
      payload: { action: 'start-session' },
    }).then((res) => {
      if (this.#nativeSession === session) this.#resolvedSession = res.session;
      return res.session;
    });
    this.#nativeSession = session;
    await session;
  }

  // Forget the native session id after another engine (Edge) aborted the shared
  // AVPlayer. Keeps the staged chapter file so the next load() is cheap.
  invalidateSession(abort = this.cancelsPendingLoads): void {
    if (abort) this.#forgetLoop();
    this.#userPaused = true;
    this.#cache.playing = false;
    this.#href = null;
    this.#nativeSession = null;
    this.#resolvedSession = null;
    this.#ended = false;
    this.#stopPolling();
    void invoke('plugin:native-tts|playout_control', {
      payload: { action: abort ? 'abort' : 'pause' },
    }).catch(() => {});
  }

  // Resolve sources here so callers do not need to know which native backend
  // accepts streams, stages blobs, or requires a file in place.
  async loadSource(
    href: string,
    source: NativeNarrationSource,
    contentType: string,
    after: string | null = null,
    signal?: AbortSignal,
  ): Promise<boolean> {
    // Preserve the seekable browser path for MP3, Ogg and WebM. The Rust
    // decoder has no WebM.
    if (!this.supportsStreaming && /\.(mp3|ogg|oga|opus|webm)$/i.test(href)) return false;
    const path = await source.resolvePath?.(href).catch(() => null);
    signal?.throwIfAborted();
    if (path && (this.supportsStreaming || path.startsWith('/'))) {
      return await this.#placed(
        after !== null
          ? this.queuePath(href, path, after)
          : this.loadPath(href, path, 0, undefined, signal),
      );
    }
    const resolving = source.getMediaSource?.(href, contentType);
    // Direct-file backends must surface errors without extracting a recording.
    const media = await (this.supportsStreaming ? resolving?.catch(() => null) : resolving);
    signal?.throwIfAborted();
    if (media && 'path' in media && (this.supportsStreaming || media.path.startsWith('/'))) {
      const bytes = {
        ...('entry' in media ? { entry: media.entry } : { start: media.start, end: media.end }),
        contentType,
      };
      const placing =
        after !== null
          ? this.queuePath(href, media.path, after, bytes)
          : this.loadPath(href, media.path, 0, bytes, signal);
      if (!this.supportsStreaming) return await this.#placed(placing);
      if (
        await placing.then(
          () => true,
          () => false,
        )
      )
        return true;
    }
    if (!this.supportsStreaming) return false;
    const loaded = await source.loadBlob(href);
    const blob = loaded.type ? loaded : new Blob([loaded], { type: contentType });
    await (after !== null ? this.queue(href, blob, after) : this.load(href, blob, 0));
    return true;
  }

  // An .mp4 or .m4a does not say which codec it holds (#7560). A file the Linux
  // decoder refuses for that is declined, for the web view to play; any other
  // failure still surfaces.
  async #placed(placing: Promise<void>): Promise<boolean> {
    try {
      await placing;
      return true;
    } catch (error) {
      if (!this.supportsStreaming && String(error).includes('no supported audio track')) {
        return false;
      }
      throw error;
    }
  }

  // Stage the chapter blob once per href, then load (or seek) on the native
  // player. Large MO files stay on disk — never base64 through the plugin.
  async load(href: string, blob: Blob, startSec = 0): Promise<void> {
    await this.ensureReady();
    const path = await this.#stageBlob(href, blob);
    await this.#loadResolvedPath(href, path, startSec);
  }

  // Queue a file to play after `after`, the file now playing, without JS
  // (Android and iOS): the WebView can be suspended under screen lock while
  // the native player runs.
  async queue(href: string, blob: Blob, after: string): Promise<void> {
    if (this.#playlist.includes(href)) return;
    await this.ensureReady();
    const path = await this.#stageBlob(href, blob);
    await this.#queueResolvedPath(href, path, after);
  }

  async queuePath(href: string, path: string, after: string, bytes?: FileSource): Promise<void> {
    if (this.#playlist.includes(href)) return;
    await this.ensureReady();
    await this.#queueResolvedPath(href, path, after, bytes);
  }

  async #queueResolvedPath(
    href: string,
    path: string,
    after: string,
    bytes?: FileSource,
  ): Promise<void> {
    // Checked with nothing awaited before the command: another file loaded
    // while this one resolved means it no longer follows what is playing.
    if (this.#href !== after || this.#playlist.includes(href)) return;
    this.#rememberNativeFile(href, path, bytes);
    await invoke('plugin:native-tts|playout_control', {
      payload: { action: 'queue', path, ...bytes },
    });
    if (this.#playlist.includes(href)) return;
    // The plugin keeps only the file this one follows.
    this.#playlist = [...this.#playlist.slice(-1), href];
    this.#nativeIndex = 0;
    await this.#pruneStaged();
  }

  // Take back whatever is queued after the file playing (iOS only).
  async withdrawQueued(): Promise<void> {
    const index = this.#nativeIndex;
    const file = this.#nativeFiles.get(this.#playlist[index] ?? '');
    if (!this.#loadDropsQueue || !file || index === this.#playlist.length - 1) return;
    const loads = this.#loads;
    const res = await invoke<{ armed?: boolean }>('plugin:native-tts|playout_control', {
      payload: { action: 'set-next', ...file, paths: [] },
    });
    // Not if the player had already moved on into it.
    if (!res?.armed || loads !== this.#loads) return;
    this.#playlist = this.#playlist.slice(0, index + 1);
    await this.#pruneStaged();
  }

  // Paired audiobooks already live as ordinary files under Books/<hash>.
  // Hand AVPlayer that path directly: copying a multi-hour M4B through a Blob
  // and a second temp file would double I/O and briefly hold the whole book in
  // memory. The caller owns the path, so release() must never delete it.
  // `bytes` identifies a stored entry's range [start, end), or a compressed
  // entry's raw ZIP name on Linux. The contentType names the audio rather
  // than the book's container.
  async loadPath(
    href: string,
    path: string,
    startSec = 0,
    bytes?: FileSource,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.ensureReady();
    signal?.throwIfAborted();
    // Record the path only once the player took it, so a failed load leaves
    // load() free to stage a copy of the same href.
    await this.#loadResolvedPath(href, path, startSec, bytes, signal);
  }

  async #loadResolvedPath(
    href: string,
    path: string,
    startSec: number,
    bytes?: FileSource,
    signal?: AbortSignal,
  ): Promise<void> {
    this.#href = href;
    this.#ended = false;
    this.#loads++;
    this.#rememberNativeFile(href, path, bytes);
    await invoke('plugin:native-tts|playout_control', {
      payload: {
        action: 'load',
        path,
        positionMs: startSec * 1000,
        ...bytes,
      },
    });
    signal?.throwIfAborted();
    // A file already in the playlist is jumped to and the ones before it are
    // dropped; anything else replaces the playlist, as every load does on iOS.
    const index = this.#loadDropsQueue ? -1 : this.#playlist.indexOf(href);
    this.#playlist = index >= 0 ? this.#playlist.slice(index) : [href];
    this.#nativeIndex = 0;
    this.#seenIndex = 0;
    this.#loads++;
    await this.#pruneStaged();
    this.#cache = {
      mediaSec: startSec,
      playing: !this.#userPaused,
      at: performance.now(),
    };
  }

  async seek(seconds: number): Promise<void> {
    if (!this.#nativeSession) return;
    await this.#nativeSession;
    this.#ended = false;
    this.#cache = {
      mediaSec: Math.max(0, seconds),
      playing: this.#cache.playing,
      at: performance.now(),
    };
    await invoke('plugin:native-tts|playout_control', {
      payload: { action: 'seek', positionMs: Math.max(0, seconds) * 1000 },
    });
  }

  async play(): Promise<void> {
    this.#userPaused = false;
    this.#ended = false;
    await this.ensureReady();
    await invoke('plugin:native-tts|playout_control', { payload: { action: 'resume' } });
    this.#cache.playing = true;
    this.#cache.at = performance.now();
    if (this.#nativeResumed) {
      this.#nativeResumed = false;
      await this.sync().catch(() => null);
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

  async release(): Promise<void> {
    this.#forgetLoop();
    this.pause();
    this.#href = null;
    this.#stopPolling();
    this.#playlist = [];
    this.#nativeIndex = -1;
    this.#nativeSession = null;
    this.#resolvedSession = null;
    await invoke('plugin:native-tts|playout_control', { payload: { action: 'abort' } }).catch(
      () => {},
    );
    await this.#pruneStaged();
  }

  async shutdown(): Promise<void> {
    await this.release();
    if (this.#listener) {
      const listener = this.#listener;
      this.#listener = null;
      this.#listenerStarted = false;
      await Promise.resolve(listener.unregister()).catch(() => {});
    }
  }

  async #stageBlob(href: string, blob: Blob): Promise<string> {
    // Only copies this player wrote; a path from loadPath() is the caller's
    // file (possibly the whole book) and is never staged or removed.
    const staged = this.#staged.get(href);
    if (staged) return staged;
    let staging = this.#staging.get(href);
    if (!staging) {
      staging = this.#writeStaged(href, blob).finally(() => this.#staging.delete(href));
      this.#staging.set(href, staging);
    }
    return staging;
  }

  async #writeStaged(href: string, blob: Blob): Promise<string> {
    const name = `mo-narration-${hashHref(href)}.${fileExtension(href)}`;
    // Streamed: Android's IPC sends bytes as JSON, so one write of a 67 MB
    // chapter took gigabytes and Android killed the WebView, and the app with
    // it. Truncated: writing a stream opens the file, and a shorter recording
    // would keep the end of one staged earlier under the same name.
    // App cache, not Temp: older Android versions resolve Temp to the
    // unwritable /data/local/tmp.
    await writeFile(name, blob.stream(), {
      baseDir: BaseDirectory.AppCache,
      truncate: true,
    } as WriteFileOptions);
    const path = await join(await appCacheDir(), name);
    this.#staged.set(href, path);
    return path;
  }

  // Remove staged copies that are no longer in the native playlist.
  async #pruneStaged(): Promise<void> {
    const keep = new Set(this.#playlist);
    for (const [href, path] of [...this.#staged]) {
      if (keep.has(href)) continue;
      this.#staged.delete(href);
      await remove(path).catch(() => undefined);
    }
  }

  // The native player rolled from the file JS was waiting on into the queued
  // one. Whatever waits on the old file's clips is done with it.
  #rollTo(index: number): void {
    this.#nativeIndex = index;
    this.#href = this.#playlist[index] ?? null;
    for (const fn of [...this.#endedListeners]) fn();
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
    if (event.type === 'ended') {
      // A late event can belong to a file played before the one loaded since:
      // end only if the player is still at an end.
      void this.sync()
        .then((pos) => {
          if (pos && pos.index < 0) this.#finishEnded();
        })
        .catch(() => undefined);
    } else if (event.type === 'item-ended') {
      // Indices restart whenever a queue drops played files, so a late event
      // can name an item of the new playlist. Confirm with the position.
      void this.sync().catch(() => undefined);
    } else if (event.type === 'error') {
      // The item failed to load or play. Nothing will ever move the clock, so
      // this is the only thing that can unstick a waiting speak().
      this.#ended = true;
      this.#cache.playing = false;
      for (const fn of [...this.#errorListeners]) fn();
    } else if (event.type === 'loop') {
      // Back at A: the clock restarts there, and whatever waits on B's end
      // learns the span came round without having to catch the moment itself.
      const loop = this.#loop;
      if (!loop) return;
      this.#loopCount++;
      this.#ended = false;
      this.#cache = { mediaSec: loop.begin, playing: !this.#userPaused, at: performance.now() };
      for (const fn of [...this.#loopListeners]) fn();
    } else if (event.type === 'chunk-start') {
      this.#ended = false;
      this.#cache.playing = !this.#userPaused;
      this.#cache.at = performance.now();
    } else if (event.type === 'paused') {
      // Android's media service paused the player itself, maybe while this
      // page was frozen (#8141), and the Pause it relayed comes next: stop
      // the clock where the audio stopped, not at the frozen time on top of
      // the last poll. A file the player went on to meanwhile is read back.
      if (event.index === this.#nativeIndex && event.positionMs !== undefined) {
        this.#cache = { mediaSec: event.positionMs / 1000, playing: false, at: performance.now() };
      } else {
        void this.sync().catch(() => undefined);
      }
    } else if (event.type === 'resumed') {
      // The same for a resume: play() reads where the audio has got to.
      this.#nativeResumed = true;
    }
  }

  #finishEnded(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#cache.playing = false;
    for (const fn of [...this.#endedListeners]) fn();
  }

  #startPolling(): void {
    this.#stopPolling();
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
    if (this.#resolvedSession === null || this.#ended || this.#userPaused) return;
    try {
      await this.sync();
    } catch {
      // Transient invoke failures must not kill the poll loop.
    }
  }

  // Read where the native player really is. Events sent while the WebView was
  // suspended can arrive late or not at all, so this is what reconciles a
  // rollover or an end of file it missed.
  // Returns the latest applied position, or null if the session or playlist
  // changed during the read or the reported item is no longer valid.
  async sync(): Promise<PlayoutPosition | null> {
    if (this.#resolvedSession === null) return null;
    const loads = this.#loads;
    const playlist = this.#playlist;
    const request = ++this.#positionRequest;
    const pos = await invoke<PlayoutPosition>('plugin:native-tts|playout_position');
    if (
      pos.session !== this.#resolvedSession ||
      loads !== this.#loads ||
      playlist !== this.#playlist
    ) {
      return null;
    }
    // An overlapping poll already applied a newer reading for this playlist.
    // Keep that reading available to callers without rewriting the clock.
    if (this.#latestPosition && request < this.#latestPosition.request) {
      return this.#latestPosition.position;
    }
    const reached = pos.index >= 0 ? pos.index : (pos.endedIndex ?? -1);
    if (
      reached >= 0 &&
      (reached < this.#nativeIndex || (playlist.length > 0 && reached >= playlist.length))
    ) {
      return null;
    }
    this.#latestPosition = { request, position: pos };
    const seenIndex = this.#seenIndex;
    this.#seenIndex = pos.index;
    // Where the player is, or the item it ended on: either may be past the
    // file JS last knew of.
    if (reached > this.#nativeIndex && reached < this.#playlist.length) {
      this.#rollTo(reached);
    }
    if (pos.index >= 0) {
      this.#cache = {
        mediaSec: pos.positionMs / 1000,
        playing: pos.playing && !this.#userPaused,
        at: performance.now(),
      };
    } else if (seenIndex >= 0) {
      // The file played out since the last read, maybe while the WebView was
      // suspended and its `ended` event was lost. Hold the clock at the end.
      this.#cache = { mediaSec: pos.positionMs / 1000, playing: false, at: performance.now() };
      if (!this.#userPaused) this.#finishEnded();
    } else {
      this.#cache.playing = false;
    }
    return pos;
  }
}
