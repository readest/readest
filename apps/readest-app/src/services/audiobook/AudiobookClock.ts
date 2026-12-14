// The media clock AudiobookController drives. Kept as a narrow interface so
// tests can substitute a fake instead of a real HTMLAudioElement, and so a
// future native player (mirroring MediaOverlayClient's NativeNarrationPlayer
// split) can slot in without touching the controller.
export interface AudiobookClock {
  currentTime: number; // in-track seconds (get/set where supported; use load+seek otherwise)
  playbackRate: number;
  readonly paused: boolean;
  /** Plays in the native-tts plugin's playout player rather than the WebView. */
  readonly nativePlayout?: boolean;
  /** Point the clock at a track URL and position; resolves when seekable. */
  load(url: string, startAt: number): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void;
  removeEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void;
  destroy(): void;
}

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

export class HtmlAudioClock implements AudiobookClock {
  #audio: HTMLAudioElement;
  #cors: boolean;

  /** `cors: false` keeps every track in the default request mode (OPDS catalogs). */
  constructor({ cors = true }: { cors?: boolean } = {}) {
    this.#cors = cors;
    this.#audio = new Audio();
    this.#audio.preload = 'auto';
    // Speed changes must not raise the narrator's pitch (MediaOverlayClient precedent).
    this.#audio.preservesPitch = true;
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

  play() {
    return this.#audio.play();
  }

  pause() {
    this.#audio.pause();
  }

  addEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void) {
    this.#audio.addEventListener(type, fn);
  }

  removeEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void) {
    this.#audio.removeEventListener(type, fn);
  }

  destroy() {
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
  #loadBlob: (path: string) => Promise<Blob>;
  #path: string | null = null;
  #url: string | null = null;
  #loadSeq = 0;

  constructor(loadBlob: (path: string) => Promise<Blob>) {
    super();
    this.#loadBlob = loadBlob;
  }

  override async load(path: string, startAt: number): Promise<void> {
    const seq = ++this.#loadSeq;
    if (path !== this.#path || !this.#url) {
      const blob = await this.#loadBlob(path);
      // A newer load (a quick skip) already took over.
      if (seq !== this.#loadSeq) return;
      this.#release();
      this.#path = path;
      this.#url = URL.createObjectURL(blob);
    }
    await super.load(this.#url, startAt);
  }

  override destroy(): void {
    // A load still reading its blob must not resurrect the clock.
    this.#loadSeq++;
    super.destroy();
    this.#release();
  }

  #release(): void {
    if (this.#url) URL.revokeObjectURL(this.#url);
    this.#path = null;
    this.#url = null;
  }
}

export interface RecoverableStreamClock {
  currentTime: number;
  playbackRate: number;
  readonly paused: boolean;
  readonly ended?: boolean;
  readonly nativePlayout?: boolean;
  load(url: string, startAt: number): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seek?(seconds: number): Promise<void>;
  setRate?(rate: number): Promise<void>;
  addEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void;
  removeEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void;
  destroy?(): void;
}

/**
 * Wraps a streaming clock/player so an upstream auth failure (e.g. an expired
 * BookOrbit JWT returning 401 through the loopback proxy) triggers one
 * transparent token refresh + reload at the current position before surfacing
 * `'error'` to the controller.
 */
export const createRecoveringStreamClock = <T extends RecoverableStreamClock>(
  inner: T,
  recover: () => Promise<boolean>,
): T => {
  let lastUrl: string | null = null;
  let lastStartAt = 0;
  let lastKnownTime = 0;
  let userPaused = true;
  let recovering = false;
  let replacementLoaded = false;
  let deferredReplacementError = false;
  let recoveryPromise: Promise<void> | null = null;
  let recoverySucceeded = false;
  let pendingResumeAt: number | null = null;
  let errorEmittedForAttempt = false;
  let retriedForCurrentLoad = false;
  let destroyed = false;
  let loadSeq = 0;
  let playSeq = 0;
  const errorListeners = new Set<() => void>();

  const emitError = () => {
    if (errorEmittedForAttempt) return;
    errorEmittedForAttempt = true;
    for (const fn of [...errorListeners]) fn();
  };

  const onInnerTimeUpdate = () => {
    if (recovering) return;
    const t = inner.currentTime;
    if (Number.isFinite(t) && t > 0) {
      lastKnownTime = t;
    }
    if (t > lastStartAt + 1) {
      retriedForCurrentLoad = false;
    }
  };

  const onInnerError = () => {
    if (destroyed) return;
    // Suppress duplicate/stale 'error' events from the failed original source
    // while recovery is in flight, but defer errors from the replacement item
    // that arrive after inner.load() resolves (e.g. during post-load seek).
    if (recovering) {
      if (replacementLoaded) {
        deferredReplacementError = true;
      }
      return;
    }
    // NativeNarrationPlayer on iOS/Android does not emit 'timeupdate', so
    // also re-arm recovery here when playback has progressed since the last load.
    if (inner.currentTime > lastStartAt + 1) {
      retriedForCurrentLoad = false;
    }
    if (retriedForCurrentLoad || !lastUrl) {
      emitError();
      return;
    }
    const seq = loadSeq;
    const url = lastUrl;
    const resumeAt = inner.currentTime > 0 ? inner.currentTime : lastKnownTime || lastStartAt;
    recovering = true;
    replacementLoaded = false;
    deferredReplacementError = false;
    retriedForCurrentLoad = true;
    recoverySucceeded = false;
    errorEmittedForAttempt = false;
    pendingResumeAt = resumeAt;

    let run!: Promise<void>;
    run = (async () => {
      try {
        const refreshed = await recover().catch(() => false);
        if (destroyed || seq !== loadSeq) return;
        if (!refreshed) {
          emitError();
          return;
        }
        const targetPos = pendingResumeAt ?? resumeAt;
        lastStartAt = targetPos;
        lastKnownTime = targetPos;
        await inner.load(url, targetPos);
        if (destroyed || seq !== loadSeq) return;
        replacementLoaded = true;
        let appliedPos = targetPos;
        while (
          !deferredReplacementError &&
          pendingResumeAt !== null &&
          pendingResumeAt !== appliedPos
        ) {
          const updatedPos = pendingResumeAt;
          appliedPos = updatedPos;
          lastStartAt = updatedPos;
          lastKnownTime = updatedPos;
          if (inner.seek) await inner.seek(updatedPos);
          else inner.currentTime = updatedPos;
          if (destroyed || seq !== loadSeq) return;
        }
        // Clear recovering before play() so a post-reload failure surfaces,
        // while errorEmittedForAttempt prevents emitting 'error' twice.
        recovering = false;
        pendingResumeAt = null;
        if (deferredReplacementError) {
          emitError();
          return;
        }
        if (!userPaused) {
          await inner.play();
        }
        if (!destroyed && seq === loadSeq && !errorEmittedForAttempt) {
          recoverySucceeded = true;
        }
      } catch {
        if (!destroyed && seq === loadSeq && !errorEmittedForAttempt) {
          emitError();
        }
      } finally {
        if (seq === loadSeq) {
          recovering = false;
          replacementLoaded = false;
          deferredReplacementError = false;
          pendingResumeAt = null;
          if (recoveryPromise === run) {
            recoveryPromise = null;
          }
        }
      }
    })();
    recoveryPromise = run;
  };

  inner.addEventListener('error', onInnerError);
  inner.addEventListener('timeupdate', onInnerTimeUpdate);

  const wrapper: RecoverableStreamClock = {
    get currentTime() {
      return inner.currentTime;
    },
    set currentTime(v: number) {
      lastStartAt = v;
      lastKnownTime = v;
      if (recovering) {
        pendingResumeAt = v;
        return;
      }
      inner.currentTime = v;
    },
    get playbackRate() {
      return inner.playbackRate;
    },
    set playbackRate(v: number) {
      inner.playbackRate = v;
    },
    get paused() {
      return inner.paused;
    },
    get ended() {
      return inner.ended;
    },
    get nativePlayout() {
      return inner.nativePlayout;
    },
    async load(url: string, startAt: number): Promise<void> {
      loadSeq += 1;
      playSeq += 1;
      lastUrl = url;
      lastStartAt = startAt;
      lastKnownTime = startAt;
      recovering = false;
      replacementLoaded = false;
      deferredReplacementError = false;
      recoveryPromise = null;
      recoverySucceeded = false;
      pendingResumeAt = null;
      errorEmittedForAttempt = false;
      retriedForCurrentLoad = false;
      await inner.load(url, startAt);
    },
    async play(): Promise<void> {
      if (destroyed) return;
      const myPlaySeq = ++playSeq;
      userPaused = false;
      const seq = loadSeq;
      if (recoveryPromise) {
        await recoveryPromise;
        if (destroyed || userPaused || myPlaySeq !== playSeq) return;
        if (seq === loadSeq && recoverySucceeded && !inner.paused) return;
      }
      try {
        await inner.play();
      } catch (err) {
        // Yield a microtask in case the failed play() simultaneously fired
        // 'error' and kicked off 401 recovery on this same loadSeq.
        await Promise.resolve();
        if (!destroyed && seq === loadSeq && myPlaySeq === playSeq && recoveryPromise) {
          await recoveryPromise;
          if (
            !destroyed &&
            !userPaused &&
            seq === loadSeq &&
            myPlaySeq === playSeq &&
            recoverySucceeded
          ) {
            return;
          }
        }
        if (seq === loadSeq && myPlaySeq === playSeq) {
          userPaused = true;
        }
        throw err;
      }
    },
    pause(): void {
      playSeq += 1;
      userPaused = true;
      inner.pause();
    },
    ...(inner.seek
      ? {
          async seek(seconds: number): Promise<void> {
            lastStartAt = seconds;
            lastKnownTime = seconds;
            if (recovering) {
              pendingResumeAt = seconds;
              return;
            }
            await inner.seek!(seconds);
          },
        }
      : {}),
    ...(inner.setRate
      ? {
          async setRate(rate: number): Promise<void> {
            await inner.setRate!(rate);
          },
        }
      : {}),
    addEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void {
      if (type === 'error') {
        errorListeners.add(fn);
      } else {
        inner.addEventListener(type, fn);
      }
    },
    removeEventListener(type: 'ended' | 'error' | 'timeupdate', fn: () => void): void {
      if (type === 'error') {
        errorListeners.delete(fn);
      } else {
        inner.removeEventListener(type, fn);
      }
    },
    destroy(): void {
      destroyed = true;
      loadSeq += 1;
      playSeq += 1;
      recovering = false;
      replacementLoaded = false;
      deferredReplacementError = false;
      recoveryPromise = null;
      pendingResumeAt = null;
      errorListeners.clear();
      inner.removeEventListener('error', onInnerError);
      inner.removeEventListener('timeupdate', onInnerTimeUpdate);
      inner.destroy?.();
    },
  };

  return wrapper as T;
};
