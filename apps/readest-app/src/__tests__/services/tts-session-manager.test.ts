// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const bridgeBind = vi.fn().mockResolvedValue(undefined);
const bridgeUnbind = vi.fn();
const releaseKeepAlive = vi.fn();

vi.mock('@/services/tts/ttsMediaBridge', () => ({
  ttsMediaBridge: {
    bind: (...args: unknown[]) => bridgeBind(...args),
    unbind: () => bridgeUnbind(),
    refreshPlaybackState: vi.fn(),
  },
  releaseUnblockAudio: () => releaseKeepAlive(),
  unblockAudio: vi.fn(),
}));

const setConfig = vi.fn();
const saveConfig = vi.fn().mockResolvedValue(undefined);
const getConfig = vi.fn().mockReturnValue({ viewSettings: { ttsLocation: '' } });
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: {
    getState: () => ({ setConfig, saveConfig, getConfig }),
  },
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: { fake: true } }) },
}));
// getAPIBaseUrl is reached through TtsStatsRecorder -> @/libs/sync.
vi.mock('@/services/environment', () => ({
  default: { env: 'test' },
  getAPIBaseUrl: () => 'https://example.invalid',
}));
vi.mock('@/utils/bridge', () => ({
  invokeUseBackgroundAudio: vi.fn().mockResolvedValue(undefined),
}));

const statsMocks = vi.hoisted(() => ({
  instances: [] as Array<{
    session: { bookKey: string };
    onPlaybackState: ReturnType<typeof vi.fn>;
    onMark: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }>,
}));
vi.mock('@/services/statistics/ttsStatsRecorder', () => ({
  TtsStatsRecorder: class {
    session: { bookKey: string };
    onPlaybackState = vi.fn();
    onMark = vi.fn();
    stop = vi.fn(async () => {});
    constructor(session: { bookKey: string }) {
      this.session = session;
      statsMocks.instances.push(this);
    }
  },
}));

import { TTSSessionManager, getBookHashFromKey } from '@/services/tts/TTSSessionManager';
import type { TTSController } from '@/services/tts/TTSController';
import { DAILY_QUOTA_EXCEEDED } from '@/services/tts/providers/types';
import { eventDispatcher } from '@/utils/event';
import i18n from '@/i18n/i18n';

class FakeController extends EventTarget {
  // Stands in for a TTSController: the manager gates the stats recorder on
  // this PlaybackSource tag.
  readonly kind = 'tts' as const;
  state = 'playing';
  terminated = false;
  isViewAttached = true;
  stopAtChapterEnd = false;
  shutdown = vi.fn().mockResolvedValue(undefined);
  detachView = vi.fn().mockImplementation(() => {
    this.isViewAttached = false;
  });

  emitState(state: string) {
    this.state = state;
    this.dispatchEvent(new CustomEvent('tts-state-change', { detail: { state } }));
  }
  emitEnded(reason: string, message?: string) {
    this.terminated = true;
    this.dispatchEvent(new CustomEvent('tts-session-ended', { detail: { reason, message } }));
  }
  emitMark(cfi: string, range?: Range) {
    this.dispatchEvent(new CustomEvent('tts-highlight-mark', { detail: { cfi, range } }));
  }
}

