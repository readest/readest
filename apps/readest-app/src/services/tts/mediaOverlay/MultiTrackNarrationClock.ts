// One narration clock over a recording split into several media files.
//
// Audiobookshelf items carry a track list (per-file startOffset/duration) with
// chapters timed on the global timeline, and chapters routinely span files.
// MediaOverlayClient only wants "a clock for this href", so this presents the
// tracks as one continuous timeline: seeks land on the right file at the right
// offset, a file running out rolls into the next one, and only the last
// file's end surfaces as `ended`.

import type { NarrationClock } from './NarrationClock';

export interface NarrationTrack {
  url: string;
  startOffset: number; // global seconds at which this track starts
  duration: number; // seconds
}

// The per-track player the composite drives: HtmlAudioClock on the web, or the
// client's NativeNarrationPlayer wrapped so load() streams a URL.
export interface NarrationTrackPlayer extends NarrationClock {
  load(url: string, startAt: number): Promise<void>;
}

type ClockEvent = 'ended' | 'error' | 'timeupdate';

export class MultiTrackNarrationClock implements NarrationClock {
  readonly duration: number;

  #tracks: NarrationTrack[];
  #player: NarrationTrackPlayer;
  #index = -1;
  // Global position the clock reports while no track is loaded or a load is
  // still in flight, so a seek is visible before the media is ready.
  #target = 0;
  #pending: Promise<void> | null = null;
  // Monotonic counters so superseded loads/seeks and post-destroy completions
  // cannot overwrite newer state or trigger ghost playback.
  #loadSeq = 0;
  #loadedSeq = 0;
  #seekSeq = 0;
  #playSeq = 0;
  #endedDuringPending = false;
  #destroyed = false;
  #rate = 1;
  #userPaused = true;
  #listeners: Record<ClockEvent, Set<() => void>> = {
    ended: new Set(),
    error: new Set(),
    timeupdate: new Set(),
  };
  #onTrackEnded = () => {
    if (this.#destroyed) return;
    this.#advance();
  };
  #onTrackError = () => {
    if (this.#destroyed) return;
    // Snapshot the current position and clear #index so a subsequent play() or
    // seek() reloads the failed track instead of assuming it is still valid.
    this.#target = this.currentTime;
    this.#index = -1;
    this.#userPaused = true;
    this.#player.pause();
    this.#emit('error');
  };
  #onTimeUpdate = () => {
    if (this.#destroyed) return;
    this.#emit('timeupdate');
  };

  constructor(tracks: NarrationTrack[], player: NarrationTrackPlayer) {
    this.#tracks = [...tracks].sort((a, b) => a.startOffset - b.startOffset);
    this.#player = player;
    // Global endpoint, not the sum: a gap or overlap between offsets makes them
    // differ, and #locate clamps against this. Matches buildAbsPairingSource.
    this.duration = this.#tracks.length
      ? Math.max(...this.#tracks.map((track) => track.startOffset + track.duration))
      : 0;
    player.addEventListener('ended', this.#onTrackEnded);
    player.addEventListener('error', this.#onTrackError);
    player.addEventListener('timeupdate', this.#onTimeUpdate);
  }

  get currentTime(): number {
    const track = this.#tracks[this.#index];
    if (!track || this.#pending) return this.#target;
    const offset = Math.min(Math.max(this.#player.currentTime, 0), track.duration);
    return track.startOffset + offset;
  }

  set currentTime(seconds: number) {
    void this.seek(seconds).catch(() => {
      if (this.#destroyed) return;
      this.#userPaused = true;
      this.#emit('error');
    });
  }

  get playbackRate(): number {
    return this.#rate;
  }

  set playbackRate(rate: number) {
    void this.setRate(rate).catch(() => {});
  }

  get paused(): boolean {
    return this.#userPaused;
  }

  addEventListener(type: ClockEvent, fn: () => void): void {
    this.#listeners[type].add(fn);
  }

  removeEventListener(type: ClockEvent, fn: () => void): void {
    this.#listeners[type].delete(fn);
  }

  async seek(seconds: number): Promise<void> {
    if (this.#destroyed || this.#tracks.length === 0) return;
    const seekSeq = ++this.#seekSeq;
    const { index, offset } = this.#locate(seconds);
    if (index !== this.#index) {
      await this.#load(index, offset);
      return;
    }
    // #load sets the playhead to its own startAt when it settles; a seek issued
    // for the same track while that load is in flight would be overwritten, so
    // wait it out first (then re-derive, in case another seek switched tracks
    // or the in-flight load failed and cleared #index).
    while (this.#pending) {
      try {
        await this.#pending;
      } catch {
        // The failed load cleared #index; fall through so this seek can retry.
      }
      if (this.#destroyed || seekSeq !== this.#seekSeq) return;
      if (this.#locate(seconds).index !== this.#index) return this.seek(seconds);
    }
    if (this.#destroyed || seekSeq !== this.#seekSeq) return;
    this.#target = this.#tracks[index]!.startOffset + offset;
    if (this.#player.seek) await this.#player.seek(offset);
    else this.#player.currentTime = offset;
  }

  async play(): Promise<void> {
    if (this.#destroyed || this.#tracks.length === 0) return;
    const playSeq = ++this.#playSeq;
    this.#userPaused = false;
    if (this.#index < 0) {
      const { index, offset } = this.#locate(this.#target);
      const loadSeq = this.#loadSeq + 1;
      try {
        await this.#load(index, offset);
      } catch (err) {
        if (playSeq === this.#playSeq && loadSeq === this.#loadSeq) this.#userPaused = true;
        throw err;
      }
      return;
    }
    if (this.#pending) {
      let loadSeq = this.#loadSeq;
      try {
        while (this.#pending) {
          const pending = this.#pending;
          loadSeq = this.#loadSeq;
          await pending;
          if (this.#destroyed || this.#userPaused || playSeq !== this.#playSeq) return;
        }
        if (this.#index < 0) {
          const { index, offset } = this.#locate(this.#target);
          loadSeq = this.#loadSeq + 1;
          await this.#load(index, offset);
          return;
        }
        if (!this.#player.paused) return;
      } catch (err) {
        if (playSeq === this.#playSeq && loadSeq === this.#loadSeq) this.#userPaused = true;
        throw err;
      }
    }
    if (this.#destroyed || this.#userPaused || playSeq !== this.#playSeq) return;
    const loadSeq = this.#loadSeq;
    try {
      await this.#player.play();
    } catch (err) {
      if (playSeq === this.#playSeq && loadSeq === this.#loadSeq) this.#userPaused = true;
      throw err;
    }
  }

  pause(): void {
    this.#playSeq += 1;
    this.#userPaused = true;
    this.#player.pause();
  }

  async setRate(rate: number): Promise<void> {
    this.#rate = rate;
    if (this.#destroyed) return;
    if (this.#player.setRate) await this.#player.setRate(rate);
    else this.#player.playbackRate = rate;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#loadSeq += 1;
    this.#seekSeq += 1;
    this.#endedDuringPending = false;
    this.pause();
    this.#listeners.ended.clear();
    this.#listeners.error.clear();
    this.#listeners.timeupdate.clear();
    this.#player.removeEventListener('ended', this.#onTrackEnded);
    this.#player.removeEventListener('error', this.#onTrackError);
    this.#player.removeEventListener('timeupdate', this.#onTimeUpdate);
    this.#player.destroy?.();
  }

  #locate(globalSec: number): { index: number; offset: number } {
    const clamped = Math.max(0, Math.min(globalSec, this.duration));
    let index = 0;
    for (let i = 1; i < this.#tracks.length; i += 1) {
      if (this.#tracks[i]!.startOffset <= clamped) index = i;
    }
    const track = this.#tracks[index]!;
    const offset = Math.max(0, Math.min(clamped - track.startOffset, track.duration));
    return { index, offset };
  }

  async #load(index: number, offset: number): Promise<void> {
    const track = this.#tracks[index]!;
    const seq = ++this.#loadSeq;
    this.#endedDuringPending = false;
    this.#index = index;
    this.#target = track.startOffset + offset;
    let shouldAdvance = false;
    let pending!: Promise<void>;
    pending = (async () => {
      try {
        await this.#player.load(track.url, offset);
        // A later seek, reload, or destroy may have taken over while this track
        // was loading; it owns the player now.
        if (this.#destroyed || seq !== this.#loadSeq) return;
        this.#loadedSeq = seq;
        await this.setRate(this.#rate);
        if (this.#destroyed || seq !== this.#loadSeq) return;
        if (!this.#userPaused) await this.#player.play();
        if (!this.#destroyed && seq === this.#loadSeq && this.#endedDuringPending) {
          shouldAdvance = true;
        }
      } catch (err) {
        // Swallow superseded or post-destroy load rejections silently.
        if (this.#destroyed || seq !== this.#loadSeq) return;
        // Clear #index and pause on active load failure so the next seek() or
        // play() retries loading instead of assuming the track is loaded.
        this.#index = -1;
        this.#userPaused = true;
        this.#player.pause();
        throw err;
      } finally {
        if (this.#pending === pending) {
          this.#pending = null;
          this.#endedDuringPending = false;
        }
      }
      if (shouldAdvance && !this.#destroyed && seq === this.#loadSeq) {
        this.#advance();
      }
    })();
    this.#pending = pending;
    await pending;
  }

  #advance(): void {
    if (this.#destroyed || this.#index < 0) return;
    if (this.#pending) {
      if (this.#loadedSeq === this.#loadSeq) {
        this.#endedDuringPending = true;
      }
      return;
    }
    if (this.#index < this.#tracks.length - 1) {
      void this.#load(this.#index + 1, 0).catch(() => {
        if (this.#destroyed) return;
        this.#userPaused = true;
        this.#emit('error');
      });
      return;
    }
    this.#userPaused = true;
    this.#emit('ended');
  }

  #emit(type: ClockEvent): void {
    for (const fn of [...this.#listeners[type]]) fn();
  }
}
