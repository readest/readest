// Session-scoped media-session ownership for TTS.
//
// The lock screen is the primary surface for background TTS: metadata,
// position state, and transport handlers must keep working after the reader
// (and its hooks) unmount. This bridge binds to a PlaybackSource directly —
// its listeners ride controller events, not React lifecycles — and is the
// SOLE owner of media-session handlers from the moment a session starts.
//
// The silent keep-alive element lives here too: in browsers it unlocks
// WebAudio against the iOS mute switch, hosts navigator.mediaSession where a
// playing HTMLMediaElement is required (iOS lock screen, desktop Chromium
// media keys), and must survive hook unmount for a detached session.

import { eventDispatcher } from '@/utils/event';
import { MEDIA_HIGHLIGHT_KEY } from '@/utils/shortcutKeys';
import { buildTTSMediaMetadata } from '@/utils/ttsMetadata';
import { readWebCover } from '@/services/webBookCovers';
import { fetchImageAsBase64 } from '@/utils/image';
import { getMediaSession, TauriMediaSession, type PlaybackState } from '@/libs/mediaSession';
import { isTauriAppPlatform } from '@/services/environment';
import { notifyCarPlayState } from './carPlaySession';
import { SILENCE_DATA } from './TTSData';
import { setKeepAliveNativePlayout } from './WebAudioPlayer';
import {
  resumePlayback,
  SKIP_BACKWARD_SEC,
  SKIP_FORWARD_SEC,
  type PlaybackSource,
} from '@/services/playback/playbackSource';
import type { TTSMark, TTSMediaMetadataMode } from './types';

export interface TTSMediaBridgeMeta {
  bookKey: string;
  title: string;
  author: string;
  coverImageUrl: string | null;
  metadataMode: TTSMediaMetadataMode;
  // In chapter mode, put "Book · Author" on the artist line: Android's media
  // controls show only the title and artist, never the album. Read Aloud sets
  // it; audiobooks keep the author alone there.
  nameBookWithAuthor?: boolean;
  // False when this session's audio plays through a WebView media element, so
  // the native media session leaves audio focus alone — see
  // MediaSessionState.ownsAudioFocus. Defaults to true: TTS (WebAudio or the
  // platform engine) and native narration render outside the WebView.
  ownsAudioFocus?: boolean;
  // Live section label while the reader is mounted; returns undefined when
  // the supplying hook is dead (headless) — the bridge then keeps the last
  // known label rather than freezing on a stale store read.
  getSectionLabel?: () => string | undefined;
}

// ---------------------------------------------------------------------------
// Keep-alive element (module-scoped: outlives hooks by design).

let unblockerAudio: HTMLAudioElement | null = null;

// This enables WebAudio to play even when the mute toggle switch is ON.
export const unblockAudio = (): void => {
  // iOS Tauri: never create the element. TTS audio plays NATIVELY there
  // (NativeAudioPlayer -> app-process AVPlayer; AVSpeechSynthesizer for
  // system voices), so the app's own .playback session provides Now Playing
  // and mute-switch immunity, and WebKit must be kept OUT of the media
  // picture: a playing HTMLMediaElement (or a WebAudio page declared
  // 'playback' via navigator.audioSession) makes WebKit register its own
  // now-playing client — a bare "localhost" card with dead buttons that
  // fights the native session.
  //
  // Desktop Tauri: the plugin drives the OS media controls, so the element
  // has nothing to host, and on Windows it would register WebView2's own
  // media session next to the native one.
  //
  // Android Tauri: the native media service owns media keys and audio focus,
  // and wry turns off the WebView's gesture requirement for media. A playing
  // element makes Chromium request transient audio focus for the WebView,
  // which knocks the service into a ducked state; a navigation prompt then
  // only ducks the WebView, and the speech talks over it instead of pausing
  // (#7819).
  if (isTauriAppPlatform()) return;
  if (unblockerAudio) return;
  unblockerAudio = document.createElement('audio');
  unblockerAudio.setAttribute('x-webkit-airplay', 'deny');
  unblockerAudio.addEventListener('play', () => {
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = null;
    }
  });
  unblockerAudio.preload = 'auto';
  unblockerAudio.loop = true;
  unblockerAudio.src = SILENCE_DATA;
  // jsdom's play() returns undefined; browsers return a promise that rejects
  // under autoplay policy outside a user gesture. The keep-alive is
  // best-effort: the production path calls this inside the tts-speak gesture
  // handler, and a rejection must not surface as an unhandled rejection.
  const playing = unblockerAudio.play() as Promise<void> | undefined;
  playing?.catch((err) => {
    console.warn('Keep-alive audio blocked:', err);
  });
};

