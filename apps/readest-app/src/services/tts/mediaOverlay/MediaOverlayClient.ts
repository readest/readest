// Plays the book's own recorded narration in place of synthesized speech.
//
// A TTSClient normally turns SSML into audio. This one turns SSML back into the
// SMIL pars it came from (marks are par ordinals) and plays their clips off a
// single media clock, reporting a boundary as each par becomes audible.
// Everything above it — transport, highlighting, scrubber, media session — is
// unchanged, which is the point.
//
// A block plays as one continuous span rather than clip-by-clip: consecutive
// pars in a paragraph are contiguous audio, and re-seeking between them would
// put an audible seam in the middle of a narrated sentence.
//
// NativeNarrationPlayer selects sources its backend can play. Other sources
// use an HTMLAudioElement; both expose the same narration clock.
//
// A source whose recording is split across several files (an Audiobookshelf
// item's tracks) hands over a track list instead, and MultiTrackNarrationClock
// presents those files as one timeline on top of the same per-platform player.

import type { BookDoc } from '@/libs/document';
import type { AppService } from '@/types/system';
import { BlobAudioClock, HtmlAudioClock } from '@/services/audiobook/AudiobookClock';
import { stubTranslation as _ } from '@/utils/misc';
import { parseSSMLMarks } from '@/utils/ssml';
import type { TTSCapabilities, TTSClient, TTSMessageEvent } from '../TTSClient';
import type { TTSController } from '../TTSController';
import type { TTSGranularity, TTSVoice, TTSVoicesGroup } from '../types';
import type { MediaOverlaySection, NarrationPar } from './MediaOverlaySection';
import {
  MultiTrackNarrationClock,
  type NarrationTrack,
  type NarrationTrackPlayer,
} from './MultiTrackNarrationClock';
import type { NarrationClock } from './NarrationClock';
import { NativeNarrationPlayer, type NativeNarrationSource } from './NativeNarrationPlayer';

export const MEDIA_OVERLAY_CLIENT_NAME = 'media-overlay';
export const MEDIA_OVERLAY_VOICE_ID = 'media-overlay';

// Polling backstop for the media clock. 'timeupdate' alone fires only ~4x/sec,
// too coarse for word-level narration; the interval keeps boundaries tight in
// the foreground while 'timeupdate' and 'ended' keep them arriving when timers
// are throttled with the screen off.
const CLOCK_POLL_MS = 50;

// 'looped': the clip ended because the native player jumped back to the start
// of the A-B span it repeats.
type WaitOutcome = 'reached' | 'looped' | 'ended' | 'aborted' | 'error';

// How far the playhead may sit from a clip's start and still count as "already
// rolling into it" rather than needing a seek. Covers the few milliseconds that
// polling overshoots a clip end by, plus pause/resume latency, while staying
// under the length of even a word-level clip.
const CLIP_CONTINUITY_TOLERANCE_SEC = 0.3;

// How long the element may keep playing after a block ends while waiting for the
// next block to claim it. Long enough that a normal handover is never cut short,
// short enough that narration can never be left running unattended.
const HANDOVER_GRACE_MS = 1000;

// How far past B's end the clock may run before a native A-B repeat counts as
// having failed to jump, and the end of B is taken from the clock after all.
const NATIVE_LOOP_FALLBACK_SEC = 0.75;

// Waits before each reload of a dropped stream (a Wi-Fi/cellular handoff, a VPN
// reconnect). An 'online' event ends a wait early.
const STREAM_RETRY_DELAYS_MS = [1_500, 3_000, 5_000];

// Playback this far past the last drop makes the next one a new drop, with
// tries of its own: a paired audiobook plays a whole chapter as one clip.
const STREAM_RECOVERED_SEC = 5;

// A stream that played and then stands still this long has dropped: iOS reports
// no error for it and waits for good, also once the server is back (#9382).
const STREAM_STALL_MS = 10_000;

// How far off a clock may read once it is sent somewhere. Seeks are exact.
const SEEK_TOLERANCE_SEC = 0.05;

const isDomError = (error: unknown, name: string): boolean =>
  error instanceof DOMException && error.name === name;

const anyAborted = (signals: AbortSignal[]): boolean => signals.some((signal) => signal.aborted);

// Container blobs come out of the zip with no MIME type, and a media element
// given a typeless blob URL refuses to decode it ("Format error"), so the type
// has to be supplied from the file name. Covers the formats EPUB Media Overlays
// audio realistically uses.
const AUDIO_MIME_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  mp4: 'audio/mp4',
  m4a: 'audio/mp4',
  m4b: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

export const audioType = (href: string): string =>
  AUDIO_MIME_TYPES[href.split('.').pop()?.toLowerCase() ?? ''] ?? 'audio/mpeg';

const audioBlobWithType = (href: string, blob: Blob): Blob =>
  blob.type ? blob : new Blob([blob], { type: audioType(href) });

interface ClipRun {
  audioHref: string;
  pars: NarrationPar[];
}

export interface NarrationAudioSource extends NativeNarrationSource {
  narrator?: string;
  textHighlight?: boolean;
  // Audio streamed over the network (Audiobookshelf, BookOrbit): a dropped
  // connection is retried instead of ending playback.
  streaming?: boolean;
  resolveUrl?: (href: string) => Promise<string | null>;
  // A recording split across several streamable files, timed on one global
  // clock. Takes precedence over the single-file resolvers when it returns
  // tracks.
  resolveTracks?: (href: string) => Promise<NarrationTrack[] | null>;
  // Fetches one track's bytes, for a server whose audio a media element cannot
  // load from its URL at all (BookOrbit sends `Cross-Origin-Resource-Policy:
  // same-origin`). The track list then carries paths rather than URLs, and the
  // composite plays them from blobs, one at a time.
  loadTrack?: (path: string) => Promise<Blob>;
}

