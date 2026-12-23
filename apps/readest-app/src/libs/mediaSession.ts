import { getInitializedAppService, isTauriAppPlatform } from '@/services/environment';
import { getOSPlatform } from '@/utils/misc';
import { invoke } from '@tauri-apps/api/core';
import { addPluginListener, PluginListener, PermissionState } from '@tauri-apps/api/core';

export interface MediaMetadata {
  title?: string;
  artist?: string;
  album?: string;
  artwork?: string;
}

export interface PlaybackState {
  playing: boolean;
  position?: number; // in milliseconds
  duration?: number; // in milliseconds
  playbackRate?: number;
  skipBackwardSec?: number;
  skipForwardSec?: number;
  canHighlightPassage?: boolean;
  // Android: Play and Pause may act on the native playout player directly,
  // for a WebView frozen in the background (#8141). Omitted = unchanged.
  nativePlayout?: boolean;
}

export interface MediaSessionState {
  active: boolean;
  // Unique playback-session identity. Android uses it to ignore a late
  // deactivate, metadata decode, or state write from the book that was just
  // replaced.
  sessionId?: string;
  // Android: whether the media service should hold the app's audio focus for
  // this session. True for audio the app renders itself (TTS engines,
  // WebAudio, the native narration player). FALSE when the audio plays through
  // a WebView media element: Chromium requests audio focus for that element
  // under the same uid, the service's competing request loses to it, and the
  // resulting AUDIOFOCUS_LOSS comes back as a synthetic media-session-pause
  // that stops playback the app itself just started.
  ownsAudioFocus?: boolean;
  notificationTitle?: string;
  notificationText?: string;
  foregroundServiceTitle?: string;
  foregroundServiceText?: string;
  // Book identity persisted natively so Android Auto can offer a "Resume last
  // book" entry when the process is cold (no active session).
  bookHash?: string;
  bookTitle?: string;
  bookAuthor?: string;
}

const DESKTOP_PLATFORMS = ['macos', 'windows', 'linux'];

interface Permissions {
  postNotification: PermissionState;
}

export class TauriMediaSession {
  private handlers: { [key: string]: (() => void) | ((position: number) => void) } = {};
  private eventListenerInited: boolean = false;
  private eventListeners: PluginListener[] = [];
  private listenerGeneration = 0;
  private listenerSessionId: string | undefined;
  private sessionId: string | undefined;

  private async requestPostNotificationPermission() {
    const permission = await invoke<Permissions>('plugin:native-tts|checkPermissions');
    if (permission.postNotification.startsWith('prompt')) {
      await invoke<Permissions>('plugin:native-tts|requestPermissions', {
        permissions: ['postNotification'],
      });
    }
  }

