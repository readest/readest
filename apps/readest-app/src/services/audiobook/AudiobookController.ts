// The streaming audiobook playback engine. Implements the PlaybackSource seam
// (src/services/playback/playbackSource.ts) so ttsMediaBridge and
// TTSSessionManager — written against TTSController — drive audiobook
// playback unchanged: same events, same state machine, same 'stopped'-is-
// transit invariant.
//
// A clock (AudiobookClock) owns the actual media element; this controller
// only ever talks to it through that narrow interface, which is what lets
// tests substitute a fake clock instead of a real HTMLAudioElement.

import { AudiobookTimeline } from './AudiobookTimeline';
import type { AudiobookClock } from './AudiobookClock';
import type {
  PlaybackInfo,
  PlaybackSource,
  PlaybackState,
} from '@/services/playback/playbackSource';
import type { ABSChapter, ABSTrack } from '@/types/audiobookshelf';
import type { TTSMark } from '@/services/tts/types';
import { eventDispatcher } from '@/utils/event';
import i18n from '@/i18n/i18n';
import { SKIP_BACKWARD_SEC, SKIP_FORWARD_SEC } from '@/services/playback/playbackSource';

// A toast shows its message as it is, so it is translated here.
const _ = (key: string) => i18n.t(key, { defaultValue: key });

// How often 'tts-speak-mark' is re-emitted while playing, so the lock-screen
// position stays honest even when the rate isn't 1 (mirrors the TTS bridge's
// need for a fresh mark to update its position state).
const TICK_INTERVAL_MS = 15_000;

// One automatic resume after a transient clock error (dropped stream, rotated
// token, network blip), fired this long after the error hit while playing.
const ERROR_RETRY_MS = 3_000;

// A repeat error within this far of the previous one counts as the same
// still-broken episode and does not re-arm the auto-retry, so a persistently
// broken stream doesn't retry (and toast) forever. A stream that recovers and
// plays at least this much before dropping again gets a fresh retry. Measured
// in audio, not time: a stall takes a while to be noticed (#9452).
const ERROR_RECOVERY_SEC = 30;

export interface AudiobookSource {
  itemId: string;
  /**
   * Podcast episode id when this source plays a single episode; undefined
   * for whole-audiobook playback. Carried here (not just passed to the
   * syncer) so a live session's episode can be read back off its controller
   * via getEpisodeId() - openAudiobookSession's reuse check needs that to
   * tell "same episode, reuse" from "different episode, replace" apart.
   */
  episodeId?: string;
  title: string;
  author: string;
  tracks: ABSTrack[];
  chapters: ABSChapter[];
  /**
   * Resolve a track contentUrl to a playable absolute URL (adds ?token=;
   * routed through the loopback media proxy on native, see mediaProxy.ts).
   */
  resolveUrl: (contentPath: string) => string;
  /** Global seconds to resume from. */
  startAt: number;
}

export interface AudiobookProgressHooks {
  onPlay?: () => void;
  onPause?: (positionSec: number) => void;
  onTick?: (positionSec: number) => void; // ~ every 15s while playing
  onSeek?: (positionSec: number) => void;
  // Shutdown / natural end. Null when no track ever loaded: there is no
  // position to save, and the listener's progress must stay as it was (#8872).
  // `ended` only when the last track played to its end.
  onEnd?: (positionSec: number | null, ended?: boolean) => void;
}

export class AudiobookController extends EventTarget implements PlaybackSource {
  readonly kind = 'audiobook' as const;
  readonly isViewAttached = false;
  // Standing preference: pause at the end of the current chapter instead of
  // rolling into the next one. Sticky across chapter boundaries until the
  // caller flips it back off.
  stopAtChapterEnd = false;