const seekClock = async (audio: NarrationClock, seconds: number): Promise<void> => {
  // A native or multi-file seek is async (plugin invoke, file switch);
  // assigning currentTime alone can race with play() and start from the
  // previous playhead.
  if (audio.seek) await audio.seek(seconds);
  else audio.currentTime = seconds;
};

const setClockRate = async (audio: NarrationClock, rate: number): Promise<void> => {
  if (audio.setRate) await audio.setRate(rate);
  else audio.playbackRate = rate;
};

// The shared native player as a per-track player: each track loads by URL
// under the same href, so the native session survives file switches.
const nativeTrackPlayer = (player: NativeNarrationPlayer, href: string): NarrationTrackPlayer => ({
  get currentTime() {
    return player.currentTime;
  },
  set currentTime(seconds: number) {
    player.currentTime = seconds;
  },
  get playbackRate() {
    return player.playbackRate;
  },
  set playbackRate(rate: number) {
    player.playbackRate = rate;
  },
  get paused() {
    return player.paused;
  },
  load: (url, startAt) => player.loadPath(href, url, startAt),
  play: () => player.play(),
  pause: () => player.pause(),
  seek: (seconds) => player.seek(seconds),
  setRate: (rate) => player.setRate(rate),
  addEventListener: (type, fn) => player.addEventListener(type, fn),
  removeEventListener: (type, fn) => player.removeEventListener(type, fn),
});

// Consecutive pars sharing an audio file. Normally one run per block; a run
// boundary means the publisher split the paragraph across files.
const toRuns = (pars: NarrationPar[]): ClipRun[] => {
  const runs: ClipRun[] = [];
  for (const par of pars) {
    const last = runs.at(-1);
    if (last && last.audioHref === par.audioHref) last.pars.push(par);
    else runs.push({ audioHref: par.audioHref, pars: [par] });
  }
  return runs;
};

export class MediaOverlayClient implements TTSClient {
  name = MEDIA_OVERLAY_CLIENT_NAME;
  initialized = false;
  controller?: TTSController;

