// The media clock AudiobookController drives. Kept as a narrow interface so
// tests can substitute a fake instead of a real HTMLAudioElement, and so a
// future native player (mirroring MediaOverlayClient's NativeNarrationPlayer
// split) can slot in without touching the controller.
export interface AudiobookClock {
  currentTime: number; // in-track seconds (get/set where supported; use load+seek otherwise)
  playbackRate: number;
  readonly paused: boolean;
  /**
   * The last failure is the file's own: it can't be decoded, and playing it
   * again won't help. Not set where that can't be told from a lost connection.
   */
  readonly undecodable?: boolean;
  /** Plays in the native-tts plugin's playout player rather than the WebView. */
  readonly nativePlayout?: boolean;
  /**
   * Called when a playing stream goes silent without an 'error' (#9452). Set by
   * AudiobookController only: narration, which shares HtmlAudioClock, leaves a
   * stream that is slow to start alone.
   */
  onStall?: () => void;
  /**
   * Point the clock at a track URL and position; resolves when seekable. A
   * newer load, or destroy(), cancels the download a load waits for.
   */
  load(url: string, startAt: number): Promise<void>;
  /**
   * The tracks after the current one, for the player to play on into without
   * JS (iOS, #8686): the WebView sleeps under the screen lock while the native
   * player plays. 'advance' fires as it moves into each one.
   */
  setNext?(urls: string[]): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: AudiobookClockEvent, fn: () => void): void;
  removeEventListener(type: AudiobookClockEvent, fn: () => void): void;
  destroy(): void;
}

export type AudiobookClockEvent = 'ended' | 'error' | 'timeupdate' | 'advance';

/**
 * The `crossOrigin` a media element needs to load a URL. The web app is
 * cross-origin isolated (COEP: require-corp, see middleware.ts), which blocks
 * media from another origin unless the element requests it with CORS. The
 * desktop and mobile apps are not isolated and keep the default request mode.
 *
 * The platform check is an inline of isWebAppPlatform(): importing
 * @/services/environment here pulls the app-service graph into the TTS
 * controller's unit tests (MediaOverlayClient precedent).
 */
export const mediaCrossOrigin = (url: string): 'anonymous' | null => {
  if (process.env['NEXT_PUBLIC_APP_PLATFORM'] !== 'web') return null;
  const { protocol, origin } = new URL(url, globalThis.location.href);
  return /^https?:$/.test(protocol) && origin !== globalThis.location.origin ? 'anonymous' : null;
};

// A playing stream whose position and buffer both stand still for this many
// polls has gone silent. WebKit fires no error for one that never started, and
// never asks for the rest (#9452). Counted in polls, not by the clock on the
// wall, which runs on while the computer sleeps.
const STALL_POLL_MS = 2_000;
const STALL_POLLS = 10;

// An element reports a file it can't decode and a server it can't reach alike
// (SRC_NOT_SUPPORTED). Chromium's message names the cause. WebKit has none, so
// there only a file on the device, with no connection to lose, tells.
const isUndecodable = ({ error, src }: HTMLMediaElement): boolean =>
  !!error &&
  error.code >= 3 && // MEDIA_ERR_DECODE, MEDIA_ERR_SRC_NOT_SUPPORTED
  (/^(blob|asset):/.test(src) ||
    /(DEMUXER|DECODER)_ERROR|PIPELINE_ERROR_DECODE/.test(error.message));

export class HtmlAudioClock implements AudiobookClock {
  #audio: HTMLAudioElement;
  #cors: boolean;
  #stallTimer: ReturnType<typeof setInterval> | undefined;
  onStall?: () => void;

  /** `cors: false` keeps every track in the default request mode (OPDS catalogs). */
  constructor({ cors = true }: { cors?: boolean } = {}) {
    this.#cors = cors;
    this.#audio = new Audio();
    this.#audio.preload = 'auto';
    // Speed changes must not raise the narrator's pitch (MediaOverlayClient precedent).
    this.#audio.preservesPitch = true;
  }