  private async initializeListeners(sessionId: string | undefined) {
    if (this.eventListenerInited && this.listenerSessionId === sessionId) return;
    if (this.eventListenerInited) {
      await this.cleanupListeners(this.detachListeners());
    }
    this.eventListenerInited = true;
    this.listenerSessionId = sessionId;
    const generation = ++this.listenerGeneration;
    const listeners: PluginListener[] = [];
    try {
      const playListener = await addPluginListener('native-tts', 'media-session-play', () => {
        if (this.handlers['play']) {
          (this.handlers['play'] as () => void)();
        }
      });
      listeners.push(playListener);

      const pauseListener = await addPluginListener('native-tts', 'media-session-pause', () => {
        if (this.handlers['pause']) {
          (this.handlers['pause'] as () => void)();
        }
      });
      listeners.push(pauseListener);

      // iOS single-button toggle (lock-screen center button, headset click).
      // Distinct from 'play'/'pause', which are directional so that audio-focus
      // events (interruptions, route loss) can reuse them safely.
      const toggleListener = await addPluginListener('native-tts', 'media-session-toggle', () => {
        if (this.handlers['toggle']) {
          (this.handlers['toggle'] as () => void)();
        }
      });
      listeners.push(toggleListener);

      const nextListener = await addPluginListener('native-tts', 'media-session-next', () => {
        if (this.handlers['nexttrack']) {
          (this.handlers['nexttrack'] as () => void)();
        }
      });
      listeners.push(nextListener);

      const previousListener = await addPluginListener(
        'native-tts',
        'media-session-previous',
        () => {
          if (this.handlers['previoustrack']) {
            (this.handlers['previoustrack'] as () => void)();
          }
        },
      );
      listeners.push(previousListener);

      // iOS skip-interval commands (the icons the lock-screen card renders);
      // routed to the sentence-level seek handlers.
      const seekForwardListener = await addPluginListener(
        'native-tts',
        'media-session-seek-forward',
        () => {
          if (this.handlers['seekforward']) {
            (this.handlers['seekforward'] as () => void)();
          }
        },
      );
      listeners.push(seekForwardListener);

      const seekBackwardListener = await addPluginListener(
        'native-tts',
        'media-session-seek-backward',
        () => {
          if (this.handlers['seekbackward']) {
            (this.handlers['seekbackward'] as () => void)();
          }
        },
      );
      listeners.push(seekBackwardListener);

      const seekListener = await addPluginListener(
        'native-tts',
        'media-session-seek',
        // addPluginListener delivers the payload directly (as the other native-tts
        // and native-bridge listeners consume it) — reading `.payload.position`
        // threw, so lock-screen / Android Auto seeks never reached seekToTime.
        (payload: { position: number }) => {
          const position = payload.position;
          if (this.handlers['seekto']) {
            (this.handlers['seekto'] as (position: number) => void)(position);
          }
        },
      );
      listeners.push(seekListener);

      const highlightListener = await addPluginListener(
        'native-tts',
        'media-session-highlight-passage',
        () => (this.handlers['highlightpassage'] as (() => void) | undefined)?.(),
      );
      listeners.push(highlightListener);
    } catch (error) {
      // Registration failed partway. The listeners already registered are
      // unreachable from here on (eventListeners is only assigned on success),
      // so unregister them explicitly, and clear the init flag or the guard at
      // the top of this method would block every retry for the session.
      this.eventListenerInited = false;
      this.listenerSessionId = undefined;
      await this.cleanupListeners(listeners);
      throw error;
    }

    if (generation !== this.listenerGeneration || this.sessionId !== sessionId) {
      await this.cleanupListeners(listeners);
      return;
    }
    this.eventListeners = listeners;
  }

  private detachListeners(): PluginListener[] {
    ++this.listenerGeneration;
    const listeners = this.eventListeners;
    this.eventListeners = [];
    this.eventListenerInited = false;
    this.listenerSessionId = undefined;
    return listeners;
  }

  private async cleanupListeners(listeners: PluginListener[]) {
    for (const listener of listeners) {
      await listener.unregister();
    }
  }

  async updateMetadata(metadata: MediaMetadata) {
    try {
      const payload = this.sessionId ? { ...metadata, sessionId: this.sessionId } : metadata;
      await invoke('plugin:native-tts|update_media_session_metadata', { payload });
    } catch (error) {
      console.error('Failed to update media metadata:', error);
    }
  }

  async updatePlaybackState(state: PlaybackState) {
    try {
      const payload = this.sessionId ? { ...state, sessionId: this.sessionId } : state;
      await invoke('plugin:native-tts|update_media_session_state', { payload });
    } catch (error) {
      console.error('Failed to update playback state:', error);
    }
  }