  #source: AudiobookSource;
  #clock: AudiobookClock;
  #hooks: AudiobookProgressHooks | undefined;
  #timeline: AudiobookTimeline;
  // Tracks/chapters sorted the same way AudiobookTimeline sorts them
  // internally, so the array indices locate()/chapterAt() hand back line up.
  #tracks: ABSTrack[];
  #chapters: ABSChapter[];
  #trackIndex = 0;
  #state: PlaybackState = 'stopped';
  #terminated = false;
  #started = false;
  // A track load has landed. Until then the clock reads 0, not the position.
  #loaded = false;
  // The clock load in flight, if any: whether it landed, or another took over.
  #loading: Promise<boolean> | null = null;
  #dropLoad: (() => void) | null = null;
  // Where it puts the listener. Until it lands the clock reads 0, or the last
  // track's time (#8957). A seek within its track moves this. After a failed
  // load, this is the place to retry.
  #loadingAt = 0;
  // The clock holds the track that was asked for last.
  #ready = false;
  // Counts pause() calls, so start() can tell one landed while it awaited play().
  #pauses = 0;
  // Position to resume from after a transient clock error; also doubles as
  // the "did the last start() follow an error" flag (non-null = yes).
  #errorResumeAt: number | null = null;
  // Position of the last clock 'error', used to gate auto-retry re-arm.
  #lastErrorPos: number | null = null;
  #lastChapter: ABSChapter | null = null;
  #tickTimer: ReturnType<typeof setInterval> | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * How much of the track is downloaded, while one that can't be streamed is
   * (-1 when its size is unknown). 'tts-download-progress' tells of a change.
   */
  #downloadPercent: number | null = null;

  #onEnded = (): void => {
    // With a load in flight, that was the end of the track it replaces.
    if (this.#terminated || this.#loading) return;
    const lastIndex = this.#tracks.length - 1;
    if (this.#trackIndex >= lastIndex) {
      this.#finish('ended');
      return;
    }
    const track = this.#tracks[this.#trackIndex + 1];
    if (!track) {
      this.#finish('ended');
      return;
    }
    this.#trackIndex += 1;
    void this.#loadClock(track, 0)
      .then((landed) => {
        if (!landed) return;
        this.#setNext();
        // A pause() (or another 'error') landing between load() and its
        // resolution must not resume playback out from under it: the bridge's
        // directional pause handler only acts when state is 'playing', so
        // resuming here regardless would strand the lock-screen pause button
        // as a no-op over live audio.
        if (this.#terminated || this.#state !== 'playing') return;
        void this.#clock.play();
      })
      .catch(() => this.#interrupt(this.#loadingAt));
  };

  // The clock played on into the next track itself (#8686).
  #onAdvance = (): void => {
    if (this.#terminated || this.#trackIndex >= this.#tracks.length - 1) return;
    this.#trackIndex += 1;
  };

  #onError = (): void => this.#interrupt(this.#position());

  /** Stop at `pos` after an error there. The next start() loads it again. */
  #interrupt(pos: number): void {
    if (this.#terminated) return;
    // A start() under way must not go on to play: a track can fail right after
    // it has loaded.
    this.#pauses++;
    const wasPlaying = this.#state === 'playing';
    const { undecodable } = this.#clock;
    const recovered =
      this.#lastErrorPos === null || Math.abs(pos - this.#lastErrorPos) >= ERROR_RECOVERY_SEC;
    this.#lastErrorPos = pos;
    this.#errorResumeAt = pos;
    this.#stopTicking();
    this.#clock.pause();
    this.#setState('paused');
    this.#hooks?.onPause?.(pos);
    eventDispatcher.dispatch('toast', {
      message: undecodable
        ? _("This audio file can't be played")
        : _('Playback interrupted, tap play to retry'),
      type: 'error',
    });
    if (undecodable) {
      this.#cancelRetry();
    } else if (wasPlaying && recovered && !this.#retryTimer) {
      this.#retryTimer = setTimeout(() => {
        this.#retryTimer = null;
        void this.start();
      }, ERROR_RETRY_MS);
    }
  }