const meta = (bookKey: string) => ({
  bookKey,
  title: 'Alice',
  author: 'Carroll',
  coverImageUrl: null,
  metadataMode: 'sentence' as const,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('getBookHashFromKey', () => {
  test('extracts the hash prefix from an ephemeral bookKey', () => {
    expect(getBookHashFromKey('c9f7c5aa-1a2b3c')).toBe('c9f7c5aa');
  });
});

describe('TTSSessionManager', () => {
  let manager: TTSSessionManager;
  let controller: FakeController;
  let playbackStates: Array<{ bookKey: string; state: string }>;
  let sessionEvents: Array<{ reason: string }>;
  const playbackListener = (e: CustomEvent) => {
    playbackStates.push(e.detail as { bookKey: string; state: string });
  };

  const claim = (bookKey = 'hashA-r1', ctrl = controller) =>
    manager.claim(bookKey, ctrl as unknown as TTSController, meta(bookKey));

  beforeEach(() => {
    vi.clearAllMocks();
    statsMocks.instances.length = 0;
    manager = new TTSSessionManager();
    controller = new FakeController();
    playbackStates = [];
    sessionEvents = [];
    eventDispatcher.on('tts-playback-state', playbackListener as never);
    manager.addEventListener('session-changed', (e) => {
      sessionEvents.push({ reason: (e as CustomEvent).detail.reason });
    });
  });

  afterEach(() => {
    eventDispatcher.off('tts-playback-state', playbackListener as never);
    manager.setSleepTimer(0);
  });

  test('claim registers a hash-keyed session and binds the bridge', () => {
    claim();
    expect(manager.getSessionByHash('hashA')?.bookKey).toBe('hashA-r1');
    expect(manager.getActiveSession()?.bookHash).toBe('hashA');
    expect(bridgeBind).toHaveBeenCalled();
    expect(sessionEvents.at(-1)?.reason).toBe('claimed');
  });

  test('claim for the same hash replaces the controller without stopping the slot', async () => {
    claim();
    const second = new FakeController();
    claim('hashA-r2', second);
    await flush();
    // Old controller unsubscribed and shut down by the manager; no bar-level stop.
    expect(controller.shutdown).toHaveBeenCalled();
    expect(manager.getActiveSession()?.controller).toBe(second as unknown as TTSController);
    // Old controller events no longer relay.
    playbackStates.length = 0;
    controller.emitState('playing');
    await flush();
    expect(playbackStates).toHaveLength(0);
  });

  test('claim for a DIFFERENT hash stops the prior session first', async () => {
    claim();
    const other = new FakeController();
    claim('hashB-r1', other);
    await flush();
    expect(controller.shutdown).toHaveBeenCalled();
    expect(bridgeUnbind).toHaveBeenCalled();
    expect(manager.getActiveSession()?.bookHash).toBe('hashB');
    expect(manager.getSessionByHash('hashA')).toBeNull();
  });

  test('detach keeps the session retrievable and detaches the view', () => {
    claim();
    manager.detach('hashA');
    expect(controller.detachView).toHaveBeenCalled();
    expect(manager.getSessionByHash('hashA')).not.toBeNull();
    expect(sessionEvents.at(-1)?.reason).toBe('detached');
  });

  test('state relay: playing/paused re-emit, transit stopped is swallowed', async () => {
    claim();
    controller.emitState('paused');
    controller.emitState('stopped'); // paragraph advance transit
    controller.emitState('playing');
    await flush();
    const states = playbackStates.map((s) => s.state);
    expect(states).toEqual(['paused', 'playing']);
  });

  test('tts-session-ended (not state) stops the session with its reason', async () => {
    claim();
    manager.detach('hashA');
    controller.emitEnded('ended');
    await flush();
    expect(manager.getActiveSession()).toBeNull();
    expect(bridgeUnbind).toHaveBeenCalled();
    expect(releaseKeepAlive).toHaveBeenCalled();
    expect(playbackStates.at(-1)?.state).toBe('stopped');
    expect(sessionEvents.at(-1)?.reason).toBe('stopped');
  });

  test('sleep timer fires stopActive and is cleared by it', async () => {
    vi.useFakeTimers();
    claim();
    manager.setSleepTimer(60);
    expect(manager.getSleepTimer()?.timeoutSec).toBe(60);
    vi.advanceTimersByTime(61_000);
    vi.useRealTimers();
    await flush();
    expect(manager.getActiveSession()).toBeNull();
    expect(manager.getSleepTimer()).toBeNull();
  });

  test('the chosen sleep timer re-arms on the next session after a stop (#7047)', async () => {
    vi.useFakeTimers();
    claim();
    manager.setSleepTimer(600);
    await manager.stopActive('user');
    expect(manager.getSleepTimer()).toBeNull();

    claim('hashA-r2', new FakeController());
    expect(manager.getSleepTimer()?.timeoutSec).toBe(600);
    expect(manager.getSleepTimer()?.firesAt).toBe(Date.now() + 600_000);

    // Still chosen after it fired and stopped playback.
    vi.advanceTimersByTime(601_000);
    vi.useRealTimers();
    await flush();
    expect(manager.getActiveSession()).toBeNull();
    claim('hashB-r1', new FakeController());
    expect(manager.getSleepTimer()?.timeoutSec).toBe(600);
  });

  test('choosing no timer or chapter end stops the timer from re-arming', async () => {
    claim();
    manager.setSleepTimer(600);
    manager.setSleepTimer(0);
    await manager.stopActive('user');
    claim('hashA-r2', new FakeController());
    expect(manager.getSleepTimer()).toBeNull();

    manager.setSleepTimer(600);
    manager.setStopAtChapterEnd(true);
    await manager.stopActive('user');
    claim('hashA-r3', new FakeController());
    expect(manager.getSleepTimer()).toBeNull();
    expect(manager.getStopAtChapterEnd()).toBe(true);
  });

  test('chapter-end mode reaches the live controller and every controller claimed after', () => {
    claim();
    manager.setStopAtChapterEnd(true);
    expect(controller.stopAtChapterEnd).toBe(true);
    // Each restart after a stop builds a fresh controller; the mode is a
    // standing preference, so the new one must inherit it on claim.
    const restarted = new FakeController();
    claim('hashA-r2', restarted);
    expect(restarted.stopAtChapterEnd).toBe(true);
  });

  test('chapter-end mode and the numeric sleep timer are mutually exclusive', () => {
    claim();
    manager.setStopAtChapterEnd(true);
    manager.setSleepTimer(60);
    expect(manager.getStopAtChapterEnd()).toBe(false);
    expect(controller.stopAtChapterEnd).toBe(false);

    manager.setStopAtChapterEnd(true);
    expect(manager.getSleepTimer()).toBeNull();
    expect(manager.getStopAtChapterEnd()).toBe(true);
  });

  test('headless persistence moves the reading location with the voice and flushes to disk on stop', async () => {
    vi.useFakeTimers();
    claim();
    manager.detach('hashA');
    controller.emitMark('epubcfi(/6/8!/4/2)');
    expect(setConfig).toHaveBeenCalledWith(
      'hashA-r1',
      expect.objectContaining({
        location: 'epubcfi(/6/8!/4/2)',
        viewSettings: expect.objectContaining({ ttsLocation: 'epubcfi(/6/8!/4/2)' }),
      }),
    );
    vi.useRealTimers();
    await manager.stopActive('user');
    expect(saveConfig).toHaveBeenCalled();
  });

  test('persistence is a no-op while the view is attached (the hook owns it)', () => {
    claim();
    controller.emitMark('epubcfi(/6/8!/4/4)');
    expect(setConfig).not.toHaveBeenCalled();
  });

  test('an attached view in a backgrounded app moves the reading location and saves it', () => {
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    claim();
    controller.emitMark('epubcfi(/6/8!/4/6)');
    expect(setConfig).toHaveBeenCalledWith(
      'hashA-r1',
      expect.objectContaining({ location: 'epubcfi(/6/8!/4/6)' }),
    );
    expect(saveConfig).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  test('release clears the slot without shutting the controller down', () => {
    claim();
    manager.release('hashA');
    expect(controller.shutdown).not.toHaveBeenCalled();
    expect(manager.getActiveSession()).toBeNull();
    expect(sessionEvents.at(-1)?.reason).toBe('released');
  });

  test('feeds playback transitions and position marks to the stats recorder', () => {
    claim();
    const recorder = statsMocks.instances[0]!;
    expect(recorder.session.bookKey).toBe('hashA-r1');

    controller.emitState('playing');
    const sentence = {} as Range;
    controller.emitMark('epubcfi(/6/8!/4/4)', sentence);
    controller.emitState('paused');

    expect(recorder.onPlaybackState.mock.calls.flat()).toEqual(['playing', 'paused']);
    expect(recorder.onMark).toHaveBeenCalledWith('epubcfi(/6/8!/4/4)', sentence);
  });

  test('exposes the relayed playback state for listeners that mount mid-session', () => {
    claim();
    expect(manager.getPlaybackState()).toBeNull();
    controller.emitState('playing');
    expect(manager.getPlaybackState()).toBe('playing');
  });

  test('the stats recorder holds the live session, so adopt rebinds its bookKey', () => {
    claim();
    // Identity, not a copy: adopt() rewrites bookKey IN PLACE when the reader
    // reattaches to a background session, and the recorder resolves progress
    // and config by that key. A snapshot would keep writing to the closed
    // pane's entry for the rest of the session.
    expect(statsMocks.instances[0]!.session).toBe(manager.getActiveSession());
    manager.adopt('hashA-r2', meta('hashA-r2'));
    expect(statsMocks.instances[0]!.session.bookKey).toBe('hashA-r2');
  });

  test('flushes the stats recorder when the session stops', async () => {
    claim();
    controller.emitState('playing');
    await manager.stopActive('user');
    expect(statsMocks.instances[0]!.stop).toHaveBeenCalled();
  });

  test('stopBook joins teardown after the live slot has already been cleared', async () => {
    let finishShutdown: () => void = () => {};
    controller.shutdown.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishShutdown = resolve;
      }),
    );
    claim();

    const stopping = manager.stopActive('user');
    expect(manager.getActiveSession()).toBeNull();
    let joined = false;
    const joining = manager.stopBook('hashA', 'deleted').then(() => {
      joined = true;
    });
    await Promise.resolve();
    expect(joined).toBe(false);

    finishShutdown();
    await Promise.all([stopping, joining]);
    expect(joined).toBe(true);
  });

  test('a concurrent generic stop does not tear down a replacement session', async () => {
    let finishShutdown: () => void = () => {};
    controller.shutdown.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishShutdown = resolve;
      }),
    );
    claim();

    const firstStop = manager.stopActive('user');
    const joinedStop = manager.stopActive('user');
    const replacement = new FakeController();
    claim('hashB-r1', replacement);

    finishShutdown();
    await Promise.all([firstStop, joinedStop]);
    expect(manager.getActiveSession()?.controller).toBe(replacement as unknown as TTSController);
    expect(replacement.shutdown).not.toHaveBeenCalled();
  });

  test('a user stop requested for a replacement waits and then stops it', async () => {
    let finishShutdown: () => void = () => {};
    controller.shutdown.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishShutdown = resolve;
      }),
    );
    claim();

    const firstStop = manager.stopActive('user');
    const replacement = new FakeController();
    claim('hashB-r1', replacement);
    const replacementStop = manager.stopActive('user');

    finishShutdown();
    await Promise.all([firstStop, replacementStop]);
    expect(manager.getActiveSession()).toBeNull();
    expect(replacement.shutdown).toHaveBeenCalledTimes(1);
  });

  test('stopBook waits for a replaced controller of the same book to close', async () => {
    let finishOldShutdown: () => void = () => {};
    controller.shutdown.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishOldShutdown = resolve;
      }),
    );
    claim();
    const replacement = new FakeController();
    claim('hashA-r2', replacement);

    let finished = false;
    const stopping = manager.stopBook('hashA', 'deleted').then(() => {
      finished = true;
    });
    await vi.waitFor(() => expect(replacement.shutdown).toHaveBeenCalledTimes(1));
    expect(finished).toBe(false);

    finishOldShutdown();
    await stopping;
    expect(finished).toBe(true);
  });

  test('never orphans a stats recorder when the same session is re-claimed', () => {
    claim();
    // The recorder owns a heartbeat interval; an orphan would keep writing.
    claim();
    expect(statsMocks.instances).toHaveLength(2);
    expect(statsMocks.instances[0]!.stop).toHaveBeenCalled();
  });

  test('leaves the daily limit message up in the reader, which says more', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const toasts = () =>
      dispatch.mock.calls
        .filter(([event]) => event === 'toast')
        .map(([, detail]) => (detail as { message: string }).message);
    try {
      claim();
      controller.emitEnded('error', DAILY_QUOTA_EXCEEDED);
      await flush();
      expect(toasts()).toEqual([]);

      // With the book closed there is no reader to show it.
      const closed = new FakeController();
      closed.isViewAttached = false;
      claim('hashB-r1', closed);
      closed.emitEnded('error', DAILY_QUOTA_EXCEEDED);
      await flush();
      expect(toasts()).toEqual(['Read aloud stopped: Alice']);
    } finally {
      dispatch.mockRestore();
    }
  });

  test("tells the listener in their language, not in the code's English", async () => {
    const t = vi.spyOn(i18n, 't').mockImplementation(((key: string) => `de: ${key}`) as never);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    try {
      claim();
      manager.detach('hashA');
      const other = new FakeController();
      claim('hashB-r1', other);
      await flush();
      manager.detach('hashB');
      other.emitEnded('error');
      await flush();
      const inReader = new FakeController();
      claim('hashC-r1', inReader);
      inReader.emitEnded('error');
      await flush();
      const messages = dispatch.mock.calls
        .filter(([event]) => event === 'toast')
        .map(([, detail]) => (detail as { message: string }).message.split(': ').slice(0, 2));
      expect(messages).toEqual([
        ['de', 'Reading aloud continues in the background'],
        ['de', 'Stopped reading aloud'],
        ['de', 'Reading aloud continues in the background'],
        ['de', 'Read aloud stopped'],
        ['de', 'Read aloud stopped'],
      ]);
    } finally {
      dispatch.mockRestore();
      vi.unstubAllGlobals();
      t.mockRestore();
    }
  });
});