  async setActive(sessionState: MediaSessionState) {
    const sessionId = sessionState.sessionId ?? this.sessionId;
    const payload = sessionId ? { ...sessionState, sessionId } : sessionState;
    if (sessionState.active) {
      this.sessionId = sessionId;
      // Starting the native foreground service is the required operation and
      // must precede every optional setup step, including a permission prompt
      // that may wait for user interaction.
      try {
        await invoke('plugin:native-tts|set_media_session_active', {
          payload,
        });
      } catch (error) {
        // Never rethrow: the caller (TTSMediaBridge.bind) is invoked as
        // `void bind(...)`, so a rejection here becomes an unhandled rejection
        // AND skips action-handler registration — leaving the session with no
        // transport controls at all. Starting the service can legitimately
        // fail (ForegroundServiceStartNotAllowedException while backgrounded);
        // degrade to a session without native controls instead.
        console.error('Failed to set media session active state:', error);
      }
      if (this.sessionId !== sessionId) return;
      // Register transport listeners before optional notification permission
      // work. Cold playback can already be audible when the Activity opens,
      // and a driver's first Pause must not disappear during this setup gap.
      try {
        await this.initializeListeners(sessionId);
      } catch (error) {
        console.warn('Media session listener init failed:', error);
      }
      if (this.sessionId !== sessionId) return;
      // The foreground-service media notification IS the lock-screen control;
      // on Android 13+ it is silently suppressed unless POST_NOTIFICATIONS is
      // granted. Request it on every activation (no-op once decided).
      // Best-effort: it must never block or abort the foreground-service start
      // below, so it gets its own catch.
      try {
        if (!DESKTOP_PLATFORMS.includes(getOSPlatform())) {
          await this.requestPostNotificationPermission();
        }
      } catch (error) {
        console.warn('POST_NOTIFICATIONS request failed:', error);
      }
      if (this.sessionId !== sessionId) return;
      return;
    }

    // Detach this owner's listeners before the native await. A replacement
    // activation can then install a new listener set that this stale teardown
    // cannot unregister when it resumes.
    const listeners = this.sessionId === sessionId ? this.detachListeners() : [];
    try {
      await invoke('plugin:native-tts|set_media_session_active', {
        payload,
      });
    } catch (error) {
      console.error('Failed to set media session active state:', error);
    }
    try {
      await this.cleanupListeners(listeners);
    } catch (error) {
      console.warn('Media session listener cleanup failed:', error);
    }
    if (this.sessionId === sessionId) this.sessionId = undefined;
  }

  setActionHandler(action: string, handler: (() => void) | ((position: number) => void) | null) {
    if (handler) {
      this.handlers[action] = handler;
    } else {
      delete this.handlers[action];
    }
  }
}

// iOS runs TWO now-playing clients for the app: the native
// MPNowPlayingInfoCenter one (driven by TauriMediaSession through the plugin)
// and WebKit's own page client, which exists because the page declares
// audioSession type 'playback' for its WebAudio (see
// ttsMediaBridge.unblockAudio). System elections can pick EITHER client — an
// unfed WebKit client renders as a bare "localhost" card with dead buttons.
// This composite mirrors every update and handler into navigator.mediaSession
// so whichever client wins, the card is correct and transport works.
export class IOSCompositeMediaSession extends TauriMediaSession {
  private web: globalThis.MediaSession;

  constructor(web: globalThis.MediaSession) {
    super();
    this.web = web;
  }

  override async updateMetadata(metadata: MediaMetadata): Promise<void> {
    try {
      const MediaMetadataCtor = (
        globalThis as {
          MediaMetadata?: new (init: {
            title: string;
            artist: string;
            album: string;
            artwork: { src: string; type?: string }[];
          }) => globalThis.MediaMetadata;
        }
      ).MediaMetadata;
      if (MediaMetadataCtor) {
        // Title-only native refreshes omit artwork; keep the prior web cover so
        // the WebKit Now Playing client (which can win the system election)
        // does not flash a blank card.
        const artwork =
          metadata.artwork && metadata.artwork.length > 0
            ? [
                {
                  src: metadata.artwork,
                  // WebKit silently drops MIME-mismatched artwork; sniff the
                  // type from the data URL instead of assuming one.
                  type: /^data:(image\/[a-z+]+)/.exec(metadata.artwork)?.[1] ?? 'image/png',
                },
              ]
            : Array.from(this.web.metadata?.artwork ?? []).map((a) => ({
                src: a.src,
                type: a.type,
              }));
        this.web.metadata = new MediaMetadataCtor({
          title: metadata.title ?? '',
          artist: metadata.artist ?? '',
          album: metadata.album ?? '',
          artwork,
        });
      }
    } catch {
      // The web mirror is best-effort; the native surface still has the data.
    }
    await super.updateMetadata(metadata);
  }