  #cancelRetry(): void {
    if (!this.#retryTimer) return;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  #onTimeUpdate = (): void => {
    if (this.#terminated) return;
    const chapter = this.#timeline.chapterAt(this.#position());
    if (chapter === this.#lastChapter) return;
    this.#emitMark();
    if (this.stopAtChapterEnd) {
      void this.pause();
    }
  };

  constructor(source: AudiobookSource, clock: AudiobookClock, hooks?: AudiobookProgressHooks) {
    super();
    this.#source = source;
    this.#clock = clock;
    this.#hooks = hooks;
    this.#tracks = [...source.tracks].sort((a, b) => a.startOffset - b.startOffset);
    this.#chapters = [...source.chapters].sort((a, b) => a.start - b.start);
    this.#timeline = new AudiobookTimeline(source.tracks, source.chapters);
    this.#clock.addEventListener('ended', this.#onEnded);
    this.#clock.addEventListener('error', this.#onError);
    this.#clock.onStall = this.#onError;
    this.#clock.addEventListener('timeupdate', this.#onTimeUpdate);
    this.#clock.addEventListener('advance', this.#onAdvance);
  }

  get state(): PlaybackState {
    return this.#state;
  }

  get terminated(): boolean {
    return this.#terminated;
  }

  get rate(): number {
    return this.#clock.playbackRate;
  }

  get downloadPercent(): number | null {
    return this.#downloadPercent;
  }

  setDownloadPercent(percent: number | null): void {
    if (percent === this.#downloadPercent) return;
    this.#downloadPercent = percent;
    this.dispatchEvent(new CustomEvent('tts-download-progress'));
  }

  // Not after a clock error: start() reloads the track before playing it.
  get nativePlayout(): boolean {
    return this.#clock.nativePlayout === true && this.#errorResumeAt === null;
  }

  async start(): Promise<void> {
    this.#cancelRetry();
    // A pause made from here on holds: while the track loads, or in play(),
    // which after a native resume reads where the audio got to, and can raise a
    // chapter stop (#8141).
    const pauses = this.#pauses;
    if (!this.#started) {
      this.#started = true;
      try {
        await this.#loadGlobal(this.#source.startAt);
      } catch {
        if (!this.#terminated) {
          eventDispatcher.dispatch('toast', {
            message: this.#clock.undecodable
              ? _("This audio file can't be played")
              : _('Failed to load the audiobook.'),
            type: 'error',
          });
        }
        // Unrecoverable setup failure (e.g. the initial resolveUrl/load
        // rejects) — unlike a transient clock 'error' mid-playback, there is
        // no position to resume from, so the session ends.
        this.#finish('error');
        return;
      }
    } else if (this.#errorResumeAt !== null) {
      // Resuming after a transient error: reload so resolveUrl runs again
      // (covers a rotated auth token) at the position the error caught us at.
      const resumeAt = this.#errorResumeAt;
      this.#errorResumeAt = null;
      try {
        await this.#loadGlobal(resumeAt);
      } catch {
        this.#interrupt(this.#loadingAt);
        return;
      }
    }
    // Nothing to play yet: another start() loads the track, or a seek took over.
    // Whatever started the load handles its failure.
    while (this.#loading) await this.#loading.catch(() => {});
    if (!this.#ready) return;
    // Shut down while the track loaded: playing now would take the player from
    // whatever has it since.
    if (this.#terminated || this.#pauses !== pauses) return;
    try {
      await this.#clock.play();
    } catch {
      if (this.#terminated || this.#pauses !== pauses) return;
      // Chrome's autoplay policy rejects play() outright without ever firing
      // an element 'error' event, so #onError never runs: an unhandled
      // rejection escaped and the UI kept showing "playing" over silence.
      // Land in 'paused' instead — the play button comes back and the user's
      // tap is a gesture the policy accepts.
      this.#setState('paused');
      return;
    }
    if (this.#terminated || this.#pauses !== pauses) return;
    this.#setState('playing');
    this.#startTicking();
    this.#emitMark();
    this.#hooks?.onPlay?.();
  }

  async pause(): Promise<void> {
    this.#pauses++;
    const pos = this.#position();
    this.#stopTicking();
    this.#clock.pause();
    this.#setState('paused');
    this.#hooks?.onPause?.(pos);
  }

  async forward(byMark?: boolean): Promise<void> {
    await this.#seek(
      byMark
        ? this.#position() + SKIP_FORWARD_SEC
        : this.#timeline.nextChapterStart(this.#position()),
    );
  }

  async backward(byMark?: boolean): Promise<void> {
    await this.#seek(
      byMark
        ? this.#position() - SKIP_BACKWARD_SEC
        : this.#timeline.prevChapterStart(this.#position()),
    );
  }

  async setRate(rate: number): Promise<void> {
    this.#clock.playbackRate = rate;
    if (!this.#terminated) {
      this.dispatchEvent(new CustomEvent('tts-rate-change', { detail: { rate } }));
    }
  }

  async seekToTime(seconds: number): Promise<void> {
    await this.#seek(seconds);
  }

  // A null target is nowhere to go.
  async #seek(seconds: number | null): Promise<void> {
    if (seconds === null || this.#terminated) return;
    const clamped = Math.max(0, Math.min(seconds, this.#timeline.duration));
    const { trackIndex, offset } = this.#timeline.locate(clamped);
    // After an error the clock has no track to move in, and the place to retry
    // is where the listener goes now.
    const failed = this.#errorResumeAt !== null;
    this.#errorResumeAt = null;
    if (trackIndex !== this.#trackIndex || failed) {
      try {
        if (!(await this.#loadGlobal(clamped))) return;
      } catch {
        this.#interrupt(this.#loadingAt);
        return;
      }
    } else if (this.#loading) {
      this.#loadingAt = this.#timeline.toGlobal(trackIndex, offset);
      if (!(await this.#loading.catch(() => false))) return;
    } else {
      this.#clock.currentTime = offset;
    }
    if (this.#terminated) return;
    if (this.#state === 'playing') {
      await this.#clock.play();
    }
    this.#emitMark();
    this.#hooks?.onSeek?.(this.#position());
  }

  async ensureTimeline(): Promise<AudiobookTimeline> {
    return this.#timeline;
  }

  supportsPlaybackInfo(): boolean {
    return true;
  }

  getPlaybackInfo(): PlaybackInfo | null {
    return {
      position: this.#position(),
      duration: this.#timeline.duration,
      measuredFraction: 1,
    };
  }

  getCurrentChapter(): ABSChapter | null {
    return this.#timeline.chapterAt(this.#position());
  }

  getChapters(): ABSChapter[] {
    return this.#chapters;
  }

  /** Podcast episode id this session is playing, if any. See AudiobookSource.episodeId. */
  getEpisodeId(): string | undefined {
    return this.#source.episodeId;
  }

  /**
   * The source title: an episode title when playing a single podcast
   * episode, the book title otherwise (see openAudiobookSession, which sets
   * AudiobookSource.title accordingly). Lets the player route show the
   * right heading without threading episode data through separately.
   */
  getTitle(): string {
    return this.#source.title;
  }

  async seekToChapter(index: number): Promise<void> {
    const chapter = this.#chapters[index];
    if (!chapter) return;
    await this.seekToTime(chapter.start);
  }

  detachView(): void {
    // Audiobook playback has no attached view to detach.
  }

  async shutdown(): Promise<void> {
    if (!this.#terminated) {
      this.#hooks?.onEnd?.(this.#endPosition());
    }
    this.#terminated = true;
    this.#stopTicking();
    this.#cancelRetry();
    this.#clock.removeEventListener('ended', this.#onEnded);
    this.#clock.removeEventListener('error', this.#onError);
    this.#clock.removeEventListener('timeupdate', this.#onTimeUpdate);
    this.#clock.removeEventListener('advance', this.#onAdvance);
    this.#clock.destroy();
  }

  #position(): number {
    // After an error the clock may still stand in the track before.
    if (this.#errorResumeAt !== null) return this.#errorResumeAt;
    if (this.#loading) return this.#loadingAt;
    return this.#timeline.toGlobal(this.#trackIndex, this.#clock.currentTime);
  }

  #endPosition(): number | null {
    return this.#loaded ? this.#position() : null;
  }

  /** False when another load took over: see #loadClock(). */
  async #loadGlobal(sec: number): Promise<boolean> {
    const { trackIndex, offset } = this.#timeline.locate(sec);
    const track = this.#tracks[trackIndex];
    if (!track) return false;
    this.#trackIndex = trackIndex;
    // A load means the clock now holds a real position, whether it came from
    // start() or a seek before start() was ever called. Marking #started here
    // (not just in start()) lets a pre-start seekToTime() survive: without
    // it, the next start() would see #started still false and reload
    // source.startAt over the seek.
    this.#started = true;
    if (!(await this.#loadClock(track, offset))) return false;
    this.#loaded = true;
    this.#setNext();
    return true;
  }

  #setNext(): void {
    if (!this.#clock.setNext) return;
    const next = this.#tracks
      .slice(this.#trackIndex + 1)
      .map((track) => this.#source.resolveUrl(track.contentUrl));
    void this.#clock.setNext(next).catch(() => {});
  }

  /**
   * Put the clock into a track. A track can take minutes to download, so a load
   * doesn't wait for the one before it, which resolves to false at once (#9484).
   */
  async #loadClock(track: ABSTrack, offset: number): Promise<boolean> {
    this.#dropLoad?.();
    this.#ready = false;
    this.#loadingAt = track.startOffset + offset;
    const loading = Promise.race([
      this.#clock.load(this.#source.resolveUrl(track.contentUrl), offset).then(() => true),
      new Promise<false>((resolve) => (this.#dropLoad = () => resolve(false))),
    ]);
    this.#loading = loading;
    try {
      if (!(await loading)) return false;
      const at = this.#loadingAt - track.startOffset;
      if (at !== offset && !this.#terminated) this.#clock.currentTime = at;
      this.#ready = true;
      return true;
    } finally {
      if (this.#loading === loading) this.#loading = null;
    }
  }

  #setState(next: PlaybackState): void {
    if (this.#state === next) return;
    this.#state = next;
    queueMicrotask(() => {
      this.dispatchEvent(new CustomEvent('tts-state-change', { detail: { state: next } }));
    });
  }

  #emitMark(): void {
    const chapter = this.#timeline.chapterAt(this.#position());
    const index = chapter ? this.#chapters.indexOf(chapter) : -1;
    const mark: TTSMark = {
      offset: 0,
      name: `chapter-${index}`,
      text: chapter?.title ?? this.#source.title,
      language: '',
    };
    this.#lastChapter = chapter;
    this.dispatchEvent(new CustomEvent('tts-speak-mark', { detail: mark }));
  }

  #startTicking(): void {
    if (this.#tickTimer) return;
    this.#tickTimer = setInterval(() => {
      const pos = this.#position();
      this.#hooks?.onTick?.(pos);
      this.#emitMark();
      // An Audiobookshelf URL carries a token that expires within the hour,
      // and the player starts the next track with the URL it holds.
      this.#setNext();
    }, TICK_INTERVAL_MS);
  }

  #stopTicking(): void {
    if (this.#tickTimer) {
      clearInterval(this.#tickTimer);
      this.#tickTimer = null;
    }
  }

  #finish(reason: 'ended' | 'error'): void {
    if (this.#terminated) return;
    this.#stopTicking();
    this.#cancelRetry();
    this.#clock.pause();
    this.#setState('stopped');
    this.#terminated = true;
    if (reason === 'ended') this.#hooks?.onEnd?.(this.#timeline.duration, true);
    else this.#hooks?.onEnd?.(this.#endPosition());
    const { undecodable } = this.#clock;
    queueMicrotask(() => {
      this.dispatchEvent(new CustomEvent('tts-session-ended', { detail: { reason, undecodable } }));
    });
  }
}

// Kind is the only discriminator on a live PlaybackSource, never `instanceof`
// (mirrors asTTSController in TTSSessionManager.ts) - narrows a session's
// controller for the player route and NowPlayingBar's tap-through routing.
export const asAudiobookController = (
  source: PlaybackSource | null | undefined,
): AudiobookController | null =>
  source && source.kind === 'audiobook' ? (source as AudiobookController) : null;