export const releaseUnblockAudio = (): void => {
  if (!unblockerAudio) return;
  try {
    unblockerAudio.pause();
    unblockerAudio.currentTime = 0;
    unblockerAudio.removeAttribute('src');
    unblockerAudio.src = '';
    unblockerAudio.load();
    unblockerAudio = null;
    console.log('Unblock audio released');
  } catch (err) {
    console.warn('Error releasing unblock audio:', err);
  }
};

// ---------------------------------------------------------------------------

type BridgeMediaSession = TauriMediaSession | MediaSession;

export class TTSMediaBridge {
  #resolveMediaSession: () => BridgeMediaSession | null;
  #mediaSession: BridgeMediaSession | null = null;
  #controller: PlaybackSource | null = null;
  #meta: TTSMediaBridgeMeta | null = null;
  // Cover fetched once per bind as a data URL. iOS navigator.mediaSession only
  // renders lock-screen / CarPlay artwork from a fetchable URL, and the book
  // cover is often a blob/tauri URL the media session can't load; a data URL
  // always resolves. The web path re-sends it on every update (each is a full
  // replace); the native path pushes it once — see #pushArtwork.
  #coverArtwork = '/icon.png';
  // Push artwork on the first native metadata write after a bind. Later mark
  // updates omit it: Swift merges into the existing nowPlayingInfo, so the
  // cover survives, and re-decoding a multi-MB base64 image per sentence does
  // not. Sending artwork: '' instead is what used to wipe the cover — empty
  // string is truthy for the WebKit mirror and non-nil for Swift's optional.
  #pushArtwork = true;
  #bindingId = 0;
  #lastSectionLabel: string | undefined;
  #previousSectionLabel: string | undefined;
  #onSpeakMark: ((e: Event) => void) | null = null;
  #onStateChange: ((e: Event) => void) | null = null;
  #onRateChange: ((e: Event) => void) | null = null;
  // A nexttrack/previoustrack from the car (or lock screen) makes the
  // controller stop() then advance a paragraph — a ~1s round trip. While it
  // is in flight the controller churns (stop -> transient paused, timeline
  // reset), which otherwise reaches the car as a pause flicker / progress
  // reset with no track change: "the forward button does not work". #skipping
  // holds an optimistic playing state and swallows that churn until the next
  // segment's mark lands (or a safety timeout fires).
  #skipping = false;
  #pendingPositionRefresh = false;
  #skipTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(resolveMediaSession: () => BridgeMediaSession | null = getMediaSession) {
    this.#resolveMediaSession = resolveMediaSession;
  }

  get isBound(): boolean {
    return this.#controller !== null;
  }

  refreshPlaybackState(controller: PlaybackSource): void {
    if (this.#controller !== controller) return;
    if (
      this.#skipping &&
      this.#mediaSession instanceof TauriMediaSession &&
      !controller.terminated
    ) {
      void this.#mediaSession.updatePlaybackState({
        playing: true,
        canHighlightPassage: this.#canHighlightPassage(controller),
      });
      return;
    }
    void this.#updatePlaybackState();
  }

  async bind(controller: PlaybackSource, meta: TTSMediaBridgeMeta): Promise<void> {
    if (this.#controller === controller) {
      // Re-bind on adopt: refresh the meta (new bookKey / live label source)
      // without re-registering listeners or re-activating the session.
      this.#meta = meta;
      return;
    }
    this.unbind();
    const bindingId = ++this.#bindingId;
    this.#controller = controller;
    this.#meta = meta;
    this.#mediaSession = this.#resolveMediaSession();
    if (!this.#mediaSession) return;
    // bind() awaits below (cover fetch, setActive), during which a concurrent
    // unbind() (e.g. a stop during startup) nulls #mediaSession. Use the
    // captured session for the awaited calls so they can't deref null, then
    // bail before wiring handlers onto a torn-down session (READEST-1A).
    const mediaSession = this.#mediaSession;
    // Install directional handlers before any native activation await. Cold
    // Android Auto speech may already be audible while the WebView takes over;
    // without handlers in this window the first Pause updates the car icon but
    // leaves the controller speaking.
    this.#registerActionHandlers();

    if (mediaSession instanceof TauriMediaSession) {
      // Foreground ownership is the startup-critical path. Artwork conversion
      // can be slow and must never delay Android's active media service.
      await mediaSession.setActive({
        active: true,
        sessionId: meta.bookKey,
        ownsAudioFocus: meta.ownsAudioFocus ?? true,
        foregroundServiceTitle: meta.title,
        foregroundServiceText: meta.author,
        // bookKey is `${hash}-${uniqueId()}`; the hash alone addresses the book
        // for a readest://book/{hash} resume deep link from the car.
        bookHash: meta.bookKey.split('-')[0],
        bookTitle: meta.title,
        bookAuthor: meta.author,
      });
      if (this.#bindingId !== bindingId || this.#mediaSession !== mediaSession) return;
      await mediaSession.updateMetadata({
        title: meta.title,
        artist: meta.author,
        album: meta.title,
      });
    }

    if (this.#bindingId !== bindingId || this.#mediaSession !== mediaSession) return;

    // Mirror the session onto CarPlay (iOS only; no-op elsewhere).
    void notifyCarPlayState({ active: true, title: meta.title, author: meta.author });

    this.#onSpeakMark = (e: Event) => {
      const mark = (e as CustomEvent<TTSMark>).detail;
      // Only end the hold once the skipped-to segment is actually playing. A
      // stray mark from the aborted segment (stop() during forward/backward)
      // would otherwise clear the hold early and let the position push below
      // surface a paused/stale state — the residual backward flicker.
      if (this.#controller?.state === 'playing') this.#endSkip();
      void this.#updateMetadata(mark);
      void this.#updatePositionState();
    };
    this.#onStateChange = () => {
      void this.#updatePlaybackState();
      // Pause/resume must also refresh the timeline. The scrubber's playbackRate
      // and frozen position only change on state transitions, not on marks — the
      // media session updated solely on tts-speak-mark, so a mid-sentence pause
      // never reached the car/lock screen (stale play icon, a timeline that kept
      // running). This pushes the paused rate/position immediately.
      // Transit 'stopped' (every paragraph advance) must NOT push: it reads a
      // non-playing state and its rate-0 write races the follow-up 'playing'
      // write — landing last, it left CarPlay showing paused with a frozen
      // clock while audio kept playing.
      const ctrl = this.#controller;
      if (ctrl && !(ctrl.state === 'stopped' && !ctrl.terminated)) {
        void this.#updatePositionState();
      }
    };
    this.#onRateChange = () => {
      const ctrl = this.#controller;
      if (!ctrl || (ctrl.state === 'stopped' && !ctrl.terminated)) return;
      if (this.#skipping) {
        this.#pendingPositionRefresh = true;
        return;
      }
      void this.#updatePositionState();
    };
    controller.addEventListener('tts-speak-mark', this.#onSpeakMark);
    controller.addEventListener('tts-state-change', this.#onStateChange);
    controller.addEventListener('tts-rate-change', this.#onRateChange);

    void this.#loadArtwork(mediaSession, meta, bindingId);
    // Activation and listener registration both await native work. An
    // audiobook can begin playing during that window, before either event
    // listener exists. Reconcile the live controller once so Android Auto is
    // never left stopped over audio that is already playing.
    if (mediaSession instanceof TauriMediaSession) {
      void this.#updatePlaybackState();
      void this.#updatePositionState();
    }
  }

  unbind(): void {
    ++this.#bindingId;
    if (this.#controller) {
      if (this.#onSpeakMark) {
        this.#controller.removeEventListener('tts-speak-mark', this.#onSpeakMark);
      }
      if (this.#onStateChange) {
        this.#controller.removeEventListener('tts-state-change', this.#onStateChange);
      }
      if (this.#onRateChange) {
        this.#controller.removeEventListener('tts-rate-change', this.#onRateChange);
      }
      void notifyCarPlayState({ active: false });
    }
    const mediaSession = this.#mediaSession;
    if (mediaSession) {
      for (const action of [
        'play',
        'pause',
        'toggle',
        'stop',
        'seekforward',
        'seekbackward',
        'nexttrack',
        'previoustrack',
        'seekto',
      ]) {
        try {
          mediaSession.setActionHandler(action as MediaSessionAction, null);
        } catch {
          // Unsupported actions on this engine.
        }
      }
      if (mediaSession instanceof TauriMediaSession) {
        mediaSession.setActionHandler('highlightpassage', null);
        void mediaSession.setActive({ active: false, sessionId: this.#meta?.bookKey });
        // Deactivation clears the media service's nativePlayout.
        setKeepAliveNativePlayout(false);
      }
    }
    this.#endSkip();
    this.#controller = null;
    this.#meta = null;
    this.#mediaSession = null;
    this.#onSpeakMark = null;
    this.#onStateChange = null;
    this.#onRateChange = null;
    this.#lastSectionLabel = undefined;
    this.#previousSectionLabel = undefined;
    this.#pushArtwork = true;
    // Artwork loads asynchronously after bind(), so without this reset the
    // first metadata push of the NEXT book carries the previous book's cover
    // (and consumes #pushArtwork, so the correction never lands).
    this.#coverArtwork = '';
  }

  async #loadArtwork(
    mediaSession: BridgeMediaSession,
    meta: TTSMediaBridgeMeta,
    bindingId: number,
  ): Promise<void> {
    let artwork = '';
    try {
      const cover =
        meta.coverImageUrl || (await readWebCover({ hash: meta.bookKey.split('-')[0]! }));
      artwork = await fetchImageAsBase64(cover || '/icon.png');
    } catch {
      try {
        artwork = await fetchImageAsBase64('/icon.png');
      } catch {
        // Both the cover and the bundled fallback failed to load. Leave the
        // artwork empty rather than inheriting whatever was there before.
      }
    }
    if (this.#bindingId !== bindingId || this.#mediaSession !== mediaSession) return;
    this.#coverArtwork = artwork;
    if (mediaSession instanceof TauriMediaSession && artwork) {
      await mediaSession.updateMetadata({
        title: meta.title,
        artist: meta.author,
        album: meta.title,
        artwork,
      });
      // unbind() + a new bind can land during the await above, and that new
      // binding sets #pushArtwork back to true so its own cover still gets
      // published. Clearing the flag here without rechecking would consume the
      // NEW binding's one-shot push and leave the new book without a cover.
      if (this.#bindingId !== bindingId || this.#mediaSession !== mediaSession) return;
      this.#pushArtwork = false;
    }
  }

  #registerActionHandlers(): void {
    const mediaSession = this.#mediaSession;
    if (!mediaSession) return;
    const controller = () => this.#controller;

    const togglePlay = () => {
      const ctrl = controller();
      if (!ctrl) return;
      if (ctrl.state === 'playing') {
        void ctrl.pause();
      } else if (ctrl.state.includes('paused')) {
        void resumePlayback(ctrl);
      }
    };
    // 'play'/'pause' must be DIRECTIONAL, not toggles: audio-focus events
    // reuse them (iOS interruptions / Android focus loss), and a toggle would
    // invert them when state already matches — e.g. headphones unplugged
    // while paused would START speaking from the phone speaker. The
    // single-button toggle surfaces route through the separate 'toggle'
    // action instead.
    mediaSession.setActionHandler('play', () => {
      const ctrl = controller();
      if (ctrl?.state.includes('paused')) void resumePlayback(ctrl);
    });
    mediaSession.setActionHandler('pause', () => {
      const ctrl = controller();
      if (ctrl?.state === 'playing') void ctrl.pause();
    });
    if (mediaSession instanceof TauriMediaSession) {
      // Custom action (not in the web MediaSession vocabulary): iOS
      // togglePlayPauseCommand (lock-screen center button, headset click).
      mediaSession.setActionHandler('toggle', togglePlay);
    }
    // 'stop' keeps its long-standing pause mapping; the hard stop lives in
    // the in-app surfaces (panel, now-playing bar).
    mediaSession.setActionHandler('stop', () => {
      const ctrl = controller();
      if (ctrl?.state === 'playing') void ctrl.pause();
    });
    mediaSession.setActionHandler('seekforward', () => void controller()?.forward(true));
    mediaSession.setActionHandler('seekbackward', () => void controller()?.backward(true));
    mediaSession.setActionHandler('nexttrack', () => {
      this.#beginSkip();
      void controller()?.forward();
    });
    mediaSession.setActionHandler('previoustrack', () => {
      this.#beginSkip();
      void controller()?.backward();
    });
    if (mediaSession instanceof TauriMediaSession) {
      // Runs the action the highlight button is bound to (#6060).
      mediaSession.setActionHandler('highlightpassage', () => {
        const ctrl = controller();
        const bookKey = this.#meta?.bookKey;
        if (bookKey && ctrl && this.#canHighlightPassage(ctrl)) {
          eventDispatcher.dispatch('shortcut-button', { key: MEDIA_HIGHLIGHT_KEY, bookKey });
        }
      });
      mediaSession.setActionHandler('seekto', ((positionMs: number) => {
        void controller()?.seekToTime(positionMs / 1000);
      }) as (position: number) => void);
    } else {
      try {
        mediaSession.setActionHandler('seekto', (details: MediaSessionActionDetails) => {
          if (typeof details.seekTime === 'number') {
            void controller()?.seekToTime(details.seekTime);
          }
        });
      } catch {
        // 'seekto' unsupported on this engine.
      }
    }
  }

  async #updateMetadata(mark: TTSMark | undefined): Promise<void> {
    const mediaSession = this.#mediaSession;
    const meta = this.#meta;
    if (!mediaSession || !meta) return;
    const liveLabel = meta.getSectionLabel?.();
    if (liveLabel) this.#lastSectionLabel = liveLabel;

    const metadata = buildTTSMediaMetadata({
      markText: mark?.text || '',
      markName: mark?.name || '',
      sectionLabel: this.#lastSectionLabel || '',
      title: meta.title,
      author: meta.author,
      ttsMediaMetadata: meta.metadataMode,
      previousSectionLabel: this.#previousSectionLabel,
      nameBookWithAuthor: meta.nameBookWithAuthor,
    });
    if (meta.metadataMode === 'chapter') {
      this.#previousSectionLabel = this.#lastSectionLabel;
    }
    if (!metadata.shouldUpdate) return;

    if (mediaSession instanceof TauriMediaSession) {
      // Never send artwork: '' — that wiped the cover on every speak-mark
      // (empty string is truthy for the web mirror and for Swift's optional).
      // Push the cover once after bind; later updates keep title/artist only.
      const payload: {
        title: string;
        artist: string;
        album: string;
        artwork?: string;
      } = {
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
      };
      if (this.#pushArtwork && this.#coverArtwork) {
        payload.artwork = this.#coverArtwork;
        this.#pushArtwork = false;
      }
      await mediaSession.updateMetadata(payload);
    } else {
      // Declare the artwork's REAL mime type: fetchImageAsBase64 emits a JPEG
      // data URL by default, and WebKit silently drops mediaSession artwork
      // whose declared type mismatches the data (the lock-screen cover stayed
      // blank with a hardcoded image/png). sizes is a hint; omit rather than lie.
      const artworkSrc = this.#coverArtwork || '/icon.png';
      const artworkType = /^data:(image\/[a-z+]+)/.exec(artworkSrc)?.[1];
      mediaSession.metadata = new MediaMetadata({
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        artwork: [artworkType ? { src: artworkSrc, type: artworkType } : { src: artworkSrc }],
      });
    }
  }

  // Clamped, never skipped: skipping when the position overshoots an
  // estimated duration would freeze the lock-screen scrubber.
  async #updatePositionState(): Promise<void> {
    const mediaSession = this.#mediaSession;
    const ctrl = this.#controller;
    if (!mediaSession || !ctrl) return;
    // Hold position/playing steady through a skip: a stray mark mid-transition
    // must not push the timeline reset or a paused state to the car.
    if (this.#skipping) return;
    await ctrl.ensureTimeline();
    // Re-check AFTER the await: a paragraph transit ('playing' -> 'stopped' ->
    // 'playing') that began while the timeline resolved would otherwise be
    // read as paused and pushed as a rate-0 write — racing the follow-up
    // 'playing' write and, landing last, freezing the car/lock-screen card in
    // a paused state over live audio. A terminal stop still pushes (rate 0).
    if (this.#controller !== ctrl || (ctrl.state === 'stopped' && !ctrl.terminated)) return;
    const info = ctrl.getPlaybackInfo();
    if (!info || !Number.isFinite(info.duration) || info.duration <= 0) return;
    const position = Math.min(Math.max(info.position, 0), info.duration);
    const rate = this.#mediaPlaybackRate(ctrl);
    if (mediaSession instanceof TauriMediaSession) {
      await this.#sendPlaybackState(mediaSession, {
        playing: ctrl.state === 'playing',
        position: Math.round(position * 1000),
        duration: Math.round(info.duration * 1000),
        playbackRate: rate,
        ...this.#skipIntervals(ctrl),
        canHighlightPassage: this.#canHighlightPassage(ctrl),
        nativePlayout: this.#nativePlayout(ctrl),
      });
    } else if ('setPositionState' in mediaSession) {
      try {
        // playbackRate 0 while paused freezes the lock-screen / CarPlay scrubber
        // and flips the transport glyph to "play"; positive rate advances in sync.
        mediaSession.setPositionState({
          duration: info.duration,
          position,
          playbackRate: ctrl.state === 'playing' ? rate : 0,
        });
      } catch {
        // Transiently inconsistent states reject on some engines; the next
        // mark updates again.
      }
    }
  }

  // Enter the skip hold: assert playing at the last-known position right away
  // so the car gets instant, coherent feedback before the round trip lands.
  #beginSkip(): void {
    const mediaSession = this.#mediaSession;
    this.#skipping = true;
    if (mediaSession instanceof TauriMediaSession) {
      // The hold swallows the pushes that say where the skip landed, and the
      // native player still holds the sentence skipped from (#8141).
      void this.#sendPlaybackState(mediaSession, { playing: true, nativePlayout: false });
    } else if (mediaSession) {
      mediaSession.playbackState = 'playing';
    }
    if (this.#skipTimer) clearTimeout(this.#skipTimer);
    // Safety net: if no mark arrives (e.g. the skip failed) stop holding so a
    // later pause/stop can surface, and replay any rate refresh held back.
    this.#skipTimer = setTimeout(() => {
      const replay = this.#pendingPositionRefresh;
      this.#endSkip();
      if (replay && this.#controller) {
        void this.#updatePositionState();
      }
    }, 4000);
  }

  #endSkip(): void {
    if (this.#skipTimer) {
      clearTimeout(this.#skipTimer);
      this.#skipTimer = null;
    }
    this.#skipping = false;
    this.#pendingPositionRefresh = false;
  }

  // Standalone audiobooks report unscaled recording seconds in getPlaybackInfo,
  // so Now Playing must advance at the audio's actual speed. Read Aloud
  // timelines already divide duration and position by ttsRate (wall-clock), so
  // their Now Playing rate stays 1.
  #mediaPlaybackRate(ctrl: PlaybackSource): number {
    if (ctrl.kind === 'audiobook' && ctrl.rate && ctrl.rate > 0) {
      return ctrl.rate;
    }
    return 1;
  }

  // iOS draws the lock-screen side buttons only for time skips, so Read Aloud
  // keeps its 10-second ones, which step a sentence.
  #skipIntervals(ctrl: PlaybackSource): { skipBackwardSec: number; skipForwardSec: number } {
    return ctrl.kind === 'audiobook' || ctrl.usesAudioTransport?.()
      ? { skipBackwardSec: SKIP_BACKWARD_SEC, skipForwardSec: SKIP_FORWARD_SEC }
      : { skipBackwardSec: 10, skipForwardSec: 10 };
  }

  #canHighlightPassage(ctrl: PlaybackSource): boolean {
    return ctrl.isViewAttached && ctrl.supportsPassageHighlight === true && !ctrl.terminated;
  }

  // Android's media service pauses and resumes the native player itself, so
  // a WebView frozen in the background still answers a headset (#8141). Only
  // while playing, or paused in place: the other paused states restart the
  // sentence, which only the page can do.
  #nativePlayout(ctrl: PlaybackSource): boolean | undefined {
    return ctrl.nativePlayout && (ctrl.state === 'playing' || ctrl.state === 'paused');
  }

  // The keep-alive tone mirrors what the media service was told: a page it
  // resumes natively can freeze, and a quiet pause keeps headphones from
  // whining (#8708).
  #sendPlaybackState(mediaSession: TauriMediaSession, state: PlaybackState): Promise<void> {
    if (state.nativePlayout !== undefined) setKeepAliveNativePlayout(state.nativePlayout);
    return mediaSession.updatePlaybackState(state);
  }

  async #updatePlaybackState(): Promise<void> {
    const mediaSession = this.#mediaSession;
    const ctrl = this.#controller;
    if (!mediaSession || !ctrl) return;
    // Transit 'stopped' flickers on every paragraph advance; only surface
    // playing/paused flips to the OS.
    if (ctrl.state === 'stopped' && !ctrl.terminated) return;
    // Hold the optimistic playing state through a skip's stop/paused churn; a
    // terminal stop (end of book) still surfaces and ends the hold.
    if (this.#skipping && !ctrl.terminated) return;
    if (ctrl.terminated) this.#endSkip();
    if (mediaSession instanceof TauriMediaSession) {
      await this.#sendPlaybackState(mediaSession, {
        playing: ctrl.state === 'playing',
        ...this.#skipIntervals(ctrl),
        canHighlightPassage: this.#canHighlightPassage(ctrl),
        nativePlayout: this.#nativePlayout(ctrl),
      });
    } else {
      const playing = ctrl.state === 'playing';
      mediaSession.playbackState = playing ? 'playing' : 'paused';
      // Chromium treats the session as playing while any media element plays
      // and won't let playbackState 'paused' override it, so a looping
      // keep-alive made the play/pause media key send 'pause' forever (#6433).
      // Pause it with TTS so the key resumes.
      if (unblockerAudio) {
        if (playing) void unblockerAudio.play()?.catch(() => {});
        else unblockerAudio.pause();
      }
    }
  }
}

export const ttsMediaBridge = new TTSMediaBridge();
