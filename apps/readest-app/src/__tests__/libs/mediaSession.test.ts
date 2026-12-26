// @vitest-environment node
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

// getMediaSession() consults the platform helpers; mock them so each test can
// pin a platform without touching the real user agent / env.
vi.mock('@/utils/misc', () => ({
  getOSPlatform: vi.fn(),
}));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: vi.fn(),
  getInitializedAppService: vi.fn(),
}));

// mediaSession.ts imports these at module load; TauriMediaSession construction
// does not call them, but the imports must resolve in jsdom.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  addPluginListener: vi.fn(),
}));

import { invoke, addPluginListener, type PluginListener } from '@tauri-apps/api/core';
import { getMediaSession, TauriMediaSession, type MediaSessionState } from '@/libs/mediaSession';
import { getOSPlatform } from '@/utils/misc';
import { getInitializedAppService, isTauriAppPlatform } from '@/services/environment';
import type { AppService } from '@/types/system';

const iosApp = { isIOSApp: true } as AppService;

const setNavigatorMediaSession = (present: boolean) => {
  if (present) {
    Object.defineProperty(navigator, 'mediaSession', {
      value: { metadata: null, setActionHandler: vi.fn() },
      configurable: true,
    });
  } else if ('mediaSession' in navigator) {
    delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
  }
};

describe('getMediaSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getInitializedAppService).mockReturnValue(null);
  });

  afterEach(() => {
    setNavigatorMediaSession(false);
  });

  // iOS interrupts the web view's own audio session as the app leaves the
  // screen. WebKit hands that to the page as a 'pause' action, so a handler
  // there stopped a voice the app itself was still playing (#9414).
  test.each([
    ['iPhone', 'ios'],
    // iPadOS sends a desktop user agent, so the OS reads as macOS there (#6974).
    ['iPad', 'macos'],
  ] as const)('keeps out of navigator.mediaSession in the app on an %s', async (_device, os) => {
    vi.mocked(getOSPlatform).mockReturnValue(os);
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    vi.mocked(getInitializedAppService).mockReturnValue(iosApp);
    setNavigatorMediaSession(true);

    const session = getMediaSession() as TauriMediaSession;
    session.setActionHandler('pause', vi.fn());
    await session.updatePlaybackState({ playing: true });

    expect(navigator.mediaSession.setActionHandler).not.toHaveBeenCalled();
    expect(navigator.mediaSession.playbackState).toBeUndefined();
    expect(invoke).toHaveBeenCalledWith(
      'plugin:native-tts|update_media_session_state',
      expect.anything(),
    );
  });

  test('uses navigator.mediaSession on iOS web (non-Tauri)', () => {
    vi.mocked(getOSPlatform).mockReturnValue('ios');
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    setNavigatorMediaSession(true);

    const result = getMediaSession();
    expect(result).not.toBeInstanceOf(TauriMediaSession);
    expect(result).toBe(navigator.mediaSession);
  });

  test('returns TauriMediaSession on Android Tauri (native foreground service)', () => {
    // Android is checked first, so it uses the native session even though the
    // WebView may also expose navigator.mediaSession.
    vi.mocked(getOSPlatform).mockReturnValue('android');
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    setNavigatorMediaSession(true);

    expect(getMediaSession()).toBeInstanceOf(TauriMediaSession);
  });

  // Desktop webviews can't be trusted with media keys: WKWebView never becomes
  // the macOS Now Playing app, and WebView2's routing hinges on a playing
  // media element (#6433). The plugin drives the OS media controls instead.
  test.each([
    'macos',
    'windows',
    'linux',
  ])('returns TauriMediaSession on %s Tauri (native OS media controls)', (platform) => {
    vi.mocked(getOSPlatform).mockReturnValue(platform as ReturnType<typeof getOSPlatform>);
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    setNavigatorMediaSession(true);
    expect(getMediaSession()).toBeInstanceOf(TauriMediaSession);
  });

  test('falls back to navigator.mediaSession on the web', () => {
    vi.mocked(getOSPlatform).mockReturnValue('macos');
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    setNavigatorMediaSession(true);

    const result = getMediaSession();
    expect(result).not.toBeInstanceOf(TauriMediaSession);
    expect(result).toBe(navigator.mediaSession);
  });

  test('returns null when neither a native nor a web media session is available', () => {
    vi.mocked(getOSPlatform).mockReturnValue('linux');
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    setNavigatorMediaSession(false);

    expect(getMediaSession()).toBeNull();
  });
});