  override async updatePlaybackState(state: PlaybackState): Promise<void> {
    try {
      this.web.playbackState = state.playing ? 'playing' : 'paused';
      const duration = (state.duration ?? 0) / 1000;
      if (duration > 0) {
        const position = Math.min(Math.max((state.position ?? 0) / 1000, 0), duration);
        const rate = state.playbackRate && state.playbackRate > 0 ? state.playbackRate : 1;
        this.web.setPositionState?.({
          duration,
          position,
          playbackRate: state.playing ? rate : 0,
        });
      }
    } catch {
      // Position state is cosmetic on the web mirror.
    }
    await super.updatePlaybackState(state);
  }

  override async setActive(sessionState: MediaSessionState): Promise<void> {
    if (!sessionState.active) {
      try {
        this.web.metadata = null;
        this.web.playbackState = 'none';
      } catch {
        // Best-effort teardown.
      }
    }
    await super.setActive(sessionState);
  }

  override setActionHandler(
    action: string,
    handler: (() => void) | ((position: number) => void) | null,
  ): void {
    super.setActionHandler(action, handler);
    // 'toggle' is not in the web MediaSession action vocabulary.
    if (action === 'toggle') return;
    try {
      if (!handler) {
        this.web.setActionHandler(action as MediaSessionAction, null);
      } else if (action === 'seekto') {
        this.web.setActionHandler('seekto', (details: MediaSessionActionDetails) => {
          if (typeof details.seekTime === 'number') {
            // The Tauri-side seekto contract is milliseconds.
            (handler as (position: number) => void)(details.seekTime * 1000);
          }
        });
      } else {
        this.web.setActionHandler(action as MediaSessionAction, () => {
          (handler as () => void)();
        });
      }
    } catch {
      // Unsupported action on this WebKit.
    }
  }
}

export function getMediaSession() {
  const platform = getOSPlatform();
  // Android: the native foreground-service media session (TextToSpeech and
  // WebAudio both run with the app as the media owner; the Android WebView
  // doesn't expose a usable Media Session here).
  if (platform === 'android' && isTauriAppPlatform()) {
    return new TauriMediaSession();
  }
  // iOS: native MPNowPlayingInfoCenter/MPRemoteCommandCenter via the plugin.
  // Since the WebAudio engine (#4931) TTS plays with NO HTMLMediaElement, so
  // navigator.mediaSession publishes nothing (the 0.11.18 lock-screen
  // regression). Reintroducing an element (MediaStream output) made WebKit
  // publish the element's own stream clock, fighting setPositionState on the
  // lock screen and CarPlay (jumping timeline, running-while-paused). The
  // native session drives the plugin — mirrored into navigator.mediaSession
  // because WebKit ALSO registers a page client once audioSession type
  // 'playback' is declared (see IOSCompositeMediaSession).
  // isIOSApp, not the user agent: iPadOS sends a desktop ("Macintosh") one.
  if (getInitializedAppService()?.isIOSApp) {
    if ('mediaSession' in navigator) {
      return new IOSCompositeMediaSession(navigator.mediaSession);
    }
    return new TauriMediaSession();
  }
  // Desktop: the OS media controls (macOS Now Playing, Windows SMTC, Linux
  // MPRIS) via the plugin. The webviews can't carry media keys themselves:
  // WKWebView never becomes the macOS Now Playing app, and WebView2 routes
  // keys only while a media element plays, reading it as playing even while
  // TTS is paused (#6433).
  if (isTauriAppPlatform()) {
    return new TauriMediaSession();
  }
  // Web: navigator.mediaSession, driven by whatever media element plays.
  if ('mediaSession' in navigator) {
    return navigator.mediaSession;
  }
  return null;
}