  get undecodable() {
    return isUndecodable(this.#audio);
  }

  get currentTime() {
    return this.#audio.currentTime;
  }

  set currentTime(v: number) {
    this.#audio.currentTime = v;
  }

  get playbackRate() {
    return this.#audio.playbackRate;
  }

  set playbackRate(v: number) {
    this.#audio.playbackRate = v;
  }

  get paused() {
    return this.#audio.paused;
  }

  async load(url: string, startAt: number): Promise<void> {
    const rate = this.#audio.playbackRate;
    this.#audio.crossOrigin = this.#cors ? mediaCrossOrigin(url) : null;
    this.#audio.src = url;
    this.#audio.load();
    this.#audio.playbackRate = rate; // src reset clears rate on some engines
    if (startAt > 0) this.#audio.currentTime = startAt;
  }

  async play() {
    this.#watchForStall();
    // A skip to the end of a playing track ends it. Told to play there, WebKit
    // starts it over from 0:00.
    if (!this.#audio.paused && this.#audio.ended) return;
    await this.#audio.play();
  }

  pause() {
    clearInterval(this.#stallTimer);
    this.#audio.pause();
  }

  // A slow stream can hold the position for a minute while it buffers, so only
  // one whose buffer has stopped growing too counts as stalled.
  #watchForStall() {
    clearInterval(this.#stallTimer);
    if (!this.onStall) return;
    let last = '';
    let still = 0;
    this.#stallTimer = setInterval(() => {
      const { paused, networkState, currentTime, buffered } = this.#audio;
      const ends = Array.from({ length: buffered.length }, (_, i) => buffered.end(i));
      const progress = [currentTime, ...ends].join();
      const waiting = !paused && networkState === HTMLMediaElement.NETWORK_LOADING;
      still = waiting && progress === last ? still + 1 : 0;
      last = progress;
      if (still < STALL_POLLS) return;
      clearInterval(this.#stallTimer);
      this.onStall?.();
    }, STALL_POLL_MS);
  }

  addEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void) {
    this.#audio.addEventListener(type, fn);
  }

  removeEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void) {
    this.#audio.removeEventListener(type, fn);
  }

  destroy() {
    clearInterval(this.#stallTimer);
    this.#audio.pause();
    this.#audio.removeAttribute('src');
    this.#audio.load();
  }
}

/**
 * Plays downloaded tracks (#6256) from blob URLs, taking file paths in load().
 * Chromium under CEF (the Linux runtime) fails every non-zero `Range` read of
 * a custom-scheme URL (Chromium 40739128), so an asset:// track cannot seek
 * there; a blob URL can. The current track's blob is reused for seeks within
 * it and released when the track changes or the clock is destroyed.
 */
export class BlobAudioClock extends HtmlAudioClock {
  #loadBlob: (path: string, signal: AbortSignal) => Promise<Blob>;
  #abort: AbortController | null = null;
  #path: string | null = null;
  #url: string | null = null;
  #loadSeq = 0;
  // Until the next track is here, the element holds the last one and its error.
  #fetching = false;

  constructor(loadBlob: (path: string, signal: AbortSignal) => Promise<Blob>) {
    super();
    this.#loadBlob = loadBlob;
  }

  override get undecodable() {
    return !this.#fetching && super.undecodable;
  }

  override async load(path: string, startAt: number): Promise<void> {
    const seq = ++this.#loadSeq;
    this.#abort?.abort();
    if (path !== this.#path || !this.#url) {
      this.#abort = new AbortController();
      this.#fetching = true;
      // The last track must not play on while this one downloads.
      this.pause();
      let blob: Blob;
      try {
        blob = await this.#loadBlob(path, this.#abort.signal);
      } catch (error) {
        if (seq !== this.#loadSeq) return;
        throw error;
      }
      // A newer load (a quick skip) already took over.
      if (seq !== this.#loadSeq) return;
      this.#release();
      this.#path = path;
      this.#url = URL.createObjectURL(blob);
    }
    this.#fetching = false;
    await super.load(this.#url, startAt);
  }

  override destroy(): void {
    // A load still reading its blob must not resurrect the clock.
    this.#loadSeq++;
    this.#abort?.abort();
    super.destroy();
    this.#release();
  }

  #release(): void {
    if (this.#url) URL.revokeObjectURL(this.#url);
    this.#path = null;
    this.#url = null;
  }
}