describe('TauriMediaSession.setActive', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOSPlatform).mockReturnValue('android');
  });

  test('registers transport listeners before notification permission settles', async () => {
    let releasePermission!: () => void;
    vi.mocked(addPluginListener).mockResolvedValue({
      unregister: vi.fn(),
    } as unknown as PluginListener);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:native-tts|checkPermissions') {
        await new Promise<void>((resolve) => {
          releasePermission = resolve;
        });
        return { postNotification: 'granted' } as unknown;
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    const activation = session.setActive({ active: true, sessionId: 'book-1' });

    await vi.waitFor(() => expect(releasePermission).toBeTypeOf('function'));
    expect(addPluginListener).toHaveBeenCalled();
    releasePermission();
    await activation;
  });

  test('skips the notification permission on desktop', async () => {
    vi.mocked(getOSPlatform).mockReturnValue('macos');
    vi.mocked(invoke).mockResolvedValue(undefined);

    const session = new TauriMediaSession();
    await session.setActive({ active: true });

    expect(invoke).toHaveBeenCalledWith(
      'plugin:native-tts|set_media_session_active',
      expect.anything(),
    );
    expect(invoke).not.toHaveBeenCalledWith('plugin:native-tts|checkPermissions');
  });

  test('requests POST_NOTIFICATIONS whenever the session activates', async () => {
    // The foreground-service media notification IS the lock-screen control; on
    // Android 13+ it is silently suppressed unless POST_NOTIFICATIONS is
    // granted. The request must fire on every activation (it used to be gated
    // on an opt-in setting, which left the control missing by default).
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:native-tts|checkPermissions') {
        return { postNotification: 'prompt' } as unknown;
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    await session.setActive({ active: true });

    expect(invoke).toHaveBeenCalledWith('plugin:native-tts|checkPermissions');
    expect(invoke).toHaveBeenCalledWith('plugin:native-tts|requestPermissions', {
      permissions: ['postNotification'],
    });
  });

  test('resolves and keeps wiring listeners when the native activation fails', async () => {
    // TTSMediaBridge calls this as `void bind(...)`, so a rejection here is an
    // unhandled rejection AND skips action-handler registration, leaving the
    // session with no transport controls at all. Starting the foreground
    // service can legitimately fail (ForegroundServiceStartNotAllowedException
    // while backgrounded); degrade rather than throw.
    const unregister = vi.fn();
    vi.mocked(addPluginListener).mockResolvedValue({
      unregister,
    } as unknown as PluginListener);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:native-tts|set_media_session_active') {
        throw new Error('ForegroundServiceStartNotAllowedException');
      }
      if (cmd === 'plugin:native-tts|checkPermissions') {
        return { postNotification: 'granted' } as unknown;
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    await expect(session.setActive({ active: true, sessionId: 'book-1' })).resolves.toBeUndefined();
    expect(addPluginListener).toHaveBeenCalled();
  });

  test('unregisters the partial set when listener registration fails midway', async () => {
    // Listeners are only published to `eventListeners` once the whole sequence
    // succeeds, so the ones registered before a failure were unreachable and
    // leaked, and `eventListenerInited` stayed true, blocking any retry.
    const unregister = vi.fn();
    let registrations = 0;
    vi.mocked(addPluginListener).mockImplementation(async () => {
      registrations += 1;
      if (registrations === 3) throw new Error('plugin channel closed');
      return { unregister } as unknown as PluginListener;
    });
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:native-tts|checkPermissions') {
        return { postNotification: 'granted' } as unknown;
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    await session.setActive({ active: true, sessionId: 'book-1' });

    // The two that did register are cleaned up rather than orphaned.
    expect(unregister).toHaveBeenCalledTimes(2);

    // ...and the session is still retryable: a later activation registers again
    // instead of short-circuiting on a stale "already initialized" flag.
    vi.mocked(addPluginListener).mockResolvedValue({ unregister } as unknown as PluginListener);
    const before = vi.mocked(addPluginListener).mock.calls.length;
    await session.setActive({ active: true, sessionId: 'book-2' });
    expect(vi.mocked(addPluginListener).mock.calls.length).toBeGreaterThan(before);
  });

  test('still activates the native session when the permission request throws', async () => {
    // A thrown/hung permission request must never abort the foreground-service
    // start, or the service never becomes foreground and the OS reclaims it on
    // idle (observed on MIUI: "Stopping service due to app idle").
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:native-tts|checkPermissions') {
        throw new Error('permission plugin unavailable');
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    await session.setActive({ active: true });

    expect(invoke).toHaveBeenCalledWith('plugin:native-tts|set_media_session_active', {
      payload: { active: true },
    });
  });

  test('does not re-prompt once the permission is already decided', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:native-tts|checkPermissions') {
        return { postNotification: 'granted' } as unknown;
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    await session.setActive({ active: true });

    expect(invoke).toHaveBeenCalledWith('plugin:native-tts|checkPermissions');
    expect(invoke).not.toHaveBeenCalledWith(
      'plugin:native-tts|requestPermissions',
      expect.anything(),
    );
  });

  test('tags native updates and teardown with the active playback session', async () => {
    const unregister = vi.fn();
    vi.mocked(addPluginListener).mockResolvedValue({ unregister } as unknown as PluginListener);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:native-tts|checkPermissions') {
        return { postNotification: 'granted' } as unknown;
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    await session.setActive({ active: true, sessionId: 'book-session' });
    await session.updateMetadata({ title: 'New book' });
    await session.updatePlaybackState({ playing: true });
    await session.setActive({ active: false });

    expect(invoke).toHaveBeenCalledWith('plugin:native-tts|update_media_session_metadata', {
      payload: { title: 'New book', sessionId: 'book-session' },
    });
    expect(invoke).toHaveBeenCalledWith('plugin:native-tts|update_media_session_state', {
      payload: { playing: true, sessionId: 'book-session' },
    });
    expect(invoke).toHaveBeenCalledWith('plugin:native-tts|set_media_session_active', {
      payload: { active: false, sessionId: 'book-session' },
    });
  });

  test('a stale teardown cannot unregister replacement session listeners', async () => {
    const oldUnregisters: ReturnType<typeof vi.fn>[] = [];
    const newUnregisters: ReturnType<typeof vi.fn>[] = [];
    const listenersPerSession = 9;
    let listenerCount = 0;
    vi.mocked(addPluginListener).mockImplementation(async () => {
      const unregister = vi.fn().mockResolvedValue(undefined);
      (listenerCount++ < listenersPerSession ? oldUnregisters : newUnregisters).push(unregister);
      return { unregister } as unknown as PluginListener;
    });

    let releaseOldTeardown!: () => void;
    let reportOldTeardown!: () => void;
    const oldTeardownStarted = new Promise<void>((resolve) => {
      reportOldTeardown = resolve;
    });
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'plugin:native-tts|checkPermissions') {
        return { postNotification: 'granted' } as unknown;
      }
      const payload = (args as { payload?: MediaSessionState } | undefined)?.payload;
      if (cmd === 'plugin:native-tts|set_media_session_active' && payload?.active === false) {
        reportOldTeardown();
        await new Promise<void>((resolve) => {
          releaseOldTeardown = resolve;
        });
      }
      return undefined as unknown;
    });

    const session = new TauriMediaSession();
    await session.setActive({ active: true, sessionId: 'old-session' });
    const staleTeardown = session.setActive({ active: false, sessionId: 'old-session' });
    await oldTeardownStarted;
    await session.setActive({ active: true, sessionId: 'new-session' });
    releaseOldTeardown();
    await staleTeardown;
    await session.updateMetadata({ title: 'Replacement' });

    expect(oldUnregisters).toHaveLength(listenersPerSession);
    expect(oldUnregisters.every((unregister) => unregister.mock.calls.length === 1)).toBe(true);
    expect(newUnregisters).toHaveLength(listenersPerSession);
    expect(newUnregisters.every((unregister) => unregister.mock.calls.length === 0)).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('plugin:native-tts|update_media_session_metadata', {
      payload: { title: 'Replacement', sessionId: 'new-session' },
    });
  });
});