  #source: NarrationAudioSource | null = null;
  #section: MediaOverlaySection | null = null;
  #native: boolean;
  #playback = new AbortController();
  #player: NativeNarrationPlayer | null = null;
  #audio: NarrationClock | null = null;
  // The last multi-track clock whose tracks stream through #player.
  #nativeTracks: NarrationClock | null = null;
  #audioHref: string | null = null;
  #objectUrl: string | null = null;
  #audioLoad: {
    href: string;
    promise: Promise<NarrationClock>;
    abort: AbortController;
  } | null = null;
  #currentPar: NarrationPar | null = null;
  // Last par the recording actually rode, kept across the handover that ends
  // every block (unlike #currentPar) so speak() can tell a stalled cursor
  // catching up from a navigation backwards. Cleared with the clock itself.
  #playedPar: NarrationPar | null = null;
  // The file the native player rolled into on its own. Until a par of it is
  // played, its position is where the recording is, like a stalled cursor.
  #rolledInto: string | null = null;
  #nextChunkPosition: number | null = null;
  // B just ended on a native jump back to A, so the controller's return to A
  // must join the recording where it is rather than seek.
  #loopedBack = false;
  #handoverTimer: ReturnType<typeof setTimeout> | null = null;
  // Where a dropped stream will play on, while it has no clock to say so.
  #recovering: { par: NarrationPar; at: number } | null = null;
  // Where the clock was last sent. A stream standing still there may just be
  // slow to start.
  #sentTo = 0;
  #paused = false;
  #pauseCount = 0;
  #resumeWaiters = new Set<() => void>();
  #rate = 1;
  #lang = 'en';

  constructor(
    controller?: TTSController,
    private readonly appService?: AppService | null,
  ) {
    this.controller = controller;
    this.#native = NativeNarrationPlayer.isSupported(appService);
  }

  async init(): Promise<boolean> {
    if (this.#native) {
      // Retain the player and its session across engine switches.
      this.#player ??= new NativeNarrationPlayer(this.appService);
      this.initialized = true;
      return true;
    }
    this.initialized = typeof Audio !== 'undefined';
    return this.initialized;
  }

  // The book supplies the audio blobs and the narrator's name. Bound once per
  // session, independently of the section, so the voice list can name the
  // narrator before any section has been indexed.
  attachBook(book: BookDoc | null): void {
    this.attachSource(
      book?.loadBlob
        ? {
            narrator: book.media?.narrator,
            loadBlob: (href) => book.loadBlob!(href),
            ...(book.getMediaSource
              ? { getMediaSource: (href, type) => book.getMediaSource!(href, type) }
              : {}),
          }
        : null,
    );
  }

  // External audiobook files use the same clock and clip machinery as EPUB
  // Media Overlays; only the blob provider and narrator label differ.
  attachSource(source: NarrationAudioSource | null): void {
    this.#source = source;
    this.#nextChunkPosition = null;
  }

  // The narration index for the section now playing; rebuilt on every section
  // change, since pars are resolved against that section's document.
  setSection(section: MediaOverlaySection | null): void {
    this.#section = section;
  }

  // Hand the controller's A-B span to the native player, when both ends are
  // clips of the file it is playing. Called as the span changes and before
  // every run, since the file playing changes under it.
  async refreshLoop(): Promise<void> {
    const player = this.#player;
    if (!player?.loopsNatively || this.#audio !== player) return;
    // Pausing after every sentence stops at B's end: a native jump would
    // start A before the pause.
    const span = this.controller?.pauseAfterSentence
      ? null
      : (this.controller?.getNarrationLoop?.() ?? null);
    const loop =
      span && span.audioHref === player.href ? { begin: span.clipBegin, end: span.clipEnd } : null;
    await player.setLoop(loop).catch(() => undefined);
  }

  // Queue the next section's first file on the native player so it plays on
  // without JS. Only while this section's last file is the one playing:
  // queued earlier, it would play in place of this section's later files.
  async preloadSection(next: MediaOverlaySection): Promise<void> {
    if (this.#section?.pars.at(-1)?.audioHref !== this.#audioHref) return;
    await this.#queue(next.pars[0]?.audioHref);
  }

  // Take the next section's file back off the native player, for playback to
  // stop at the end of this one. This section's own files stay queued.
  async withdrawSection(): Promise<void> {
    if (this.#section?.pars.at(-1)?.audioHref !== this.#audioHref) return;
    if (this.#audio === this.#player) await this.#player?.withdrawQueued();
  }

  // The same within a section recorded across several files: while one plays,
  // queue the file its last clip hands over to.
  #queueNextInSection(href: string): void {
    const pars = this.#section?.pars ?? [];
    let last = -1;
    for (let i = 0; i < pars.length; i++) if (pars[i]!.audioHref === href) last = i;
    if (last < 0) return;
    void this.#queue(pars[last + 1]?.audioHref).catch(() => undefined);
  }

  async #queue(href: string | undefined): Promise<void> {
    const player = this.#player;
    if (!player?.queuesNext || !this.#source || this.#source.resolveTracks) return;
    const after = this.#audioHref;
    if (!href || !after || href === after || this.#audio !== player || player.has(href)) return;
    await player.loadSource(href, this.#source, audioType(href), after);
  }

  #narratorName(): string {
    return this.#source?.narrator?.trim() || _('Book narration');
  }

  // Concurrent callers share one load. Playback and the controller's
  // preloadNextSSML(4) all ask for the same chapter file at once; without this
  // each built its own element, and each one's #releaseAudio() revoked the
  // previous URL while it was still loading.
  async #ensureAudio(href: string): Promise<NarrationClock> {
    if (
      this.#audio &&
      this.#audioHref === href &&
      (this.#audio !== this.#player || this.#player?.href === href)
    ) {
      this.#leaveLoadBehind(href);
      return this.#audio;
    }
    if (this.#player && this.#audio === this.#player && this.#player.href === href) {
      // The native player already rolled into this queued file: join it where
      // it is instead of loading it again.
      this.#leaveLoadBehind(href);
      this.#cancelHandover();
      this.#audioHref = href;
      this.#rolledInto = href;
      return this.#player;
    }
    if (this.#audioLoad?.href === href) return this.#audioLoad.promise;

    this.#leaveLoadBehind();
    const abort = new AbortController();
    const promise = this.#loadAudio(href, abort.signal);
    this.#audioLoad = { href, promise, abort };
    try {
      const audio = await promise;
      this.#sentTo = audio.currentTime;
      return audio;
    } finally {
      if (this.#audioLoad?.promise === promise) this.#audioLoad = null;
    }
  }

  // A load of another file that narration no longer wants: it moved on, came
  // back to the clock it holds, or playback was reset. Aborted, the load can
  // no longer release or replace the clock narration is on (#7621).
  #leaveLoadBehind(keep?: string): void {
    if (!this.#audioLoad || this.#audioLoad.href === keep) return;
    this.#audioLoad.abort.abort();
    this.#audioLoad = null;
  }

  async #loadAudio(href: string, wanted: AbortSignal): Promise<NarrationClock> {
    if (!this.#source) throw new Error('Book cannot load narration audio');

    // The Linux decoder stops opening a file narration no longer wants.
    const signal = this.#player?.cancelsPendingLoads ? wanted : undefined;
    const tracks = await this.#source.resolveTracks?.(href).catch(() => null);
    wanted.throwIfAborted();
    if (tracks?.length) {
      let player: NarrationTrackPlayer;
      let native = false;
      // A source with a blob loader may still resolve real URLs (BookOrbit
      // does through the media proxy, and on iOS), and those stream and seek,
      // so the blob clock is only for the tracks that are not URLs: the native
      // player can't open BookOrbit's server paths either.
      const loadTrack = this.#source.loadTrack;
      const streamable = tracks.every((track) => /^https?:\/\//.test(track.url));
      if (this.#native && this.#player?.supportsStreaming && (!loadTrack || streamable)) {
        // Same reasoning as the native branch below: never #releaseAudio here.
        this.#cancelHandover();
        this.#audio?.destroy?.();
        player = nativeTrackPlayer(this.#player, href);
        native = true;
      } else {
        void this.#releaseAudio();
        player =
          loadTrack && !streamable
            ? new BlobAudioClock((path) => loadTrack(path))
            : new HtmlAudioClock();
      }
      const clock = new MultiTrackNarrationClock(tracks, player);
      await clock.setRate(this.#rate);
      this.#audio = clock;
      this.#nativeTracks = native ? clock : null;
      this.#audioHref = href;
      this.#objectUrl = null;
      return clock;
    }

    if (this.#native && this.#player) {
      // Keep the prior native session until the new file replaces it.
      this.#cancelHandover();
      let placed: boolean;
      try {
        placed = await this.#player.loadSource(href, this.#source, audioType(href), null, signal);
      } finally {
        // A file it opened anyway must not play beside the element narration
        // moved to.
        if (signal?.aborted && this.#audio !== this.#player) this.#player.pause();
      }
      if (placed) {
        signal?.throwIfAborted();
        if (this.#audio !== this.#player) {
          this.#audio?.pause();
          this.#audio?.destroy?.();
          if (this.#objectUrl) URL.revokeObjectURL(this.#objectUrl);
        }
        this.#rolledInto = null;
        this.#player.playbackRate = this.#rate;
        this.#player.pause();
        this.#audio = this.#player;
        this.#audioHref = href;
        this.#objectUrl = null;
        return this.#player;
      }
    }

    const directUrl = await this.#source.resolveUrl?.(href).catch(() => null);
    // A book's one shared track can be most of the book (900 MB in #6989), so
    // a stored audio entry plays in place rather than being copied out whole
    // first: a slice of the book file, or the media proxy's window onto it.
    const media = directUrl
      ? null
      : await this.#source.getMediaSource?.(href, audioType(href)).catch(() => null);
    const mediaUrl =
      media && 'start' in media
        ? await (await import('@/services/audiobook/mediaProxy'))
            .getMediaFileUrl(media.path, media.start, media.end, audioType(href))
            .catch(() => null)
        : null;
    // A Stop while the native player was declining the file must not leave
    // this element playing in place of the session.
    wanted.throwIfAborted();
    void this.#releaseAudio();
    let url = directUrl ?? mediaUrl;
    if (!url) {
      const blob =
        media && 'blob' in media
          ? media.blob
          : audioBlobWithType(href, await this.#source.loadBlob(href));
      wanted.throwIfAborted();
      url = URL.createObjectURL(blob);
      this.#objectUrl = url;
    }
    const audio = new Audio();
    audio.src = url;
    // Speed changes must not raise the narrator's pitch.
    audio.preservesPitch = true;
    audio.playbackRate = this.#rate;
    this.#audio = audio;
    this.#audioHref = href;
    return audio;
  }

  // Leave the element playing for the next block to pick up, but never
  // unattended: if nothing claims it — a one-off selection read, a session torn
  // down without stopping — silence it.
  #armHandover(audio: NarrationClock): void {
    this.#cancelHandover();
    this.#handoverTimer = setTimeout(() => {
      this.#handoverTimer = null;
      audio.pause();
    }, HANDOVER_GRACE_MS);
  }

  #cancelHandover(): void {
    if (this.#handoverTimer === null) return;
    clearTimeout(this.#handoverTimer);
    this.#handoverTimer = null;
  }

  // Resolves once the native player has let go: its abort must not reach a
  // session started after it.
  async #releaseAudio(): Promise<void> {
    this.#cancelHandover();
    this.#audio?.pause();
    this.#audio?.destroy?.();
    if (this.#objectUrl) URL.revokeObjectURL(this.#objectUrl);
    this.#audio = null;
    this.#audioHref = null;
    this.#objectUrl = null;
    this.#playedPar = null;
    this.#rolledInto = null;
    if (this.#player && (this.#player.supportsStreaming || this.#player.href)) {
      await this.#player.release();
    }
  }

  #setPaused(paused: boolean): void {
    this.#paused = paused;
    if (paused) this.#pauseCount++;
    else for (const wake of [...this.#resumeWaiters]) wake();
  }

  // Resolves after `delayMs` or once online again; without a delay, on Resume.
  // False once playback is no longer wanted.
  #waitFor(delayMs: number | null, signals: AbortSignal[]): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.#resumeWaiters.delete(finish);
        globalThis.removeEventListener('online', finish);
        for (const signal of signals) signal.removeEventListener('abort', finish);
        resolve(!anyAborted(signals));
      };
      const timer = delayMs === null ? undefined : setTimeout(finish, delayMs);
      if (delayMs === null) this.#resumeWaiters.add(finish);
      else globalThis.addEventListener('online', finish);
      for (const signal of signals) signal.addEventListener('abort', finish);
      if (anyAborted(signals)) finish();
    });
  }

  async #waitWhilePaused(signals: AbortSignal[]): Promise<boolean> {
    while (this.#paused && !anyAborted(signals)) {
      await this.#waitFor(null, signals);
    }
    return !anyAborted(signals);
  }

  async #sendClock(audio: NarrationClock, seconds: number): Promise<void> {
    this.#sentTo = seconds;
    await seekClock(audio, seconds);
  }

  // Play `audio`, unless the listener paused while it loaded: there was no
  // clock to pause then. A Pause while it buffers makes play() reject with
  // AbortError. Both wait for Resume. False once playback is no longer wanted.
  async #playUnlessPaused(audio: NarrationClock, signals: AbortSignal[]): Promise<boolean> {
    for (;;) {
      if (!(await this.#waitWhilePaused(signals))) {
        audio.pause();
        return false;
      }
      const pauseCount = this.#pauseCount;
      try {
        await audio.play();
        if (pauseCount === this.#pauseCount && !anyAborted(signals)) return true;
        audio.pause();
      } catch (e) {
        if (!isDomError(e, 'AbortError') || pauseCount === this.#pauseCount) throw e;
      }
    }
  }

  // Load the dropped stream of `par` again and play on from `at`, with the
  // tries left after `tried`. Null once playback is no longer wanted. Throws
  // when the stream stays down, or for audio that isn't streamed.
  async #recoverStream(
    par: NarrationPar,
    at: number,
    signals: AbortSignal[],
    error: unknown,
    tried = 0,
  ): Promise<{ audio: NarrationClock; tried: number } | null> {
    let lastError = error;
    while (this.#source?.streaming && !isDomError(lastError, 'NotAllowedError')) {
      // A pause can outlast the outage, so it uses up no tries.
      if (this.#paused) tried = 0;
      const delay = STREAM_RETRY_DELAYS_MS[tried++];
      if (delay === undefined) break;
      this.#recovering = { par, at };
      await this.#releaseAudio();
      if (!(await this.#waitFor(delay, signals))) return null;
      if (this.#paused) tried = 1;
      if (!(await this.#waitWhilePaused(signals))) return null;
      try {
        const audio = await this.#ensureAudio(par.audioHref);
        if (anyAborted(signals)) return null;
        await setClockRate(audio, this.#rate);
        await this.#sendClock(audio, at);
        this.#recovering = null;
        return (await this.#playUnlessPaused(audio, signals)) ? { audio, tried } : null;
      } catch (e) {
        if (anyAborted(signals)) return null;
        lastError = e;
      }
    }
    throw lastError;
  }

  // Drop the cached clock without tearing the client down. Needed when another
  // TTS engine takes the shared iOS playout AVPlayer (Edge abort): otherwise
  // speak() reuses a dead session and plays silence after switching back.
  invalidatePlayback(): void {
    this.#setPaused(false);
    this.#playback.abort();
    this.#playback = new AbortController();
    this.#cancelHandover();
    // #cancelHandover just killed the timer that would have silenced a rolling
    // element, and the reference is dropped below — silence it here or the
    // recording plays on under the engine that took over.
    this.#audio?.pause();
    this.#audio?.destroy?.();
    this.#currentPar = null;
    this.#recovering = null;
    this.#playedPar = null;
    this.#rolledInto = null;
    this.#leaveLoadBehind();
    this.#audio = null;
    this.#audioHref = null;
    if (this.#objectUrl) {
      URL.revokeObjectURL(this.#objectUrl);
      this.#objectUrl = null;
    }
    if (this.#player) {
      this.#player.invalidateSession();
    }
  }

  // Resolve the marks the controller is asking for back to narration units.
  // Marks with no par (dropped as unhighlightable, or filtered out of the SSML)
  // are skipped rather than stalling playback.
  #parsFor(ssml: string): NarrationPar[] {
    const section = this.#section;
    if (!section) return [];
    const { marks } = parseSSMLMarks(ssml, this.#lang, { keepPunctuationMarks: true });
    const pars: NarrationPar[] = [];
    for (const mark of marks) {
      const par = section.parByMark(mark.name);
      if (par && par !== pars.at(-1)) pars.push(par);
    }
    return pars;
  }

  // Resolve once the clock reaches `until`, or once playback ends, fails, or is
  // aborted. Listeners are registered synchronously so no tick can be missed.
  // An `ended` that fired while nothing was waiting (the WebView resuming from
  // suspension delivers it at any point) still counts, as does the native
  // player having moved past `href` into the next queued file.
  //
  // At the end of a span the native player repeats, the clock never reaches
  // `until`: the player jumps back first. The wait ends on its 'loop' event
  // instead, or on finding the clock already back before `from` (the event
  // went to an earlier wait while the WebView lagged behind).
  #waitUntil(
    audio: NarrationClock,
    until: number,
    signal: AbortSignal,
    href: string,
    from = 0,
  ): Promise<WaitOutcome> {
    return new Promise<WaitOutcome>((resolve) => {
      let done = false;
      const player = audio === this.#player ? this.#player : null;
      const loopsAtStart = player?.loopCount ?? 0;
      const finish = (outcome: WaitOutcome) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        audio.removeEventListener('timeupdate', check);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        player?.removeEventListener('loop', check);
        signal.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      const check = () => {
        if (signal.aborted) return finish('aborted');
        if (audio.ended || this.#playedPast(audio, href)) return finish('ended');
        const loop = this.#nativeLoopFor(audio, href);
        if (loop && Math.abs(until - loop.end) < 1e-3) {
          const time = audio.currentTime;
          if (player!.loopCount !== loopsAtStart) return finish('looped');
          if (time < from - CLIP_CONTINUITY_TOLERANCE_SEC) return finish('looped');
          if (time >= until + NATIVE_LOOP_FALLBACK_SEC) return finish('reached');
          return;
        }
        if (audio.currentTime >= until) finish('reached');
      };
      const onEnded = () => finish('ended');
      const onError = () => finish('error');
      const onAbort = () => finish('aborted');

      // Counted in polls, not by the clock on the wall: that runs on while the
      // WebView is suspended.
      let lastTime = audio.currentTime;
      let stalledPolls = 0;
      const poll = () => {
        check();
        const time = audio.currentTime;
        const stalled =
          this.#source?.streaming &&
          !this.#paused &&
          time === lastTime &&
          Math.abs(time - (audio.sentTo ?? this.#sentTo)) > SEEK_TOLERANCE_SEC;
        stalledPolls = stalled ? stalledPolls + 1 : 0;
        lastTime = time;
        if (stalledPolls * CLOCK_POLL_MS >= STREAM_STALL_MS) finish('error');
      };

      const timer = setInterval(poll, CLOCK_POLL_MS);
      audio.addEventListener('timeupdate', check);
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);
      player?.addEventListener('loop', check);
      signal.addEventListener('abort', onAbort);
      check();
    });
  }

  // The span the native player repeats on `href`, when `audio` is that player.
  #nativeLoopFor(audio: NarrationClock, href: string): { begin: number; end: number } | null {
    const player = this.#player;
    if (!player || audio !== player) return null;
    const loop = player.loop;
    return loop && loop.href === href ? loop : null;
  }

  #playedPast(audio: NarrationClock, href: string): boolean {
    return audio === this.#player && this.#player.playedPast(href);
  }

  // Whether the player played on past `par` before JS got to it. A clip at or
  // before the last one announced was stepped back to, to be heard again.
  #heardUnseen(player: NativeNarrationPlayer, par: NarrationPar): boolean {
    if (!player.playedPast(par.audioHref)) return false;
    const last = this.#playedPar;
    if (last?.audioHref === par.audioHref) return par.clipBegin > last.clipBegin;
    return last?.audioHref !== player.href;
  }

  async getPlaybackCatchUp(
    ssml: string,
    signal: AbortSignal,
  ): Promise<Range | 'past-section' | null> {
    const player = this.#player;
    const section = this.#section;
    if (!player?.queuesNext || this.#audio !== player || !section || this.#loopedBack) {
      return null;
    }
    const first = this.#parsFor(ssml)[0];
    if (!first) return null;
    const position = await player.sync().catch(() => null);
    // A playlist that played out still reports the item it ended on, and the
    // clock is held at that item's end.
    if (
      signal.aborted ||
      this.#section !== section ||
      this.#audio !== player ||
      !position ||
      (position.index < 0 && position.endedIndex === undefined)
    ) {
      return null;
    }
    // Read the file and its clock together: another poll may have applied
    // a newer position by the time this continuation runs.
    const href = player.href;
    const time = player.currentTime;
    if (href === first.audioHref ? time < first.clipEnd : !player.playedPast(first.audioHref)) {
      return null;
    }
    const last = section.pars.at(-1);
    if (
      last &&
      (player.playedPast(last.audioHref) || (href === last.audioHref && time >= last.clipEnd))
    ) {
      return 'past-section';
    }
    const firstIndex = section.pars.indexOf(first);
    // Between clips, advance to the upcoming text rather than replaying a
    // mark whose clip has ended.
    return (
      section.pars.find(
        (par, index) => index > firstIndex && par.audioHref === href && time < par.clipEnd,
      )?.range ?? null
    );
  }

  async *speak(
    ssml: string,
    signal: AbortSignal,
    preload = false,
  ): AsyncGenerator<TTSMessageEvent> {
    const pars = this.#parsFor(ssml);

    if (preload) {
      // The only fetchable work is the audio file itself; warming it keeps the
      // first play of a section from stalling on a large clip read out of the
      // container. Only when nothing is loaded yet: preloading runs CONCURRENTLY
      // with playback, and loading a different file swaps the element (and
      // revokes its blob URL) out from under the clip being played. Nor while
      // a load is running: starting another would leave playback's behind.
      const href = pars[0]?.audioHref;
      if (href && !this.#audio && !this.#audioLoad) {
        await this.#ensureAudio(href).catch(() => undefined);
      }
      return;
    }

    if (!pars.length) {
      yield { code: 'end', message: 'No narration for this block' };
      return;
    }

    this.#setPaused(false);
    const runs = toRuns(pars);
    const loopedBack = this.#loopedBack;
    this.#loopedBack = false;
    const requestedStart = this.#nextChunkPosition;
    this.#nextChunkPosition = null;
    for (const [runIndex, run] of runs.entries()) {
      if (signal.aborted) return;

      // The native player may have played on through this file and into the
      // next one while the WebView was suspended: its clips were heard, so
      // skip them rather than seeking into the file now playing.
      const hasRequestedStart = runIndex === 0 && requestedStart !== null;
      if (this.#player && this.#audio === this.#player) {
        await this.#player.sync().catch(() => undefined);
        if (!hasRequestedStart && this.#heardUnseen(this.#player, run.pars[0]!)) continue;
      }

      const signals = [signal, this.#playback.signal];
      const first = run.pars[0]!;
      const requestedPosition = hasRequestedStart
        ? first.clipBegin + Math.min(Math.max(requestedStart, 0), first.clipEnd - first.clipBegin)
        : null;
      let audio: NarrationClock;
      let loaded = false;
      let droppedAt = requestedPosition ?? first.clipBegin;
      let tried = 0;
      try {
        audio = await this.#ensureAudio(run.audioHref);
        loaded = true;
        if (signal.aborted) return;
        this.#queueNextInSection(run.audioHref);
        await this.refreshLoop();

        this.#cancelHandover();
        await setClockRate(audio, this.#rate);
        // Sequential narration needs no seeking: Media Overlay clips are contiguous
        // and in document order, so the element can simply keep rolling while
        // boundaries are reported as the clock passes each clip. Seeking to
        // clipBegin on every paragraph replayed the milliseconds that clip-end
        // detection had already overshot into the next clip — heard as a stutter on
        // the paragraph's first word ("me me"). Move the playhead only for a real
        // discontinuity: session start, a sentence skip, a scrub, a new audio file.
        const playhead = audio.currentTime;
        const alreadyRolling =
          playhead >= first.clipBegin - CLIP_CONTINUITY_TOLERANCE_SEC && playhead < first.clipEnd;
        // ...and the recording can be further along still. The native mobile
        // player runs in-process rather than in the WebView, so it keeps playing
        // while the WebView's main thread is stalled or its timers throttled (a
        // page-turn relayout, a section preload, the screen off) and the block
        // cursor — advanced by a JS poll of this clock — falls a paragraph or
        // more behind. Seeking back to clipBegin then replays audio the listener
        // has already heard. The recording is the master clock: leave it rolling
        // and let the marks catch up as the clip loop walks the passed pars.
        // Only clips strictly after the last one played count, so a deliberate
        // backward navigation — and a replay of the par just heard — still seeks.
        const ranPastWhileStalled =
          playhead >= first.clipEnd &&
          (this.#rolledInto === first.audioHref ||
            (this.#playedPar?.audioHref === first.audioHref &&
              first.clipBegin > this.#playedPar.clipBegin));
        // Back to A after B while the native player repeats the span: it has
        // jumped to A already and may be well into the span by now, if the
        // WebView fell behind it. Seeking would restart the span mid-way.
        const loop = this.#nativeLoopFor(audio, run.audioHref);
        const loopingNatively =
          runIndex === 0 &&
          loopedBack &&
          !!loop &&
          Math.abs(first.clipBegin - loop.begin) < 1e-3 &&
          playhead >= loop.begin - CLIP_CONTINUITY_TOLERANCE_SEC &&
          playhead < loop.end;
        if (
          requestedPosition !== null ||
          !(alreadyRolling || ranPastWhileStalled || loopingNatively)
        ) {
          await this.#sendClock(audio, requestedPosition ?? first.clipBegin);
        }
        if (!(await this.#playUnlessPaused(audio, signals))) return;
      } catch (e) {
        // A load is only aborted for a Stop; play() can be for other reasons.
        if (anyAborted(signals) || (!loaded && isDomError(e, 'AbortError'))) return;
        try {
          const recovered = await this.#recoverStream(first, droppedAt, signals, e);
          if (!recovered) return;
          ({ audio, tried } = recovered);
        } catch (error) {
          yield {
            code: 'error',
            message: error instanceof Error ? error.message : 'Narration unavailable',
          };
          return;
        }
      }

      for (const par of run.pars) {
        if (signal.aborted) {
          audio.pause();
          return;
        }
        this.#currentPar = par;
        this.#playedPar = par;
        this.#rolledInto = null;
        this.controller?.dispatchSpeakMark({
          offset: 0,
          name: par.markName,
          text: par.text,
          language: this.#lang,
        });
        yield { code: 'boundary', mark: par.markName, message: 'narration' };

        const sounding = () =>
          this.#waitUntil(audio, par.clipEnd, signal, run.audioHref, par.clipBegin);
        let outcome = await sounding();
        while (outcome === 'error') {
          const at = Math.min(Math.max(audio.currentTime, par.clipBegin), par.clipEnd);
          if (at - droppedAt > STREAM_RECOVERED_SEC) tried = 0;
          droppedAt = at;
          try {
            const failure = new Error('Narration playback failed');
            const recovered = await this.#recoverStream(par, at, signals, failure, tried);
            if (!recovered) return;
            ({ audio, tried } = recovered);
          } catch (e) {
            yield {
              code: 'error',
              message: e instanceof Error ? e.message : 'Narration playback failed',
            };
            return;
          }
          this.#playedPar = par;
          outcome = await sounding();
        }
        if (outcome === 'looped') this.#loopedBack = true;
        if (outcome === 'aborted') {
          audio.pause();
          return;
        }
        // Rolled on into the next queued file: the rest of this run was heard.
        if (outcome === 'ended' && this.#playedPast(audio, run.audioHref)) break;
        // The file ran out: nothing left of this block to play.
        if (outcome === 'ended') {
          audio.pause();
          yield { code: 'end', message: 'Narration finished' };
          return;
        }
      }
    }

    // The block's clips are done, but the recording continues into the next
    // paragraph, so the element keeps playing and the next block joins it in
    // progress. Pausing here — and again in the controller's pre-speak stop —
    // was putting a gap at every paragraph boundary, which on Android also costs
    // a buffer flush. The watchdog covers the case where no next block comes.
    if (this.#audio) this.#armHandover(this.#audio);
    yield { code: 'end', message: 'Narration finished' };
  }

  async pause(): Promise<boolean> {
    this.#setPaused(true);
    this.#cancelHandover();
    this.#audio?.pause();
    return true;
  }

  async resume(): Promise<boolean> {
    // The utterance held for this plays its clock itself.
    const held = this.#resumeWaiters.size > 0;
    this.#setPaused(false);
    // A position is queued for the next utterance (a picked line paused while
    // it loaded): that utterance seeks there and plays. Playing now would sound
    // where the element was first.
    if (held || this.#nextChunkPosition !== null) return true;
    await this.#audio?.play().catch(() => undefined);
    return true;
  }

  async stop(handover = false): Promise<void> {
    this.#setPaused(false);
    this.#currentPar = null;
    this.#recovering = null;
    // The controller hands over once more just before speak consumes the
    // queued offset. Only an explicit stop should discard that offset.
    if (!handover) this.#nextChunkPosition = null;
    // The element and its blob URL are kept: every paragraph advance calls
    // stop(), and re-fetching the chapter's audio each time would be absurd.
    if (handover && this.#audio && !this.#audio.paused) {
      // Handing over to the next utterance of the same recording: silencing the
      // element here is what the listener hears as a gap between paragraphs.
      this.#armHandover(this.#audio);
      return;
    }
    if (this.#player?.cancelsPendingLoads && !handover && this.#audioLoad) {
      // Stop a decoder still opening/scanning the recording immediately; no
      // clock has been published for pause() to stop yet.
      this.invalidatePlayback();
      return;
    }
    this.#cancelHandover();
    this.#audio?.pause();
  }

  setPrimaryLang(lang: string): void {
    this.#lang = lang || 'en';
  }

  async setRate(rate: number): Promise<void> {
    this.#rate = rate;
    // Await the native set-rate invoke: assigning playbackRate alone was
    // fire-and-forget, so stop→setRate→start (and live changes) raced play()
    // and left AVPlayer at the previous rate until the next voice switch.
    if (this.#audio) {
      await setClockRate(this.#audio, rate);
    } else if (this.#player?.supportsStreaming) {
      await this.#player.setRate(rate);
    }
  }

  async setPitch(_pitch: number): Promise<void> {
    // A recording has the narrator's pitch; nothing to set.
  }

  async setVoice(_voice: string): Promise<void> {
    // The narration is the voice.
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    return this.#voices();
  }

  async getVoices(_lang: string): Promise<TTSVoicesGroup[]> {
    return [
      {
        id: 'media-overlay',
        name: _('Narration'),
        engine: this.name,
        voices: this.#voices(),
      },
    ];
  }

  #voices(): TTSVoice[] {
    if (!this.#source) return [];
    return [{ id: MEDIA_OVERLAY_VOICE_ID, name: this.#narratorName(), lang: this.#lang }];
  }

  getGranularities(): TTSGranularity[] {
    // The recording's own sync granularity decides the unit; nothing to choose.
    return ['sentence'];
  }

  getCapabilities(): TTSCapabilities {
    return {
      // Media Overlays time whole elements. When the publisher marked words,
      // those elements ARE words and the sentence highlight is a word
      // highlight; interpolating within a clip would only invent drift.
      wordBoundaries: false,
      mediaClock: true,
      gapControl: false,
      liveRateChange: true,
      continuousTimeline: true,
      textHighlight: this.#source?.textHighlight !== false,
      // The next section's file is queued natively from its opening preload.
      ...(this.#player?.queuesNext ? { preloadsAudio: true } : {}),
      ...(this.#audio && (this.#audio === this.#player || this.#audio === this.#nativeTracks)
        ? { nativePlayout: true }
        : {}),
    };
  }

  setNextChunkPosition(seconds: number): void {
    this.#nextChunkPosition = Number.isFinite(seconds) ? Math.max(seconds, 0) : null;
  }

  getPendingChunkPosition(): number | null {
    return this.#nextChunkPosition;
  }

  getChunkPosition(markName?: string): number | null {
    // A paused seek still positions the transport before it starts playing.
    if (this.#nextChunkPosition !== null) return this.#nextChunkPosition;
    const playhead = this.#playhead(markName);
    if (!playhead) return null;
    const { clipBegin, clipEnd } = playhead.par;
    return Math.min(Math.max(playhead.at - clipBegin, 0), clipEnd - clipBegin);
  }

  // Where the recording is. Between two lines no clip is current: `markName`
  // then says which one the clock is parked in.
  #playhead(markName?: string): { par: NarrationPar; at: number } | null {
    if (this.#recovering) return this.#recovering;
    if (!this.#audio) return null;
    const at = this.#audio.currentTime;
    if (this.#currentPar) return { par: this.#currentPar, at };
    const par = markName ? this.#section?.parByMark(markName) : undefined;
    if (!par || (this.#audioHref && par.audioHref !== this.#audioHref)) return null;
    return at >= par.clipBegin && at <= par.clipEnd ? { par, at } : null;
  }

  getChunkProgress(): number | null {
    const playhead = this.#playhead();
    if (!playhead) return null;
    const { clipBegin, clipEnd } = playhead.par;
    const duration = clipEnd - clipBegin;
    if (duration <= 0) return null;
    const elapsed = playhead.at - clipBegin;
    return Math.min(Math.max(elapsed / duration, 0), 1);
  }

  async seekToChunkPosition(seconds: number): Promise<boolean> {
    const audio = this.#audio;
    const par = this.#currentPar;
    if (!audio || !par || this.#recovering) return false;
    const within = Math.min(Math.max(seconds, 0), par.clipEnd - par.clipBegin);
    await this.#sendClock(audio, par.clipBegin + within);
    return true;
  }

  getVoiceId(): string {
    return MEDIA_OVERLAY_VOICE_ID;
  }

  getSpeakingLang(): string {
    return this.#lang;
  }

  async shutdown(): Promise<void> {
    this.#setPaused(false);
    this.#playback.abort();
    this.#playback = new AbortController();
    this.#leaveLoadBehind();
    this.initialized = false;
    const player = this.#player;
    this.#player = null;
    void this.#releaseAudio();
    if (player) await player.shutdown();
    this.#currentPar = null;
    this.#recovering = null;
    this.#section = null;
    this.#source = null;
    this.#nextChunkPosition = null;
  }
}