describe('TauriMediaSession media-session-seek', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('routes the native seek payload to the seekto handler', async () => {
    // addPluginListener delivers the native payload DIRECTLY (like the
    // native-bridge shared-intent listener), not wrapped in { payload }. The
    // seek listener used to read `event.payload.position`, which threw, so
    // lock-screen / Android Auto seeks silently did nothing while in-app seeks
    // (which call the controller directly) worked. Guard the payload shape.
    const listeners: Record<string, (payload: unknown) => void> = {};
    vi.mocked(addPluginListener).mockImplementation((async (
      _plugin: string,
      event: string,
      cb: (payload: unknown) => void,
    ) => {
      listeners[event] = cb;
      return { unregister: vi.fn() } as unknown as PluginListener;
    }) as unknown as typeof addPluginListener);
    vi.mocked(invoke).mockResolvedValue({ postNotification: 'granted' } as unknown);

    const session = new TauriMediaSession();
    const seekHandler = vi.fn();
    const highlightHandler = vi.fn();
    session.setActionHandler('highlightpassage', highlightHandler);
    session.setActionHandler('seekto', seekHandler as (position: number) => void);
    await session.setActive({ active: true });

    // Native fires the payload directly: { position }.
    listeners['media-session-seek']!({ position: 42000 });
    expect(seekHandler).toHaveBeenCalledWith(42000);

    listeners['media-session-highlight-passage']!({});
    expect(highlightHandler).toHaveBeenCalledOnce();
  });
});

describe('TauriMediaSession media-session-toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('routes the native toggle event to the toggle handler', async () => {
    // iOS togglePlayPauseCommand (lock-screen center button, headset click)
    // fires a dedicated toggle event: 'play'/'pause' are directional so that
    // audio-focus events (interruptions, route loss) can reuse them safely.
    const listeners: Record<string, (payload: unknown) => void> = {};
    vi.mocked(addPluginListener).mockImplementation((async (
      _plugin: string,
      event: string,
      cb: (payload: unknown) => void,
    ) => {
      listeners[event] = cb;
      return { unregister: vi.fn() } as unknown as PluginListener;
    }) as unknown as typeof addPluginListener);
    vi.mocked(invoke).mockResolvedValue({ postNotification: 'granted' } as unknown);

    const session = new TauriMediaSession();
    const toggleHandler = vi.fn();
    session.setActionHandler('toggle', toggleHandler);
    await session.setActive({ active: true });

    listeners['media-session-toggle']!(undefined);
    expect(toggleHandler).toHaveBeenCalled();
  });
});
