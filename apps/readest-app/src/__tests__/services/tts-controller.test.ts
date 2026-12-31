import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import { TTSGranularity, TTSVoicesGroup } from '@/services/tts/types';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { FoliateView } from '@/types/view';
import { AppService } from '@/types/system';

// --- Mock all heavy dependencies so we never import real TTS clients ---

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, createMockTTSClient('web'));
  }),
}));

vi.mock('@/services/tts/EdgeTTSClient', () => ({
  // constants.ts imports this named const from the same module; the mock
  // factory replaces the whole module, so it must re-export it too.
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, createMockTTSClient('edge'), {
      setSentenceGap: vi.fn(),
      setParagraphGap: vi.fn(),
    });
  }),
}));

vi.mock('@/services/tts/NativeTTSClient', () => ({
  NativeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, createMockTTSClient('native'));
  }),
}));

// Track the inaudible background keep-alive (WebAudio) toggled for direct-speak
// engines. Arrow closures so the vi.mock hoist never hits a TDZ on these consts.
const startKeepAlive = vi.fn();
const stopKeepAlive = vi.fn();
vi.mock('@/services/tts/WebAudioPlayer', async (importActual) => ({
  ...(await importActual<typeof import('@/services/tts/WebAudioPlayer')>()),
  startAudioKeepAlive: () => startKeepAlive(),
  stopAudioKeepAlive: () => stopKeepAlive(),
}));
const releaseUnblock = vi.fn();
const unblock = vi.fn();
vi.mock('@/services/tts/ttsMediaBridge', async (importActual) => ({
  ...(await importActual<typeof import('@/services/tts/ttsMediaBridge')>()),
  releaseUnblockAudio: () => releaseUnblock(),
  unblockAudio: () => unblock(),
}));

vi.mock('@/services/tts/TTSUtils', () => ({
  TTSUtils: {
    getPreferredClient: vi.fn().mockReturnValue(null),
    getPreferredClientForLang: vi.fn().mockReturnValue(null),
    setPreferredClient: vi.fn(),
    setPreferredVoice: vi.fn(),
    getPreferredVoice: vi.fn().mockReturnValue(null),
  },
}));

vi.mock('foliate-js/overlayer.js', () => ({
  Overlayer: {
    highlight: 'highlightFn',
  },
}));

vi.mock('@/utils/ssml', () => ({
  parseSSMLLang: vi.fn((_ssml: string, lang: string) => lang),
  filterSSMLWithLang: vi.fn((ssml: string) => ssml),
  parseSSMLMarks: vi.fn((ssml: string) => ({
    plainText: ssml ? 'hello' : '',
    marks: ssml ? [{ offset: 0, name: '0', text: 'hello', language: 'en' }] : [],
  })),
  truncateSSMLAfterMark: vi.fn((ssml: string, mark: string) => `first(${mark}):${ssml}`),
}));

vi.mock('@/utils/node', () => ({
  createRejectFilter: vi.fn(() => () => 1),
}));

vi.mock('@/utils/lang', () => ({
  isValidLang: vi.fn(() => true),
  isCJKLang: vi.fn(() => false),
}));

vi.mock('foliate-js/tts.js', () => ({
  TTS: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    // A section of 20 paragraphs: stepping back into one reads to its end.
    let paragraphs = 20;
    Object.assign(this, {
      start: vi.fn().mockReturnValue('<speak>hello</speak>'),
      resume: vi.fn().mockReturnValue('<speak>hello</speak>'),
      next: vi.fn(() => (paragraphs-- > 0 ? '<speak>next</speak>' : undefined)),
      prev: vi.fn().mockReturnValue('<speak>prev</speak>'),
      nextMark: vi.fn().mockReturnValue('<speak>nextMark</speak>'),
      prevMark: vi.fn().mockReturnValue('<speak>prevMark</speak>'),
      from: vi.fn().mockReturnValue('<speak>A</speak>'),
      setMark: vi.fn().mockReturnValue(new Range()),
      getLastRange: vi.fn().mockReturnValue(new Range()),
      doc: null,
    });
  }),
}));

vi.mock('foliate-js/text-walker.js', () => ({
  textWalker: vi.fn(),
}));

// --- Helper: create mock TTS client ---

function createMockTTSClient(name: string): TTSClient {
  return {
    name,
    initialized: false,
    init: vi.fn().mockResolvedValue(true),
    shutdown: vi.fn().mockResolvedValue(undefined),
    speak: vi.fn().mockImplementation(async function* (): AsyncGenerator<TTSMessageEvent> {
      yield { code: 'end' };
    }),
    pause: vi.fn().mockResolvedValue(true),
    resume: vi.fn().mockResolvedValue(true),
    stop: vi.fn().mockResolvedValue(undefined),
    setPrimaryLang: vi.fn(),
    setRate: vi.fn().mockResolvedValue(undefined),
    setPitch: vi.fn().mockResolvedValue(undefined),
    setVoice: vi.fn().mockResolvedValue(undefined),
    getAllVoices: vi.fn().mockResolvedValue([]),
    getVoices: vi.fn().mockResolvedValue([]),
    getGranularities: vi.fn().mockReturnValue(['word', 'sentence'] as TTSGranularity[]),
    getCapabilities: vi.fn().mockImplementation(() => ({
      wordBoundaries: name === 'edge',
      mediaClock: name === 'edge',
      gapControl: name === 'edge',
      liveRateChange: false,
    })),
    getVoiceId: vi.fn().mockReturnValue('voice-1'),
    getSpeakingLang: vi.fn().mockReturnValue('en'),
  };
}

// --- Helper: create mock FoliateView ---

function createMockView(): FoliateView {
  const mockDoc = {
    querySelector: vi.fn().mockReturnValue(null),
  } as unknown as Document;

  return {
    renderer: {
      primaryIndex: 0,
      getContents: vi.fn().mockReturnValue([
        {
          doc: mockDoc,
          index: 0,
          overlayer: {
            remove: vi.fn(),
            add: vi.fn(),
          },
        },
      ]),
    },
    book: {
      sections: [
        { createDocument: vi.fn().mockResolvedValue(mockDoc) },
        { createDocument: vi.fn().mockResolvedValue(mockDoc) },
        { createDocument: vi.fn().mockResolvedValue(mockDoc) },
      ],
    },
    language: { isCJK: false },
    tts: null,
    getCFI: vi.fn().mockReturnValue('cfi-string'),
    resolveCFI: vi.fn().mockReturnValue({
      anchor: vi.fn().mockReturnValue(new Range()),
    }),
  } as unknown as FoliateView;
}

// --- Helper: create mock AppService ---

function createMockAppService(isAndroid = false, isIOS = false): AppService {
  return {
    isAndroidApp: isAndroid,
    isIOSApp: isIOS,
  } as unknown as AppService;
}

// A real Range over `text`, as foliate's TTS hands back.
function rangeOf(text: string): Range {
  const range = document.createRange();
  range.selectNodeContents(document.createTextNode(text));
  return range;
}

// --- Tests ---

describe('TTSController', () => {
  let controller: TTSController;
  let mockView: FoliateView;
  let mockAppService: AppService;

  // Controllers that kick off a detached `#speak` loop (the native-TTS tests
  // start speak() un-awaited and only assert on an early side-effect). They
  // must be stopped after the test, or the loop keeps running past teardown
  // and its deferred `set state` dispatch — queueMicrotask(() =>
  // dispatchEvent(new CustomEvent(...))) — fires once the jsdom env is gone,
  // where `CustomEvent` is Node's global rather than jsdom's and jsdom's
  // EventTarget rejects it as "parameter 1 is not of type 'Event'" (#5149).
  const speakingControllers: TTSController[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockView = createMockView();
    mockAppService = createMockAppService();
    controller = new TTSController(mockAppService, mockView, false);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    // Before anything that awaits a real timer: a fake-timer test that fails
    // mid-way never reaches its own useRealTimers, and would hang every test
    // after it on this shared clock.
    vi.useRealTimers();
    // Ensure controller is stopped after each test
    try {
      await controller.stop();
    } catch {
      // ignore
    }
    // Abort any detached speak loop started on a locally-created controller so
    // no trailing state change escapes into env teardown (see speakingControllers).
    for (const c of speakingControllers) {
      try {
        await c.stop();
      } catch {
        // ignore
      }
    }
    speakingControllers.length = 0;
    // Flush the deferred set-state dispatch microtasks while the jsdom realm
    // is still alive.
    await new Promise((resolve) => setTimeout(resolve, 0));
    vi.restoreAllMocks();
  });

  describe('iOS Web TTS silent audio ownership', () => {
    beforeEach(() => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)',
      );
      releaseUnblock.mockClear();
      unblock.mockClear();
      speakingControllers.push(controller);
    });

    test('releases the silent audio once reading starts with Web TTS', async () => {
      vi.mocked(TTSUtils.getPreferredClient).mockReturnValueOnce('web');
      await controller.init();
      await controller.initViewTTS(0);
      expect(
        releaseUnblock,
        'the silent audio is left alone until reading starts',
      ).not.toHaveBeenCalled();

      await controller.speak('<speak>hello</speak>');

      expect(controller.ttsClient).toBe(controller.ttsWebClient);
      expect(releaseUnblock, 'the silent audio is released for Web TTS').toHaveBeenCalled();
      expect(unblock, 'the silent audio stays released').not.toHaveBeenCalled();
    });

    test("releases it when the book's language picks Web TTS", async () => {
      await controller.init();
      await controller.initViewTTS(0);
      expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
      expect(unblock, 'the silent audio is left alone until reading starts').not.toHaveBeenCalled();

      vi.mocked(TTSUtils.getPreferredClientForLang).mockReturnValueOnce('web');
      await controller.setLang('ja');
      await controller.speak('<speak>hello</speak>');

      expect(controller.ttsClient).toBe(controller.ttsWebClient);
      expect(releaseUnblock, 'the silent audio is released for Web TTS').toHaveBeenCalled();
      expect(unblock, 'the silent audio stays released').not.toHaveBeenCalled();
    });

    test('restores it when switching from Web TTS to Edge', async () => {
      controller.ttsEdgeVoices = [{ id: 'edge-voice-1', name: 'Edge', lang: 'ja-JP' }];
      await controller.initViewTTS(0);

      await controller.setVoice('unknown-voice', 'ja');
      await controller.start();
      expect(controller.ttsClient).toBe(controller.ttsWebClient);
      expect(releaseUnblock, 'the silent audio is released for Web TTS').toHaveBeenCalledTimes(1);

      await controller.stop();
      await controller.setVoice('edge-voice-1', 'ja');
      await controller.start();
      expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
      expect(unblock, 'the silent audio is restored for Edge').toHaveBeenCalledTimes(1);
    });

    test('plays the silent audio for a voice change only in the browser on iOS', () => {
      controller.unblockSilentAudio();
      expect(unblock, 'played in the browser on iOS').toHaveBeenCalledTimes(1);

      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      );
      controller.unblockSilentAudio();
      expect(unblock, 'left alone on Windows').toHaveBeenCalledTimes(1);

      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)',
      );
      const iosApp = new TTSController(createMockAppService(false, true), mockView, false);
      iosApp.unblockSilentAudio();
      expect(unblock, 'left alone in the iOS app').toHaveBeenCalledTimes(1);
    });

    test('leaves the silent audio alone for Web TTS on Windows', async () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      );
      await controller.initViewTTS(0);

      await controller.setVoice('unknown-voice', 'ja');
      await controller.start();

      expect(releaseUnblock).not.toHaveBeenCalled();
      expect(unblock).not.toHaveBeenCalled();
    });

    // iPadOS Safari sends a desktop ("Macintosh") user agent.
    test('releases it for Web TTS in the browser on iPad', async () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15',
      );
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
      try {
        await controller.initViewTTS(0);

        await controller.setVoice('unknown-voice', 'ja');
        await controller.start();

        expect(controller.ttsClient).toBe(controller.ttsWebClient);
        expect(releaseUnblock, 'the silent audio is released on iPad').toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(navigator, 'maxTouchPoints');
      }
    });

    test('leaves it alone for Web TTS in the browser on a Mac', async () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15',
      );
      await controller.initViewTTS(0);

      await controller.setVoice('unknown-voice', 'ja');
      await controller.start();

      expect(releaseUnblock).not.toHaveBeenCalled();
      expect(unblock).not.toHaveBeenCalled();
    });
  });

  describe('constructor', () => {
    test('sets initial state to stopped', () => {
      expect(controller.state).toBe('stopped');
    });

    test('stores the view reference', () => {
      expect(controller.view).toBe(mockView);
    });

    test('stores appService', () => {
      expect(controller.appService).toBe(mockAppService);
    });

    test('sets isAuthenticated', () => {
      expect(controller.isAuthenticated).toBe(false);
      const authed = new TTSController(mockAppService, mockView, true);
      expect(authed.isAuthenticated).toBe(true);
    });

    test('defaults ttsRate to 1.0', () => {
      expect(controller.ttsRate).toBe(1.0);
    });

    test('defaults ttsLang to empty string', () => {
      expect(controller.ttsLang).toBe('');
    });

    test('defaults options to highlight/gray', () => {
      expect(controller.options).toEqual({ style: 'highlight', color: 'gray' });
    });

    test('uses webClient as default ttsClient', () => {
      expect(controller.ttsClient.name).toBe('web');
    });

    test('creates native client when isAndroidApp', () => {
      const androidService = createMockAppService(true);
      const c = new TTSController(androidService, mockView);
      expect(c.ttsNativeClient).not.toBeNull();
    });

    test('creates native client when isIOSApp', () => {
      const iosService = createMockAppService(false, true);
      const c = new TTSController(iosService, mockView);
      expect(c.ttsNativeClient).not.toBeNull();
    });

    test('creates and selects Linux system voices offline', async () => {
      const linuxService = { ...createMockAppService(), isLinuxApp: true };
      const c = new TTSController(linuxService, mockView);
      expect(c.ttsNativeClient).not.toBeNull();
      const voices = [{ id: 'speechd:espeak-ng:English', name: 'English', lang: 'en' }];
      vi.mocked(c.ttsNativeClient!.getAllVoices).mockResolvedValue(voices);
      vi.mocked(c.ttsEdgeClient.init).mockResolvedValue(false);
      vi.mocked(c.ttsWebClient.init).mockResolvedValue(false);
      await c.init();
      expect(c.ttsNativeVoices).toEqual(voices);
      expect(c.ttsClient).toBe(c.ttsNativeClient);
      await c.setVoice(voices[0]!.id, 'en');
      expect(c.ttsNativeClient!.setVoice).toHaveBeenCalledWith(voices[0]!.id);
    });

    test('keeps the other engines available when speech-dispatcher is unavailable', async () => {
      const linuxService = { ...createMockAppService(), isLinuxApp: true };
      const c = new TTSController(linuxService, mockView);
      expect(c.ttsNativeClient).not.toBeNull();
      vi.mocked(c.ttsNativeClient!.init).mockResolvedValue(false);
      await c.init();
      expect(c.ttsNativeVoices).toEqual([]);
      expect(c.ttsClient).toBe(c.ttsEdgeClient);
    });

    test('does not create native client on other desktop platforms or web', () => {
      expect(controller.ttsNativeClient).toBeNull();
    });

    test('stores preprocessCallback', () => {
      const cb = vi.fn();
      const c = new TTSController(mockAppService, mockView, false, cb);
      expect(c.preprocessCallback).toBe(cb);
    });

    test('stores onSectionChange callback', () => {
      const cb = vi.fn();
      const c = new TTSController(mockAppService, mockView, false, undefined, cb);
      expect(c.onSectionChange).toBe(cb);
    });
  });

  describe('init', () => {
    test('initialises edge and web clients', async () => {
      await controller.init();

      expect(controller.ttsEdgeClient.init).toHaveBeenCalled();
      expect(controller.ttsWebClient.init).toHaveBeenCalled();
    });

    test('initialises the engines concurrently, not one after another', async () => {
      // Each init can take seconds (Edge synthesizes a probe sentence, system
      // TTS waits for its voice list); in sequence they add up before play.
      let edgeDone!: (ok: boolean) => void;
      vi.mocked(controller.ttsEdgeClient.init).mockImplementation(
        () => new Promise<boolean>((resolve) => (edgeDone = resolve)),
      );
      const ready = controller.init();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(controller.ttsWebClient.init).toHaveBeenCalled();
      edgeDone(true);
      await ready;
      expect(controller.ttsClient.name).toBe('edge');
    });

    test('sets ttsClient to first available client (edge)', async () => {
      await controller.init();
      // edge inits first and succeeds, so it becomes the active client
      expect(controller.ttsClient.name).toBe('edge');
    });

    test('fetches voices from web and edge clients', async () => {
      await controller.init();

      expect(controller.ttsWebClient.getAllVoices).toHaveBeenCalled();
      expect(controller.ttsEdgeClient.getAllVoices).toHaveBeenCalled();
    });

    test('respects preferred client from TTSUtils', async () => {
      vi.mocked(TTSUtils.getPreferredClient).mockReturnValue('web');
      await controller.init();
      expect(controller.ttsClient.name).toBe('web');
    });

    test('falls back to web client when preferred client not found', async () => {
      vi.mocked(TTSUtils.getPreferredClient).mockReturnValue('nonexistent');
      await controller.init();
      // first available is edge
      expect(controller.ttsClient.name).toBe('edge');
    });

    test('also initializes native client on Android', async () => {
      const androidService = createMockAppService(true);
      const c = new TTSController(androidService, mockView);
      await c.init();
      expect(c.ttsNativeClient!.init).toHaveBeenCalled();
      expect(c.ttsNativeClient!.getAllVoices).toHaveBeenCalled();
    });
  });

  describe('setRate', () => {
    test('updates ttsRate and state', async () => {
      await controller.setRate(1.5);
      expect(controller.ttsRate).toBe(1.5);
      expect(controller.state).toBe('setrate-paused');
    });

    test('delegates to ttsClient.setRate', async () => {
      await controller.setRate(2.0);
      expect(controller.ttsClient.setRate).toHaveBeenCalledWith(2.0);
    });
  });

  describe('supportsGapControl', () => {
    test('returns true when ttsClient is the edge client', () => {
      controller.ttsClient = controller.ttsEdgeClient;
      expect(controller.supportsGapControl()).toBe(true);
    });

    test('returns false when ttsClient is not the edge client', () => {
      controller.ttsClient = controller.ttsWebClient;
      expect(controller.supportsGapControl()).toBe(false);
    });
  });

  describe('setSentenceGap', () => {
    test('delegates to ttsEdgeClient.setSentenceGap with the given value', () => {
      controller.setSentenceGap(0.5);
      expect(controller.ttsEdgeClient.setSentenceGap).toHaveBeenCalledWith(0.5);
    });
  });

  describe('setVoice', () => {
    test('switches to edge client when voice found in edge voices', async () => {
      controller.ttsEdgeVoices = [{ id: 'edge-voice-1', name: 'Edge Voice', lang: 'en-US' }];
      await controller.setVoice('edge-voice-1', 'en');

      expect(controller.ttsClient.name).toBe('edge');
      expect(controller.state).toBe('setvoice-paused');
      expect(TTSUtils.setPreferredClient).toHaveBeenCalledWith('edge', '');
      expect(TTSUtils.setPreferredVoice).toHaveBeenCalledWith('edge', 'en', 'edge-voice-1');
    });

    test('switches to web client when voice not in edge or native', async () => {
      controller.ttsEdgeVoices = [{ id: 'edge-voice-1', name: 'Edge Voice', lang: 'en-US' }];
      await controller.setVoice('unknown-voice', 'en');

      expect(controller.ttsClient.name).toBe('web');
    });

    test('switches to native client when voice found in native voices', async () => {
      const androidService = createMockAppService(true);
      const c = new TTSController(androidService, mockView);
      await c.init();
      c.ttsNativeVoices = [{ id: 'native-v', name: 'Native', lang: 'en-US' }];
      await c.setVoice('native-v', 'en');

      expect(c.ttsClient.name).toBe('native');
    });

    test('throws when native voice found but native client unavailable', async () => {
      // non-android, ttsNativeClient is null, but we force nativeVoices
      controller.ttsNativeVoices = [{ id: 'native-v', name: 'Native', lang: 'en-US' }];
      controller.ttsEdgeVoices = [];

      await expect(controller.setVoice('native-v', 'en')).rejects.toThrow(
        'Native TTS client is not available',
      );
    });

    test('skips disabled voices', async () => {
      controller.ttsEdgeVoices = [
        { id: 'edge-voice-1', name: 'Edge Voice', lang: 'en-US', disabled: true },
      ];
      await controller.setVoice('edge-voice-1', 'en');
      // Should fall through to web since edge voice is disabled
      expect(controller.ttsClient.name).toBe('web');
    });

    test('uses empty voiceId to match any non-disabled voice', async () => {
      controller.ttsEdgeVoices = [{ id: 'edge-v', name: 'Edge', lang: 'en-US' }];
      await controller.setVoice('', 'en');
      expect(controller.ttsClient.name).toBe('edge');
    });

    test('sets rate on newly selected client', async () => {
      controller.ttsRate = 1.8;
      controller.ttsEdgeVoices = [{ id: 'ev', name: 'E', lang: 'en-US' }];
      await controller.setVoice('ev', 'en');
      expect(controller.ttsClient.setRate).toHaveBeenCalledWith(1.8);
    });
  });

  describe('getVoices', () => {
    test('aggregates voices from all clients', async () => {
      const edgeVoices: TTSVoicesGroup[] = [
        { id: 'eg', name: 'Edge', voices: [{ id: 'e1', name: 'E1', lang: 'en-US' }] },
      ];
      const webVoices: TTSVoicesGroup[] = [
        { id: 'wg', name: 'Web', voices: [{ id: 'w1', name: 'W1', lang: 'en-US' }] },
      ];
      vi.mocked(controller.ttsEdgeClient.getVoices).mockResolvedValue(edgeVoices);
      vi.mocked(controller.ttsWebClient.getVoices).mockResolvedValue(webVoices);

      const result = await controller.getVoices('en');
      expect(result).toEqual([...edgeVoices, ...webVoices]);
    });

    test('includes native voices when available', async () => {
      const androidService = createMockAppService(true);
      const c = new TTSController(androidService, mockView);
      await c.init();

      const nativeVoices: TTSVoicesGroup[] = [
        { id: 'ng', name: 'Native', voices: [{ id: 'n1', name: 'N1', lang: 'en-US' }] },
      ];
      vi.mocked(c.ttsNativeClient!.getVoices).mockResolvedValue(nativeVoices);
      vi.mocked(c.ttsEdgeClient.getVoices).mockResolvedValue([]);
      vi.mocked(c.ttsWebClient.getVoices).mockResolvedValue([]);

      const result = await c.getVoices('en');
      expect(result).toEqual(nativeVoices);
    });

    test('lists Edge before the system voices, and Web last', async () => {
      const c = new TTSController(createMockAppService(true), mockView);
      await c.init();
      const group = (id: string): TTSVoicesGroup[] => [
        { id, name: id, voices: [{ id: `${id}-1`, name: id, lang: 'en-US' }] },
      ];
      vi.mocked(c.ttsNativeClient!.getVoices).mockResolvedValue(group('native'));
      vi.mocked(c.ttsEdgeClient.getVoices).mockResolvedValue(group('edge'));
      vi.mocked(c.ttsWebClient.getVoices).mockResolvedValue(group('web'));
      expect((await c.getVoices('en')).map((g) => g.id)).toEqual(['edge', 'native', 'web']);
    });
  });

  describe('getVoiceId', () => {
    test('delegates to ttsClient.getVoiceId', () => {
      const result = controller.getVoiceId();
      expect(result).toBe('voice-1');
      expect(controller.ttsClient.getVoiceId).toHaveBeenCalled();
    });
  });

  describe('getSpeakingLang', () => {
    test('delegates to ttsClient.getSpeakingLang', () => {
      const result = controller.getSpeakingLang();
      expect(result).toBe('en');
    });
  });

  describe('setTargetLang', () => {
    test('sets ttsTargetLang', () => {
      controller.setTargetLang('fr');
      expect(controller.ttsTargetLang).toBe('fr');
    });
  });

  describe('setLang', () => {
    test('sets ttsLang and calls setPrimaryLang', async () => {
      await controller.init();
      await controller.setLang('zh');
      expect(controller.ttsLang).toBe('zh');
    });
  });

  describe('setPrimaryLang', () => {
    test('calls setPrimaryLang on initialized clients', async () => {
      // Mark clients as initialized
      controller.ttsEdgeClient.initialized = true;
      controller.ttsWebClient.initialized = true;

      await controller.setPrimaryLang('fr');

      expect(controller.ttsEdgeClient.setPrimaryLang).toHaveBeenCalledWith('fr');
      expect(controller.ttsWebClient.setPrimaryLang).toHaveBeenCalledWith('fr');
    });

    test('skips uninitialised clients', async () => {
      controller.ttsEdgeClient.initialized = false;
      controller.ttsWebClient.initialized = false;

      await controller.setPrimaryLang('de');

      expect(controller.ttsEdgeClient.setPrimaryLang).not.toHaveBeenCalled();
      expect(controller.ttsWebClient.setPrimaryLang).not.toHaveBeenCalled();
    });
  });

  describe('updateHighlightOptions', () => {
    test('updates style and color', () => {
      controller.updateHighlightOptions({ style: 'underline', color: 'red' });
      expect(controller.options).toEqual({ style: 'underline', color: 'red' });
    });
  });

  describe('state transitions', () => {
    test('pause sets state to paused', async () => {
      controller.state = 'playing';
      await controller.pause();
      expect(controller.state).toBe('paused');
    });

    test('pause sets stop-paused when client.pause fails', async () => {
      controller.state = 'playing';
      vi.mocked(controller.ttsClient.pause).mockResolvedValue(false);
      await controller.pause();
      expect(controller.state).toBe('stop-paused');
    });

    test('text that starts paused is read on Play, not before', async () => {
      const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
      // Loading ahead asks the client too, with a third argument.
      const read = () =>
        vi.mocked(controller.ttsClient.speak).mock.calls.filter(([, , preload]) => !preload);
      await controller.speak('<speak>hello</speak>', false, undefined, () => true);
      await settle();
      expect(controller.state).toBe('paused');
      expect(read()).toHaveLength(0);

      await controller.resume();
      await settle();
      expect(read()[0]?.[0]).toBe('<speak>hello</speak>');
      await controller.stop();
    });

    test('resume sets state to playing', async () => {
      controller.state = 'paused';
      await controller.resume();
      expect(controller.state).toBe('playing');
      expect(controller.ttsClient.resume).toHaveBeenCalled();
    });

    test('error sets state to stopped', () => {
      controller.state = 'playing';
      controller.error(new Error('test'));
      expect(controller.state).toBe('stopped');
    });

    test('error preserves state for AbortError (DOMException-style)', () => {
      // iOS audio.play() and AbortSignal-aware fetches reject with a DOMException
      // whose name is 'AbortError'. Treating it as a real error desyncs the state
      // machine: subsequent rate changes see state !== 'playing' and skip the
      // stop+start cycle, and #speak's auto-forward gate fails.
      controller.state = 'playing';
      const abort = new Error('The operation was aborted.');
      abort.name = 'AbortError';
      controller.error(abort);
      expect(controller.state).toBe('playing');
    });

    test('error preserves state for our internal Aborted message', () => {
      // EdgeTTSClient and NativeTTSClient resolve the inner promise with
      // { code: 'error', message: 'Aborted' } on signal abort; if that bubbles
      // through any catch path it must not flip state to 'stopped'.
      controller.state = 'playing';
      controller.error(new Error('Aborted'));
      expect(controller.state).toBe('playing');
    });

    test('play calls start when not playing', () => {
      controller.state = 'stopped';
      const startSpy = vi.spyOn(controller, 'start').mockResolvedValue();
      controller.play();
      expect(startSpy).toHaveBeenCalled();
    });

    test('play calls pause when playing', () => {
      controller.state = 'playing';
      const pauseSpy = vi.spyOn(controller, 'pause').mockResolvedValue();
      controller.play();
      expect(pauseSpy).toHaveBeenCalled();
    });
  });

  describe('dispatchSpeakMark', () => {
    test('dispatches tts-speak-mark event with empty text when no mark', () => {
      const listener = vi.fn();
      controller.addEventListener('tts-speak-mark', listener);
      controller.dispatchSpeakMark();
      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0]![0] as CustomEvent;
      expect(event.detail).toEqual({ text: '' });
    });

    test('dispatches tts-speak-mark with provided mark', () => {
      const listener = vi.fn();
      controller.addEventListener('tts-speak-mark', listener);
      const mark = { offset: 0, name: '0', text: 'hello', language: 'en' };
      controller.dispatchSpeakMark(mark);
      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0]![0] as CustomEvent;
      expect(event.detail).toEqual(mark);
    });

    test('dispatches tts-highlight-mark when mark name is not -1', () => {
      const highlightListener = vi.fn();
      controller.addEventListener('tts-highlight-mark', highlightListener);

      // We need view.tts to exist for setMark to be called
      mockView.tts = {
        setMark: vi.fn().mockReturnValue(new Range()),
      } as unknown as FoliateView['tts'];

      const mark = { offset: 0, name: '0', text: 'hello', language: 'en' };
      controller.dispatchSpeakMark(mark);
      expect(highlightListener).toHaveBeenCalledTimes(1);
    });

    test('does not dispatch highlight when mark name is -1', () => {
      const highlightListener = vi.fn();
      controller.addEventListener('tts-highlight-mark', highlightListener);

      const mark = { offset: 0, name: '-1', text: 'hello', language: 'en' };
      controller.dispatchSpeakMark(mark);
      expect(highlightListener).not.toHaveBeenCalled();
    });
  });

  describe('word highlighting (prepareSpeakWords / dispatchSpeakWord)', () => {
    const getOverlayer = () =>
      (
        mockView.renderer.getContents() as unknown as Array<{
          overlayer: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
        }>
      )[0]!.overlayer;

    const makeSentenceRange = () => {
      document.body.innerHTML = '<p>Hello brave world</p>';
      const textNode = document.body.firstElementChild!.firstChild as Text;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, textNode.length);
      return range;
    };

    const armWithSentence = async (range: Range, markName = '0') => {
      await controller.initViewTTS(0);
      // A client that reports word boundaries, as word mode needs.
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: true,
        gapControl: false,
        liveRateChange: false,
      }) as unknown as typeof controller.ttsClient.getCapabilities;
      mockView.tts = {
        setMark: vi.fn().mockReturnValue(range),
        getLastRange: vi.fn().mockImplementation(() => range.cloneRange()),
      } as unknown as FoliateView['tts'];
      controller.dispatchSpeakMark({
        offset: 0,
        name: markName,
        text: 'Hello brave world',
        language: 'en',
      });
    };

    const addedKeys = () => getOverlayer().add.mock.calls.map((call) => call[0]);

    test('word mode tints the sentence at its mark; the first word waits for its audio', async () => {
      await armWithSentence(makeSentenceRange());
      // The tint shows where reading is even while the audio is pending.
      expect(addedKeys()).toEqual(['tts-sentence']);
      getOverlayer().add.mockClear();
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      expect(addedKeys()).toEqual([]);

      vi.mocked(mockView.getCFI).mockClear();
      controller.dispatchSpeakWord(0);
      expect(addedKeys()).toEqual(['tts-highlight']);
      expect(String(vi.mocked(mockView.getCFI).mock.calls[0]![1])).toBe('Hello');
    });

    test('the sentence tint covers a ruby word its range starts in', async () => {
      // Read Aloud speaks a kana reading, so a sentence that opens on a word
      // with furigana starts inside its <rt>, which the overlayer never paints.
      document.body.innerHTML = '<p><ruby>彼<rt>かれ</rt></ruby>は走った。</p>';
      const p = document.body.firstElementChild!;
      const range = document.createRange();
      range.setStart(p.querySelector('rt')!.firstChild!, 0);
      range.setEnd(p.lastChild!, (p.lastChild as Text).length);
      // Round-trip the range through the CFI, so the overlay gets what was resolved.
      let resolved: Range | undefined;
      vi.mocked(mockView.getCFI).mockImplementation((_index, r) => {
        resolved = r as Range;
        return 'cfi';
      });
      vi.mocked(mockView.resolveCFI).mockReturnValue({ index: 0, anchor: () => resolved! });

      await armWithSentence(range);

      const [key, tinted] = getOverlayer().add.mock.calls[0]!;
      expect(key).toBe('tts-sentence');
      expect(String(tinted)).toBe('彼かれは走った。');
    });

    test('e-ink drops the sentence tint and keeps only the word highlight', async () => {
      // A translucent fill reads as a gray smear on e-ink and repaints the
      // panel every sentence; the word highlight alone is enough there.
      controller.sentenceTint = false;
      await armWithSentence(makeSentenceRange());
      expect(addedKeys()).toEqual([]);
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(0);
      expect(addedKeys()).toEqual(['tts-highlight']);
      getOverlayer().add.mockClear();
      controller.reapplyCurrentHighlight();
      expect(addedKeys()).toEqual(['tts-highlight']);
    });

    test('the next sentence replaces the tint and clears the last word', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(2);
      getOverlayer().remove.mockClear();
      getOverlayer().add.mockClear();
      await armWithSentence(makeSentenceRange(), '1');
      expect(getOverlayer().remove).toHaveBeenCalledWith('tts-highlight');
      expect(getOverlayer().remove).toHaveBeenCalledWith('tts-sentence');
      expect(addedKeys()).toEqual(['tts-sentence']);
    });

    test('prepareSpeakWords with no words falls back to the full-sentence highlight', async () => {
      await armWithSentence(makeSentenceRange());
      vi.mocked(mockView.getCFI).mockClear();
      controller.prepareSpeakWords([]);

      const getCFICalls = vi.mocked(mockView.getCFI).mock.calls;
      expect(getCFICalls.length).toBeGreaterThanOrEqual(1);
      expect(String(getCFICalls[0]![1])).toBe('Hello brave world');
      // The sentence tint from the mark, then the full-sentence highlight.
      expect(addedKeys()).toEqual(['tts-sentence', 'tts-highlight']);
    });

    test('dispatchSpeakWord highlights the word sub-range of the current sentence', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);

      vi.mocked(mockView.getCFI).mockClear();
      getOverlayer().add.mockClear();
      controller.dispatchSpeakWord(1);

      const getCFICalls = vi.mocked(mockView.getCFI).mock.calls;
      expect(getCFICalls.length).toBeGreaterThanOrEqual(1);
      expect(String(getCFICalls[0]![1])).toBe('brave');
      expect(getOverlayer().add).toHaveBeenCalledTimes(1);
      expect(getOverlayer().add.mock.calls[0]![0]).toBe('tts-highlight');
    });

    test('word indexes can be dispatched out of order after a seek back', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);

      controller.dispatchSpeakWord(2);
      vi.mocked(mockView.getCFI).mockClear();
      controller.dispatchSpeakWord(0);

      const getCFICalls = vi.mocked(mockView.getCFI).mock.calls;
      expect(getCFICalls.length).toBeGreaterThanOrEqual(1);
      expect(String(getCFICalls[0]![1])).toBe('Hello');
    });

    test('does not highlight words for one-time marks (name -1)', async () => {
      await armWithSentence(makeSentenceRange(), '-1');
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(0);

      expect(getOverlayer().add).not.toHaveBeenCalled();
    });

    test('a new speak mark clears previously prepared words', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(0);
      expect(addedKeys()).toEqual(['tts-sentence', 'tts-highlight']);

      controller.dispatchSpeakMark({
        offset: 0,
        name: '1',
        text: 'Hello brave world',
        language: 'en',
      });
      getOverlayer().add.mockClear();
      controller.dispatchSpeakWord(0);
      expect(getOverlayer().add).not.toHaveBeenCalled();
    });

    test('unmatched first word does not highlight but later words still align', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['BOGUS', 'brave']);

      // First word unmatched: nothing to draw for it.
      getOverlayer().add.mockClear();
      controller.dispatchSpeakWord(0);
      expect(getOverlayer().add).not.toHaveBeenCalled();

      vi.mocked(mockView.getCFI).mockClear();
      controller.dispatchSpeakWord(1);
      const getCFICalls = vi.mocked(mockView.getCFI).mock.calls;
      expect(getCFICalls.length).toBeGreaterThanOrEqual(1);
      expect(String(getCFICalls[0]![1])).toBe('brave');
    });

    test('a sentence whose audio has no words is not followed word by word', async () => {
      await armWithSentence(makeSentenceRange());
      expect(controller.followsWords).toBe(true);
      // Its audio starts with no words.
      controller.dispatchSpeakMark(
        { offset: 0, name: '0', text: 'Hello', language: 'en' },
        false,
        false,
      );
      expect(controller.followsWords).toBe(false);

      // The next sentence is marked before its audio is ready.
      await armWithSentence(makeSentenceRange(), '1');
      expect(controller.followsWords).toBe(true);
      controller.setHighlightGranularity('sentence');
      expect(controller.followsWords).toBe(false);
    });

    test('reapplyCurrentHighlight re-draws the current word during word mode', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(1);

      vi.mocked(mockView.getCFI).mockClear();
      controller.reapplyCurrentHighlight();

      const getCFICalls = vi.mocked(mockView.getCFI).mock.calls;
      expect(getCFICalls.length).toBeGreaterThanOrEqual(1);
      expect(getCFICalls.map((call) => String(call[1]))).toContain('brave');
    });

    test('reapplyCurrentHighlight re-draws the whole sentence when not in word mode', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords([]);

      vi.mocked(mockView.getCFI).mockClear();
      controller.reapplyCurrentHighlight();

      const getCFICalls = vi.mocked(mockView.getCFI).mock.calls;
      expect(getCFICalls.length).toBeGreaterThanOrEqual(1);
      expect(String(getCFICalls[0]![1])).toBe('Hello brave world');
    });

    test('reapplyCurrentHighlight keeps the sentence of a voice that reports no words', async () => {
      await armWithSentence(makeSentenceRange());
      controller.state = 'playing';
      controller.prepareSpeakWords([]);
      getOverlayer().add.mockClear();

      controller.reapplyCurrentHighlight();

      expect(addedKeys()).toEqual(['tts-sentence', 'tts-highlight']);
    });

    test('a page move while paused keeps the tint of a sentence with no word sounded', async () => {
      // Paused after Next (mark only) and paused before the first word (words
      // known): the tint marks the sentence, and a scroll must not turn it
      // into a full-strength highlight.
      for (const words of [null, ['Hello', 'brave', 'world']]) {
        await armWithSentence(makeSentenceRange());
        if (words) controller.prepareSpeakWords(words);
        controller.state = 'paused';
        getOverlayer().add.mockClear();

        controller.reapplyCurrentHighlight();

        expect(addedKeys()).toEqual(['tts-sentence']);
      }
    });

    test('a page move after a switch to word mode leaves only the tint', async () => {
      // The sentence was drawn in full in sentence mode; word mode marks a
      // sentence with no word lit by the tint alone, paused or playing.
      for (const state of ['paused', 'playing'] as const) {
        controller.setHighlightGranularity('sentence');
        await armWithSentence(makeSentenceRange());
        controller.setHighlightGranularity('word');
        controller.state = state;
        getOverlayer().add.mockClear();
        getOverlayer().remove.mockClear();

        controller.reapplyCurrentHighlight();

        expect(addedKeys()).toEqual(['tts-sentence']);
        expect(getOverlayer().remove).toHaveBeenCalledWith('tts-highlight');
      }
    });

    test('a page move while paused on e-ink draws the sentence that has no tint', async () => {
      controller.sentenceTint = false;
      await armWithSentence(makeSentenceRange());
      controller.state = 'paused';
      getOverlayer().add.mockClear();

      controller.reapplyCurrentHighlight();

      expect(addedKeys()).toEqual(['tts-highlight']);
    });

    test('dispatchSpeakWord emits tts-highlight-word for word-level page following', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);

      const listener = vi.fn();
      controller.addEventListener('tts-highlight-word', listener);
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-word');
      controller.dispatchSpeakWord(1);

      expect(listener).toHaveBeenCalledTimes(1);
      const ev = listener.mock.calls[0]![0] as CustomEvent;
      expect(ev.detail).toEqual({ cfi: 'cfi-word' });
    });

    test('dispatchSpeakWord does not emit a word event when the word is unmatched', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['BOGUS', 'brave']);

      const listener = vi.fn();
      controller.addEventListener('tts-highlight-word', listener);
      controller.dispatchSpeakWord(0); // unmatched → no range, no event
      expect(listener).not.toHaveBeenCalled();
    });

    test('getCurrentHighlightCfi returns the word cfi in word mode, null otherwise', async () => {
      await armWithSentence(makeSentenceRange());
      // Not in word mode until prepareSpeakWords with words.
      expect(controller.getCurrentHighlightCfi()).toBeNull();

      vi.mocked(mockView.getCFI).mockReturnValue('cfi-word');
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(1);
      expect(controller.getCurrentHighlightCfi()).toBe('cfi-word');

      // Empty (sentence fallback) leaves word mode → null so the caller uses
      // the sentence-level ttsLocation.
      controller.prepareSpeakWords([]);
      expect(controller.getCurrentHighlightCfi()).toBeNull();
    });

    test('granularity "sentence" forces sentence highlighting (skips word-by-word)', async () => {
      controller.setHighlightGranularity('sentence');
      await armWithSentence(makeSentenceRange());
      getOverlayer().add.mockClear();
      // Even when the client reports word boundaries and calls prepareSpeakWords,
      // the user's "sentence" choice keeps highlighting at the sentence level: the
      // sentence highlight was already drawn at mark dispatch (not suppressed), so
      // prepareSpeakWords is a no-op and word mode never engages.
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      expect(getOverlayer().add).not.toHaveBeenCalled();
      expect(controller.getCurrentHighlightCfi()).toBeNull();
    });

    test('granularity "word" (default) still highlights word-by-word', async () => {
      controller.setHighlightGranularity('word');
      await armWithSentence(makeSentenceRange());
      getOverlayer().add.mockClear();
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(0);
      expect(addedKeys()).toEqual(['tts-highlight']);
      expect(controller.getCurrentHighlightCfi()).not.toBeNull();
    });
  });

  describe('tts-position event', () => {
    const makeSentenceRange = () => {
      document.body.innerHTML = '<p>Hello brave world</p>';
      const textNode = document.body.firstElementChild!.firstChild as Text;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, textNode.length);
      return range;
    };

    const armWithSentence = async (range: Range, markName = '0') => {
      await controller.initViewTTS(0);
      mockView.tts = {
        setMark: vi.fn().mockReturnValue(range),
        getLastRange: vi.fn().mockImplementation(() => range.cloneRange()),
      } as unknown as FoliateView['tts'];
      controller.dispatchSpeakMark({
        offset: 0,
        name: markName,
        text: 'Hello brave world',
        language: 'en',
      });
    };

    test('dispatchSpeakMark emits tts-position with kind sentence, cfi, sectionIndex and sequence', async () => {
      await controller.initViewTTS(0);
      mockView.tts = {
        setMark: vi.fn().mockReturnValue(new Range()),
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-sentence');

      const listener = vi.fn();
      controller.addEventListener('tts-position', listener);

      controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'hello', language: 'en' });

      expect(listener).toHaveBeenCalledTimes(1);
      const ev = listener.mock.calls[0]![0] as CustomEvent;
      expect(ev.detail.kind).toBe('sentence');
      expect(ev.detail.cfi).toBe('cfi-sentence');
      // initViewTTS(0) set the TTS section index to 0.
      expect(ev.detail.sectionIndex).toBe(0);
      expect(typeof ev.detail.sequence).toBe('number');
    });

    test('dispatchSpeakWord emits tts-position with kind word', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);

      const listener = vi.fn();
      controller.addEventListener('tts-position', listener);
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-word');
      controller.dispatchSpeakWord(1);

      expect(listener).toHaveBeenCalledTimes(1);
      const ev = listener.mock.calls[0]![0] as CustomEvent;
      expect(ev.detail.kind).toBe('word');
      expect(ev.detail.cfi).toBe('cfi-word');
      expect(ev.detail.sectionIndex).toBe(0);
      expect(typeof ev.detail.sequence).toBe('number');
    });

    test('sequence strictly increases across successive emits', async () => {
      await armWithSentence(makeSentenceRange());
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-x');

      const sequences: number[] = [];
      controller.addEventListener('tts-position', (e) => {
        sequences.push((e as CustomEvent).detail.sequence);
      });

      // word emit
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(1);
      // sentence emit
      controller.dispatchSpeakMark({ offset: 0, name: '1', text: 'hello', language: 'en' });
      // another word emit
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      controller.dispatchSpeakWord(2);

      expect(sequences.length).toBeGreaterThanOrEqual(3);
      for (let i = 1; i < sequences.length; i++) {
        expect(sequences[i]!).toBeGreaterThan(sequences[i - 1]!);
      }
    });

    test('a fresh controller continues the sequence instead of restarting', async () => {
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-x');

      // Emit one sentence position from a controller and return its sequence.
      const emitOnce = async (c: TTSController) => {
        await c.initViewTTS(0);
        mockView.tts = {
          setMark: vi.fn().mockReturnValue(makeSentenceRange()),
          getLastRange: vi.fn().mockImplementation(() => makeSentenceRange()),
        } as unknown as FoliateView['tts'];
        let seq = -1;
        const handler = (e: Event) => {
          seq = (e as CustomEvent).detail.sequence;
        };
        c.addEventListener('tts-position', handler);
        c.dispatchSpeakMark({ offset: 0, name: '0', text: 'hello', language: 'en' });
        c.removeEventListener('tts-position', handler);
        return seq;
      };

      const firstSeq = await emitOnce(controller);
      // A new `tts-speak` builds a fresh TTSController (see useTTSControl). A
      // per-instance counter would restart, so the new session's first sequence
      // would be <= the previous session's and a consumer holding
      // `lastSequenceSeen` would drop it. A module-level counter keeps the
      // sequence strictly increasing across sessions.
      const controller2 = new TTSController(mockAppService, mockView, false);
      const secondSeq = await emitOnce(controller2);

      expect(secondSeq).toBeGreaterThan(firstSeq);
    });
  });

  describe('redispatchPosition', () => {
    const makeSentenceRange = () => {
      document.body.innerHTML = '<p>Hello brave world</p>';
      const textNode = document.body.firstElementChild!.firstChild as Text;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, textNode.length);
      return range;
    };

    const armWithSentence = async (range: Range, markName = '0') => {
      await controller.initViewTTS(0);
      mockView.tts = {
        setMark: vi.fn().mockReturnValue(range),
        getLastRange: vi.fn().mockImplementation(() => range.cloneRange()),
      } as unknown as FoliateView['tts'];
      controller.dispatchSpeakMark({
        offset: 0,
        name: markName,
        text: 'Hello brave world',
        language: 'en',
      });
    };

    test('re-emits the current sentence position when not in word mode', async () => {
      await armWithSentence(makeSentenceRange());
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-sentence');

      const listener = vi.fn();
      controller.addEventListener('tts-position', listener);
      controller.redispatchPosition();

      expect(listener).toHaveBeenCalledTimes(1);
      const ev = listener.mock.calls[0]![0] as CustomEvent;
      expect(ev.detail.kind).toBe('sentence');
      expect(ev.detail.cfi).toBe('cfi-sentence');
      expect(ev.detail.sectionIndex).toBe(0);
      expect(typeof ev.detail.sequence).toBe('number');
    });

    test('re-emits the current word position when in word mode', async () => {
      await armWithSentence(makeSentenceRange());
      controller.prepareSpeakWords(['Hello', 'brave', 'world']);
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-word');
      controller.dispatchSpeakWord(1);

      const listener = vi.fn();
      controller.addEventListener('tts-position', listener);
      controller.redispatchPosition();

      expect(listener).toHaveBeenCalledTimes(1);
      const ev = listener.mock.calls[0]![0] as CustomEvent;
      expect(ev.detail.kind).toBe('word');
      expect(ev.detail.cfi).toBe('cfi-word');
    });

    test('uses a fresh, strictly increasing sequence on each call', async () => {
      await armWithSentence(makeSentenceRange());
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-x');

      const sequences: number[] = [];
      controller.addEventListener('tts-position', (e) => {
        sequences.push((e as CustomEvent).detail.sequence);
      });
      controller.redispatchPosition();
      controller.redispatchPosition();

      expect(sequences.length).toBe(2);
      expect(sequences[1]!).toBeGreaterThan(sequences[0]!);
    });

    test('is a no-op when TTS is inactive (no section)', () => {
      const listener = vi.fn();
      controller.addEventListener('tts-position', listener);
      controller.redispatchPosition();
      expect(listener).not.toHaveBeenCalled();
    });
  });

  test('does not save the outgoing text under the next section while it opens', async () => {
    await controller.initViewTTS(0);
    vi.mocked(mockView.tts!.next).mockReturnValue(undefined);
    vi.mocked(mockView.tts!.getLastRange).mockReturnValue(rangeOf('Outgoing passage'));
    expect(controller.getSpokenSentence()?.text).toBe('Outgoing passage');

    let releaseSection!: () => void;
    const opening = new Promise<void>((resolve) => {
      releaseSection = resolve;
    });
    let notifyOpening!: () => void;
    const startedOpening = new Promise<void>((resolve) => {
      notifyOpening = resolve;
    });
    controller.onSectionChange = async () => {
      notifyOpening();
      await opening;
    };
    const advancing = controller.forward();
    await startedOpening;
    try {
      expect(controller.getSpokenSentence()).toBeNull();
    } finally {
      releaseSection();
      await advancing;
    }
  });

  // A fixed-layout page is a frame of its own: its text is measured from the
  // page, while the scrolled renderer counts from the book's start.
  describe('isSoundingSentenceOnScreen on a fixed-layout page', () => {
    const sentenceAt = (top: number) => {
      const frame = document.createElement('iframe');
      // The page's top is 150px above the view's, drawn at 1.5x its 1000px
      // layout height.
      frame.getBoundingClientRect = () => ({ x: 0, y: -100, width: 900, height: 1500 }) as DOMRect;
      Object.defineProperty(frame, 'offsetHeight', { value: 1000 });
      return {
        startContainer: { ownerDocument: { defaultView: { frameElement: frame } } },
        getClientRects: () => [{ x: 40, y: top, width: 300, height: 20 }],
      } as unknown as Range;
    };

    beforeEach(() => {
      Object.assign(mockView.book, { rendition: { layout: 'pre-paginated' } });
      // The view shows 5000px to 5476px down the book, 50px down the window.
      Object.assign(mockView.renderer, {
        scrolled: true,
        sideProp: 'height',
        start: 5000,
        end: 5476,
        getBoundingClientRect: () => ({ x: 0, y: 50, width: 600, height: 476 }) as DOMRect,
      });
    });

    test('counts a sentence shown on the page as on screen', () => {
      // At 300 on the page: 5000 + (-100 - 50) + 300 x 1.5 = 5300.
      mockView.tts = { getLastRange: () => sentenceAt(300) } as unknown as FoliateView['tts'];
      expect(controller.isSoundingSentenceOnScreen()).toBe(true);
    });

    test('counts a sentence below the view as off screen', () => {
      // At 500 on the page: 4850 + 750 = 5600, past 5476.
      mockView.tts = { getLastRange: () => sentenceAt(500) } as unknown as FoliateView['tts'];
      expect(controller.isSoundingSentenceOnScreen()).toBe(false);
    });

    // Scrolled a little further by the reader, the next page is under the
    // middle of the view while the page being read is still on screen.
    test('highlights the sentence on its own page while the next page is shown', async () => {
      const overlayerOf = () => ({ remove: vi.fn(), add: vi.fn() });
      const page = { doc: document, index: 1, overlayer: overlayerOf() };
      const nextPage = { doc: document, index: 2, overlayer: overlayerOf() };
      Object.assign(mockView.renderer, { getContents: () => [page, nextPage], primaryIndex: 2 });
      vi.mocked(mockView.resolveCFI).mockReturnValue({
        index: 1,
        anchor: () => document.createRange(),
      });
      await controller.initViewTTS(1);
      mockView.tts = {
        getLastRange: () => document.createRange(),
      } as unknown as FoliateView['tts'];

      controller.reapplyCurrentHighlight();

      expect(page.overlayer.add).toHaveBeenCalled();
      expect(nextPage.overlayer.add).not.toHaveBeenCalled();
    });
  });

  // Vertical text scrolls sideways, and foliate counts its start and end from
  // the section's right edge, while a rect counts from the left (#8639).
  describe('isSoundingSentenceOnScreen in vertical text', () => {
    const sentenceAt = (x: number) =>
      ({
        startContainer: document.body,
        getClientRects: () => [{ x, y: 40, width: 30, height: 300 }],
      }) as unknown as Range;

    beforeEach(() => {
      // A 1648px wide section, shown from 1077px to 2277px from its right
      // edge: near its end, with the next section filling the rest.
      Object.assign(mockView.renderer, {
        scrolled: true,
        sideProp: 'width',
        start: 1077,
        end: 2277,
        viewSize: 1648,
      });
    });

    test("counts a sentence near the view's right edge as on screen", () => {
      // 1648 - 561 = 1087px from the right edge, 10px inside the view.
      mockView.tts = { getLastRange: () => sentenceAt(531) } as unknown as FoliateView['tts'];
      expect(controller.isSoundingSentenceOnScreen()).toBe(true);
    });

    test('counts a sentence scrolled past on the right as off screen', () => {
      // 118px to 148px from the right edge, before the view's start.
      mockView.tts = { getLastRange: () => sentenceAt(1500) } as unknown as FoliateView['tts'];
      expect(controller.isSoundingSentenceOnScreen()).toBe(false);
    });
  });

  // Pages read right to left are laid out from the section's right edge, and
  // foliate counts their start and end from it, while a rect counts from the
  // left (#8655).
  describe('isSoundingSentenceOnScreen on pages read right to left', () => {
    // A sentence on the section's first page: the rightmost 1000px of a
    // six-page, 6000px wide section, so 700px to 960px from its right edge.
    const firstPageSentence = {
      startContainer: document.body,
      getClientRects: () => [{ x: 5040, y: 40, width: 260, height: 20 }],
    } as unknown as Range;

    const showPage = (page: number) =>
      Object.assign(mockView.renderer, {
        scrolled: false,
        sideProp: 'width',
        viewSize: 6000,
        start: page * 1000,
        end: (page + 1) * 1000,
        getAttribute: (name: string) => (name === 'dir' ? 'rtl' : null),
      });

    beforeEach(() => {
      mockView.tts = { getLastRange: () => firstPageSentence } as unknown as FoliateView['tts'];
    });

    test('counts a sentence on the page shown as on screen', () => {
      showPage(0);
      expect(controller.isSoundingSentenceOnScreen()).toBe(true);
    });

    // The last page is the first one mirrored: measured from the left, the
    // sentence seemed to be on it, which hid "Back to Read Aloud" there.
    test("counts a sentence on the section's first page as off screen on its last page", () => {
      showPage(5);
      expect(controller.isSoundingSentenceOnScreen()).toBe(false);
    });
  });

  describe('getSpokenSentence', () => {
    test('returns the trimmed text and cfi of the current sentence', async () => {
      await controller.initViewTTS(0);
      mockView.tts = {
        getLastRange: vi.fn().mockReturnValue(rangeOf('  A spoken sentence.  ')),
      } as unknown as FoliateView['tts'];
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-current');

      expect(controller.getSpokenSentence()).toEqual({
        cfi: 'cfi-current',
        text: 'A spoken sentence.',
      });
    });

    test('returns null when TTS is inactive (no view.tts)', () => {
      // No initViewTTS: view.tts is null and the section index is -1.
      expect(controller.getSpokenSentence()).toBeNull();
    });

    test('returns null when there is no current range', async () => {
      await controller.initViewTTS(0);
      mockView.tts = {
        getLastRange: vi.fn().mockReturnValue(undefined),
      } as unknown as FoliateView['tts'];

      expect(controller.getSpokenSentence()).toBeNull();
    });

    test('returns null when getCFI throws', async () => {
      await controller.initViewTTS(0);
      mockView.tts = {
        getLastRange: vi.fn().mockReturnValue(rangeOf('x')),
      } as unknown as FoliateView['tts'];
      vi.mocked(mockView.getCFI).mockImplementation(() => {
        throw new Error('cfi failure');
      });

      expect(controller.getSpokenSentence()).toBeNull();
    });

    test('returns null when the sentence text is only whitespace', async () => {
      await controller.initViewTTS(0);
      mockView.tts = {
        getLastRange: vi.fn().mockReturnValue(rangeOf('   ')),
      } as unknown as FoliateView['tts'];
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-current');

      expect(controller.getSpokenSentence()).toBeNull();
    });

    // A paired audiobook knows only which chapter plays; its range is the
    // whole mapped chapter (#6060).
    test('returns null for a paired audiobook', async () => {
      await controller.initViewTTS(0);
      mockView.tts = {
        getLastRange: vi.fn().mockReturnValue(rangeOf('A whole mapped chapter.')),
      } as unknown as FoliateView['tts'];
      vi.mocked(mockView.getCFI).mockReturnValue('cfi-chapter');
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        textHighlight: false,
      }) as unknown as typeof controller.ttsClient.getCapabilities;

      expect(controller.getSpokenSentence()).toBeNull();
      expect(controller.getSpokenParagraph()).toBeNull();
    });
  });

  describe('getSpokenParagraph', () => {
    const speak = (html: string, select: (doc: Document) => Range) => {
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = html;
      mockView.tts = {
        getLastRange: vi.fn().mockReturnValue(select(doc)),
      } as unknown as FoliateView['tts'];
      vi.mocked(mockView.getCFI).mockImplementation((_index, range) => `cfi:${range}`);
    };

    test('returns the paragraph the spoken sentence is in', async () => {
      await controller.initViewTTS(0);
      speak('<p>Before.</p><p>\n  First one. <em>Second</em> one.\n</p><p>After.</p>', (doc) => {
        const range = doc.createRange();
        range.selectNodeContents(doc.querySelector('em')!);
        range.setEnd(doc.querySelector('em')!.nextSibling!, 5);
        return range;
      });

      expect(controller.getSpokenParagraph()).toEqual({
        cfi: 'cfi:First one. Second one.',
        text: 'First one. Second one.',
      });
    });

    // foliate reads a PDF text layer sentence by sentence; the layer is a page.
    test('keeps the sentence in a PDF text layer', async () => {
      await controller.initViewTTS(0);
      speak('<div class="textLayer"><span>One line.</span><span>Next line.</span></div>', (doc) => {
        const range = doc.createRange();
        range.selectNodeContents(doc.querySelector('span')!.firstChild!);
        return range;
      });

      expect(controller.getSpokenParagraph()?.text).toBe('One line.');
    });
  });

  // "End of Chapter" sleep-timer mode. The distinction under test is auto
  // continuation vs. a deliberate user skip: both land on the same
  // cross-section path in forward(), but only the former may stop there.
  describe('mark navigation before playback', () => {
    test.each([
      ['forward', 'Third sentence.'],
      ['backward', 'First sentence.'],
    ] as const)('%s preserves the current paragraph before stepping', async (direction, expected) => {
      await controller.initViewTTS(0);
      const { TTS } =
        await vi.importActual<typeof import('foliate-js/tts.js')>('foliate-js/tts.js');
      const { textWalker } = await vi.importActual<typeof import('foliate-js/text-walker.js')>(
        'foliate-js/text-walker.js',
      );
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = '<p>First sentence.</p><p>Second sentence.</p><p>Third sentence.</p>';
      const tts = new TTS(doc, textWalker, () => NodeFilter.FILTER_ACCEPT, vi.fn(), 'sentence');
      tts.start();
      const ssml = tts.next()!;
      const mark = new DOMParser().parseFromString(ssml, 'application/xml').querySelector('mark')!;
      tts.setMark(mark.getAttribute('name')!);
      mockView.tts = tts;

      await controller[direction](true);

      expect(tts.getLastRange()?.toString()).toBe(expected);
    });

    test.each([
      'forward',
      'backward',
    ] as const)('%s initializes a fresh text iterator', async (direction) => {
      await controller.initViewTTS(0);
      const { TTS } =
        await vi.importActual<typeof import('foliate-js/tts.js')>('foliate-js/tts.js');
      const { textWalker } = await vi.importActual<typeof import('foliate-js/text-walker.js')>(
        'foliate-js/text-walker.js',
      );
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = '<p>First sentence.</p><p>Second sentence.</p>';
      mockView.tts = new TTS(doc, textWalker, () => NodeFilter.FILTER_ACCEPT, vi.fn(), 'sentence');

      await expect(controller[direction](true)).resolves.toBeUndefined();
    });

    test.each([
      'forward',
      'backward',
    ] as const)('%s handles a section without readable text', async (direction) => {
      await controller.initViewTTS(0);
      const { TTS } =
        await vi.importActual<typeof import('foliate-js/tts.js')>('foliate-js/tts.js');
      const { textWalker } = await vi.importActual<typeof import('foliate-js/text-walker.js')>(
        'foliate-js/text-walker.js',
      );
      const doc = document.implementation.createHTMLDocument();
      mockView.tts = new TTS(doc, textWalker, () => NodeFilter.FILTER_ACCEPT, vi.fn(), 'sentence');

      await expect(controller[direction](true)).resolves.toBeUndefined();
    });
  });

  describe('stopAtChapterEnd', () => {
    // Park on the last paragraph of the section: both cursors run dry, so
    // forward() falls through to the cross-section branch.
    const arriveAtSectionEnd = async (fromSection = 0) => {
      await controller.init();
      await controller.initViewTTS(fromSection);
      const tts = mockView.tts as unknown as Record<string, ReturnType<typeof vi.fn>>;
      tts['next'] = vi.fn().mockReturnValue(undefined);
      tts['nextMark'] = vi.fn().mockReturnValue(undefined);
      controller.state = 'playing';
      speakingControllers.push(controller);
    };

    const sectionOpened = (index: number) => {
      const { sections } = mockView.book as unknown as {
        sections: { createDocument: ReturnType<typeof vi.fn> }[];
      };
      return sections[index]!.createDocument.mock.calls.length > 0;
    };

    // Crossing a boundary hands off to a detached #speak(), which only settles
    // on 'playing' after its own stop() cycle — so the resumed cases must let
    // the microtask queue drain before asserting.
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    test('auto-advance stops at the boundary, parked on the next section', async () => {
      await arriveAtSectionEnd();
      const sectionChanges: number[] = [];
      controller.addEventListener('tts-section-change', (event) => {
        sectionChanges.push((event as CustomEvent<{ sectionIndex: number }>).detail.sectionIndex);
      });
      controller.stopAtChapterEnd = true;

      await controller.forward(false, true);

      expect(sectionOpened(1)).toBe(true);
      expect(controller.getSectionIndex()).toBe(1);
      expect(sectionChanges).toEqual([1]);
      // 'forward-paused', not 'paused': the play/pause toggle routes plain
      // 'paused' to the lightweight ttsClient.resume(), which would be a no-op
      // here since nothing was ever spoken for the new section.
      expect(controller.state).toBe('forward-paused');
      expect(stopKeepAlive).toHaveBeenCalled();
    });

    test('with Hide Text Ahead on, the section it parks on stays masked from its start', async () => {
      const overlayers = [0, 1].map(() => {
        const keys = new Map<string, string>();
        return {
          keys,
          add: vi.fn((key: string, range: Range) => keys.set(key, String(range))),
          remove: vi.fn((key: string) => keys.delete(key)),
        };
      });
      const docs = overlayers.map(() => {
        const doc = document.implementation.createHTMLDocument('');
        doc.body.innerHTML = '<p>Some text.</p>';
        return doc;
      });
      vi.mocked(mockView.renderer.getContents).mockReturnValue(
        docs.map((doc, index) => ({ doc, index, overlayer: overlayers[index] })) as never,
      );
      await arriveAtSectionEnd();
      controller.setHideTextAhead(true, { maskColor: '#fefefe' });
      controller.stopAtChapterEnd = true;

      await controller.forward(false, true);

      expect(controller.state).toBe('forward-paused');
      expect(overlayers[1]!.keys.get('ahead-mask')).toBe('Some text.');
    });

    test('with Hide Text Ahead on, narration that skips an unnarrated section masks the one it parks on', async () => {
      const overlayer = {
        keys: new Map<string, string>(),
        add: vi.fn((key: string, range: Range) => overlayer.keys.set(key, String(range))),
        remove: vi.fn((key: string) => overlayer.keys.delete(key)),
      };
      const doc = document.implementation.createHTMLDocument('');
      doc.body.innerHTML = '<p id="s1">Some text.</p>';
      const contents: unknown[] = [
        { doc: document, index: 0, overlayer: { add: vi.fn(), remove: vi.fn() } },
      ];
      vi.mocked(mockView.renderer.getContents).mockImplementation(() => contents as never);
      await arriveAtSectionEnd();
      // Section 1 has no narration; section 2 is rendered once the view goes there.
      const book = mockView.book as unknown as {
        sections: { mediaOverlay?: { href: string; id: string } }[];
        loadText: (href: string) => Promise<string>;
      };
      book.sections[2]!.mediaOverlay = { href: 'c2.smil', id: 'm2' };
      book.loadText = async () =>
        '<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><par><text src="c2.xhtml#s1"/><audio src="c2.mp3" clipBegin="0s" clipEnd="1s"/></par></body></smil>';
      controller.onSectionChange = async (index) => {
        if (index === 2) contents.push({ doc, index: 2, overlayer });
      };
      Object.defineProperty(controller, 'narrationActive', { get: () => true });
      controller.setHideTextAhead(true, { maskColor: '#fefefe' });
      controller.stopAtChapterEnd = true;

      try {
        await controller.forward(false, true);

        expect(controller.state).toBe('forward-paused');
        expect(overlayer.keys.get('ahead-mask')).toBe('Some text.');
      } finally {
        delete book.sections[2]!.mediaOverlay;
      }
    });

    test('paused cross-section navigation publishes the section Play will resume from', async () => {
      await controller.init();
      await controller.initViewTTS(0);
      const sectionChanges: number[] = [];
      controller.addEventListener('tts-section-change', (event) => {
        sectionChanges.push((event as CustomEvent<{ sectionIndex: number }>).detail.sectionIndex);
      });

      const firstTts = mockView.tts as unknown as Record<string, ReturnType<typeof vi.fn>>;
      firstTts['next'] = vi.fn().mockReturnValue(undefined);
      controller.state = 'paused';
      await controller.forward();

      expect(controller.state).toBe('forward-paused');
      expect(controller.getSectionIndex()).toBe(1);

      const secondTts = mockView.tts as unknown as Record<string, ReturnType<typeof vi.fn>>;
      secondTts['prev'] = vi.fn().mockReturnValue(undefined);
      await controller.backward();

      expect(controller.state).toBe('backward-paused');
      expect(controller.getSectionIndex()).toBe(0);
      expect(sectionChanges).toEqual([1, 0]);
    });

    test('auto-advance crosses the boundary normally when the mode is off', async () => {
      await arriveAtSectionEnd();

      await controller.forward(false, true);
      await flush();

      expect(sectionOpened(1)).toBe(true);
      expect(controller.state).toBe('playing');
    });

    test('a user skip still crosses the boundary while the mode is armed', async () => {
      await arriveAtSectionEnd();
      controller.stopAtChapterEnd = true;

      // The player sheet / mini player next button, and the lock-screen and
      // CarPlay 'nexttrack' handler.
      await controller.forward(false);
      await flush();

      expect(sectionOpened(1)).toBe(true);
      expect(controller.state).toBe('playing');
    });

    test('a user next-sentence skip still crosses the boundary', async () => {
      await arriveAtSectionEnd();
      controller.stopAtChapterEnd = true;

      // The next-sentence button, and the media session's 'seekforward'.
      await controller.forward(true);
      await flush();

      expect(controller.state).toBe('playing');
    });

    test('backward is never gated by the mode', async () => {
      await controller.init();
      await controller.initViewTTS(1);
      const tts = mockView.tts as unknown as Record<string, ReturnType<typeof vi.fn>>;
      tts['prev'] = vi.fn().mockReturnValue(undefined);
      controller.stopAtChapterEnd = true;
      controller.state = 'playing';
      speakingControllers.push(controller);

      await controller.backward();
      await flush();

      // Reaching section 0 resumes rather than terminating (which is what a
      // failed #initTTSForPrevSection would do).
      expect(controller.terminated).toBe(false);
      expect(controller.state).toBe('playing');
    });

    test('the last chapter still terminates instead of parking', async () => {
      const ended = vi.fn();
      await arriveAtSectionEnd(2); // final section of the mock book
      controller.addEventListener('tts-session-ended', ended);
      controller.stopAtChapterEnd = true;

      await controller.forward(false, true);

      expect(ended).toHaveBeenCalledTimes(1);
      expect(controller.terminated).toBe(true);
      expect(controller.state).toBe('stopped');
    });

    test('the speak loop advances with the auto flag set', async () => {
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0);
      const forwardSpy = vi.spyOn(controller, 'forward').mockResolvedValue();
      speakingControllers.push(controller);

      await controller.speak('<speak>hello</speak>');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(forwardSpy).toHaveBeenCalledWith(false, true);
    });

    test('next paragraphs are preloaded once this paragraph is audible, not before', async () => {
      // Stepping the live cursor through upcoming paragraphs is synchronous
      // DOM work: done before this paragraph's audio is scheduled, it lands in
      // the pause between paragraphs.
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0);
      vi.spyOn(controller, 'forward').mockResolvedValue();
      const preloadSpy = vi.spyOn(controller, 'preloadNextSSML').mockResolvedValue();
      speakingControllers.push(controller);
      let audible!: () => void;
      const gate = new Promise<void>((resolve) => (audible = resolve));
      vi.mocked(controller.ttsClient.speak).mockImplementation(
        (_ssml: string, _signal: AbortSignal, preload?: boolean) =>
          (async function* () {
            if (preload) return;
            await gate;
            yield { code: 'boundary', mark: '0' } as TTSMessageEvent;
            yield { code: 'end' } as TTSMessageEvent;
          })(),
      );

      await controller.speak('<speak>hello</speak>');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(preloadSpy).not.toHaveBeenCalled();

      audible();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(preloadSpy).toHaveBeenCalledTimes(1);
    });

    test('next paragraphs are preloaded anyway if this paragraph is slow to become audible', async () => {
      // Uncached audio waits on the network: the next paragraphs must not.
      vi.useFakeTimers();
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0);
      vi.spyOn(controller, 'forward').mockResolvedValue();
      const preloadSpy = vi.spyOn(controller, 'preloadNextSSML').mockResolvedValue();
      speakingControllers.push(controller);
      vi.mocked(controller.ttsClient.speak).mockImplementation(
        (_ssml: string, _signal: AbortSignal, preload?: boolean) =>
          (async function* () {
            if (preload) return;
            await new Promise(() => {}); // never audible in this test
          })(),
      );

      await controller.speak('<speak>hello</speak>');
      await vi.advanceTimersByTimeAsync(400);
      expect(preloadSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(preloadSpy).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    test('the paragraph gap is waited out as given, not re-scaled by the rate', async () => {
      // The gap arrives already scaled for the rate (see scaleGapForRate);
      // dividing it again here cut every paragraph pause in half at 2x (#5750).
      vi.useFakeTimers();
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0.3);
      await controller.setRate(2);
      const forwardSpy = vi.spyOn(controller, 'forward').mockResolvedValue();
      speakingControllers.push(controller);

      await controller.speak('<speak>hello</speak>');
      await vi.advanceTimersByTimeAsync(290);
      expect(forwardSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(20);
      expect(forwardSpy).toHaveBeenCalledWith(false, true);
      vi.useRealTimers();
    });

    test('a client that schedules its own gaps is not made to wait twice', async () => {
      // The buffered client puts the paragraph pause on the audio clock, where
      // the next paragraph's synthesis and decode hide inside it. Sleeping here
      // as well would add the gap twice and put the network back on top (#5750).
      vi.useFakeTimers();
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0.3);
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: true,
        gapControl: true,
        liveRateChange: false,
        scheduledGaps: true,
      });
      const forwardSpy = vi.spyOn(controller, 'forward').mockResolvedValue();
      speakingControllers.push(controller);

      await controller.speak('<speak>hello</speak>');
      await vi.advanceTimersByTimeAsync(0);

      expect(forwardSpy).toHaveBeenCalledWith(false, true);
      vi.useRealTimers();
    });

    test('a system voice starts the next paragraph without sleeping the gap first', async () => {
      // The OS engine takes its own ~0.2-0.6 s to start every utterance. The
      // gap slept on top of that made paragraph starts pause about twice as
      // long as with any other engine (#8037).
      vi.useFakeTimers();
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0.3);
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: false,
        mediaClock: false,
        gapControl: false,
        liveRateChange: false,
      });
      const forwardSpy = vi.spyOn(controller, 'forward').mockResolvedValue();
      speakingControllers.push(controller);

      await controller.speak('<speak>hello</speak>');
      await vi.advanceTimersByTimeAsync(0);

      expect(forwardSpy).toHaveBeenCalledWith(false, true);
      vi.useRealTimers();
    });

    test('uses the client paragraph gap override when scheduledGaps is false', async () => {
      vi.useFakeTimers();
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0.3);
      controller.ttsClient.getParagraphGapSec = vi.fn().mockReturnValue(0.8);
      const forwardSpy = vi.spyOn(controller, 'forward').mockResolvedValue();
      speakingControllers.push(controller);

      await controller.speak('<speak>hello</speak>');
      await vi.advanceTimersByTimeAsync(750);
      expect(forwardSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60);
      expect(forwardSpy).toHaveBeenCalledWith(false, true);
      vi.useRealTimers();
    });
  });

  // Stepping back from the opening of a section (a PDF page, an EPUB chapter)
  // lands on the end of the previous one, not on its first paragraph (#7065).
  describe('stepping back into the previous section', () => {
    const page = (text: string) => {
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = text;
      return doc;
    };

    let restoreMocks: () => void;
    let pages: Document[];

    beforeEach(async () => {
      const { TTS: RealTTS } =
        await vi.importActual<typeof import('foliate-js/tts.js')>('foliate-js/tts.js');
      const { textWalker } = await vi.importActual<typeof import('foliate-js/text-walker.js')>(
        'foliate-js/text-walker.js',
      );
      const { parseSSMLMarks } = await import('@/utils/ssml');
      const { TTS } = await import('foliate-js/tts.js');
      const mockedParse = vi.mocked(parseSSMLMarks).getMockImplementation()!;
      const mockedTTS = vi.mocked(TTS).getMockImplementation()!;
      restoreMocks = () => {
        vi.mocked(parseSSMLMarks).mockImplementation(mockedParse);
        vi.mocked(TTS).mockImplementation(mockedTTS);
      };
      // Like the real parser, a mark over punctuation alone is no mark.
      vi.mocked(parseSSMLMarks).mockImplementation((ssml: string) => ({
        plainText: '',
        marks: [...ssml.matchAll(/<mark name="([^"]+)"\s*\/>([^<]*)/g)]
          .filter(([, , text]) => !/^[\p{P}\p{S}\s]*$/u.test(text!))
          .map(([, name, text]) => ({
            offset: 0,
            name: name!,
            text: text!.trim(),
            language: 'en',
          })),
      }));
      vi.mocked(TTS).mockImplementation(function (doc: Document) {
        return new RealTTS(doc, textWalker, () => NodeFilter.FILTER_ACCEPT, vi.fn(), 'sentence');
      } as unknown as typeof TTS);
      controller.ttsClient.getGranularities = vi.fn().mockReturnValue(['sentence']);

      pages = [
        page('<p>Page one opens.</p><p>Page one goes on. Page one ends.</p>'),
        page('<p>Page two opens.</p>'),
      ];
      (mockView.renderer as unknown as Record<string, unknown>)['getContents'] = () => {
        const index = controller.getSectionIndex() ?? 0;
        return [{ doc: pages[index], index, overlayer: { remove: vi.fn(), add: vi.fn() } }];
      };
      await controller.initViewTTS(1);
      mockView.tts!.start();
    });

    afterEach(() => restoreMocks());

    test('the previous sentence is the last sentence of the previous section', async () => {
      await controller.backward(true);

      expect(controller.getSectionIndex()).toBe(0);
      expect(mockView.tts!.getLastRange()?.toString()).toBe('Page one ends.');
    });

    test('the previous paragraph is the last paragraph of the previous section', async () => {
      await controller.backward();

      expect(controller.getSectionIndex()).toBe(0);
      expect(mockView.tts!.resume()).toContain('Page one goes on.');
    });

    // A closing divider has no sentence to speak; landing on it would hand
    // playback straight back to the page the user left.
    const withDivider = () =>
      page('<p>Page one opens.</p><p>Page one goes on. Page one ends.</p><p>***</p>');

    test('the previous sentence passes over a closing block with nothing to speak', async () => {
      pages[0] = withDivider();
      await controller.backward(true);
      expect(mockView.tts!.getLastRange()?.toString()).toBe('Page one ends.');
    });

    test('the previous paragraph passes over a closing block with nothing to speak', async () => {
      pages[0] = withDivider();
      await controller.backward();
      expect(mockView.tts!.resume()).toContain('Page one goes on.');
    });

    const spokenMarks = () => {
      const spoken: string[] = [];
      controller.addEventListener('tts-speak-mark', (e) =>
        spoken.push((e as CustomEvent<{ text: string }>).detail.text),
      );
      return spoken;
    };

    test('a paused step back by sentence shows the sentence it lands on', async () => {
      const spoken = spokenMarks();
      await controller.backward(true);
      expect(spoken).toEqual(['Page one ends.']);
    });

    test('a paused step back by paragraph shows the paragraph it lands on', async () => {
      const spoken = spokenMarks();
      await controller.backward();
      expect(spoken).toEqual(['Page one goes on.']);
    });

    // A PDF page is a section whose text layer is read sentence by sentence:
    // the large step moves by page instead of repeating the sentence step.
    describe('in a PDF', () => {
      // Drawn as foliate draws it: the end marked once pdf.js has added all the text.
      const pdfPage = (text: string) =>
        page(`<div class="textLayer"><span>${text}</span><div class="endOfContent"></div></div>`);

      beforeEach(async () => {
        pages = [
          pdfPage('Page one opens. Page one ends.'),
          pdfPage('Page two opens. Page two goes on. Page two ends.'),
          pdfPage('Page three opens. Page three ends.'),
        ];
        // A fresh controller: the one above already read its own page two.
        controller = new TTSController(mockAppService, mockView, false);
        controller.ttsClient.getGranularities = vi.fn().mockReturnValue(['sentence']);
        await controller.initViewTTS(1);
        mockView.tts!.start();
        mockView.tts!.nextMark(true);
      });

      test('the next paragraph is the start of the next page', async () => {
        const spoken = spokenMarks();
        await controller.forward();
        expect(controller.getSectionIndex()).toBe(2);
        expect(spoken).toEqual(['Page three opens.']);
      });

      test('the previous paragraph is the start of the previous page', async () => {
        const spoken = spokenMarks();
        await controller.backward();
        expect(controller.getSectionIndex()).toBe(0);
        expect(spoken).toEqual(['Page one opens.']);
      });

      test('before the first page is the start of the first page', async () => {
        await controller.backward();
        const spoken = spokenMarks();
        await controller.backward();
        expect(controller.getSectionIndex()).toBe(0);
        expect(spoken).toEqual(['Page one opens.']);
      });

      test('a page with nothing to read is stepped over', async () => {
        await controller.forward();
        pages[1] = pdfPage('');
        const spoken = spokenMarks();
        await controller.backward();
        expect(controller.getSectionIndex()).toBe(0);
        await controller.forward();
        expect(controller.getSectionIndex()).toBe(2);
        expect(spoken).toEqual(['Page one opens.', 'Page three opens.']);
      });

      test('before the first page with text is the start of that page', async () => {
        pages[0] = pdfPage('');
        const spoken = spokenMarks();
        await controller.backward();
        expect(controller.getSectionIndex()).toBe(1);
        expect(spoken).toEqual(['Page two opens.']);
      });

      test('a long run of pages with nothing to read is stepped over both ways', async () => {
        const { sections } = mockView.book as unknown as { sections: unknown[] };
        while (sections.length < 14) sections.push(sections[0]);
        pages = [pages[0]!, ...Array.from({ length: 12 }, () => pdfPage('')), pages[2]!];
        await controller.backward();
        const spoken = spokenMarks();
        await controller.forward();
        expect(controller.getSectionIndex()).toBe(13);
        await controller.backward();
        expect(controller.getSectionIndex()).toBe(0);
        expect(spoken).toEqual(['Page three opens.', 'Page one opens.']);
      });

      // pdf.js marks every page as English, where "dl." ends a sentence.
      test('sentences are split in the language the book is read in', async () => {
        pages = pages.map(() => pdfPage('A venit dl. Popescu. Apoi plecă.'));
        for (const { documentElement } of pages) documentElement.lang = 'en';
        controller = new TTSController(mockAppService, mockView, false);
        controller.ttsClient.getGranularities = vi.fn().mockReturnValue(['sentence']);
        await controller.initViewTTS(1);
        controller.setLang('ro');
        expect(mockView.tts!.start()).toContain('Popescu');
        const spoken = spokenMarks();
        await controller.forward();
        expect(controller.getSectionIndex()).toBe(2);
        await controller.forward(true);
        expect(spoken).toEqual(['A venit dl. Popescu.', 'Apoi plecă.']);
      });

      // On a slow device the view can show a page before pdf.js has drawn its text.
      describe('on a page the view has not drawn yet', () => {
        const undrawn = page('<div class="textLayer"></div>');
        let shownThree: Document;

        beforeEach(() => {
          shownThree = undrawn;
          const { sections } = mockView.book as unknown as {
            sections: { createDocument: unknown }[];
          };
          sections[2] = { createDocument: async () => pages[2] };
          Object.assign(mockView.book, { rendition: { layout: 'pre-paginated' } });
          (mockView.renderer as unknown as Record<string, unknown>)['getContents'] = () => {
            const index = controller.getSectionIndex() ?? 0;
            const doc = index === 2 ? shownThree : pages[index];
            return [{ doc, index, overlayer: { remove: vi.fn(), add: vi.fn() } }];
          };
        });

        // pdf.js adds a page's text a few lines at a time.
        test('a page drawn in part is read whole from its own copy', async () => {
          shownThree = page('<div class="textLayer"><span>Page three opens.</span></div>');
          await controller.forward();
          await controller.forward(true);
          expect(controller.getSectionIndex()).toBe(2);
          expect(mockView.tts!.getLastRange()?.toString()).toBe('Page three ends.');
        });

        test('the next page is read from its own copy, not stepped over', async () => {
          const spoken = spokenMarks();
          await controller.forward();
          expect(controller.getSectionIndex()).toBe(2);
          expect(mockView.tts!.doc).toBe(pages[2]);
          expect(spoken).toEqual(['Page three opens.']);
        });

        test('reading on goes into it, not past it', async () => {
          mockView.tts!.nextMark(true);
          await controller.forward(false, true);
          expect(controller.getSectionIndex()).toBe(2);
          expect(mockView.tts!.doc).toBe(pages[2]);
        });

        test('in a reflowable book, an empty text layer of its own is read in place', async () => {
          Object.assign(mockView.book, { rendition: { layout: 'reflowable' } });
          await controller.forward(true);
          await controller.forward(true);
          await controller.forward(true);
          expect(controller.getSectionIndex()).toBe(2);
          expect(mockView.tts!.doc).toBe(undrawn);
        });

        test('a drawn page on screen is read in place', async () => {
          await controller.backward();
          expect(controller.getSectionIndex()).toBe(0);
          expect(mockView.tts!.doc).toBe(pages[0]);
        });
      });

      describe('while the page loads', () => {
        // The text an utterance speaks, without its SSML tags.
        const textOf = (ssml: string) =>
          new DOMParser().parseFromString(ssml, 'text/html').body.textContent!.trim();
        let loaded: () => void;
        let read: string[];

        beforeEach(async () => {
          read = [];
          const { parseSSMLMarks } = await import('@/utils/ssml');
          const parse = vi.mocked(parseSSMLMarks).getMockImplementation()!;
          vi.mocked(parseSSMLMarks).mockImplementation((ssml, lang) => ({
            ...parse(ssml, lang),
            plainText: textOf(ssml),
          }));
          // Reads an utterance until it is stopped.
          controller.ttsClient.speak = vi.fn(async function* (
            ssml: string,
            signal: AbortSignal,
            preload?: boolean,
          ): AsyncGenerator<TTSMessageEvent> {
            if (preload) return;
            read.push(textOf(ssml));
            await new Promise((resolve) => signal.addEventListener('abort', resolve));
          });
          const loading = new Promise<void>((resolve) => (loaded = resolve));
          let shown = 1;
          (mockView.renderer as unknown as Record<string, unknown>)['getContents'] = () => [
            { doc: pages[shown], index: shown, overlayer: { remove: vi.fn(), add: vi.fn() } },
          ];
          controller.onSectionChange = async (index) => {
            await loading;
            shown = index;
          };
          controller.state = 'playing';
        });

        const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

        test('Pause holds, and Play reads the page', async () => {
          const step = controller.forward();
          await settle();
          await controller.pause();
          loaded();
          await step;
          await settle();
          expect(controller.getSectionIndex()).toBe(2);
          expect(controller.state).toContain('paused');
          expect(read).toEqual([]);

          await controller.start();
          await settle();
          expect(read).toEqual(['Page three opens.']);
          await controller.stop();
        });

        test('Play while paused reads the page, not the one it leaves', async () => {
          controller.state = 'paused';
          const step = controller.forward();
          await settle();
          await controller.start();
          await settle();
          loaded();
          await step;
          await settle();
          expect(controller.state).toBe('playing');
          expect(read).toEqual(['Page three opens.']);
          await controller.stop();
        });

        test('Stop ends the step', async () => {
          const step = controller.forward();
          await settle();
          await controller.stop();
          loaded();
          await step;
          await settle();
          expect(controller.state).toBe('stopped');
          expect(read).toEqual([]);
        });

        test('a second step goes one page further and reads on', async () => {
          const { sections } = mockView.book as unknown as { sections: unknown[] };
          sections.push(sections[0]);
          pages.push(pdfPage('Page four opens. Page four ends.'));
          const first = controller.forward();
          await settle();
          const second = controller.forward();
          await settle();
          loaded();
          await Promise.all([first, second]);
          await settle();
          expect(controller.getSectionIndex()).toBe(3);
          expect(controller.state).toBe('playing');
          expect(read).toEqual(['Page four opens.']);
          await controller.stop();
        });
      });

      // Off screen each page is loaded on its own, and one can finish after a later one.
      describe('while several pages load', () => {
        let load: (index: number) => Promise<void>;
        let loads: number[];

        const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

        beforeEach(() => {
          pages.push(pdfPage('Page four opens. Page four ends.'));
          loads = [];
          load = (index) => wait(index === 2 ? 30 : 1);
          (mockView.book as unknown as { sections: unknown[] }).sections = pages.map(
            (_, index) => ({
              createDocument: async () => {
                loads.push(index);
                await load(index);
                return pages[index];
              },
            }),
          );
          const shown = pages[1];
          (mockView.renderer as unknown as Record<string, unknown>)['getContents'] = () => [
            { doc: shown, index: 1, overlayer: { remove: vi.fn(), add: vi.fn() } },
          ];
        });

        const textSource = () => mockView.tts!.doc;

        test.each([
          ['page', false],
          ['sentence', true],
        ])('two %s steps end on the later page though it loads first', async (_, byMark) => {
          mockView.tts!.nextMark(true);
          const first = controller.forward(byMark);
          await wait(2);
          await Promise.all([first, controller.forward(byMark)]);
          await wait(50);
          expect(controller.getSectionIndex()).toBe(3);
          expect(textSource()).toBe(pages[3]);
        });

        test('a step during the page turn of reading on ends on the later page', async () => {
          mockView.tts!.nextMark(true);
          const readingOn = controller.forward(false, true);
          await wait(2);
          await Promise.all([readingOn, controller.forward()]);
          await wait(50);
          expect(controller.getSectionIndex()).toBe(3);
          expect(textSource()).toBe(pages[3]);
        });

        test('a page that fails to load does not hold up the next step', async () => {
          load = async (index) => {
            await wait(5);
            if (index === 2) throw new Error('no page');
          };
          const failed = controller.forward().catch((e: Error) => e.message);
          await wait(1);
          await controller.forward();
          expect(await failed).toBe('no page');
          expect(textSource()).toBe(pages[3]);
        });

        // Paused, so the player shows Play and the keep-alive follows a pause.
        test.each([
          ['playing', false],
          ['paused while it loads', true],
        ])('a page that fails to load leaves the session paused: %s', async (_, pause) => {
          load = async (index) => {
            await wait(5);
            if (index === 2) throw new Error('no page');
          };
          controller.state = 'playing';
          const step = controller.forward();
          await wait(1);
          if (pause) await controller.pause();
          stopKeepAlive.mockClear();
          await expect(step).rejects.toThrow('no page');
          expect(controller.state).toBe('stop-paused');
          expect(stopKeepAlive).toHaveBeenCalled();
        });

        test('Stop while a page that fails is loading stays stopped', async () => {
          load = async (index) => {
            await wait(5);
            if (index === 2) throw new Error('no page');
          };
          controller.state = 'playing';
          const step = controller.forward();
          await wait(1);
          await controller.stop();
          await expect(step).rejects.toThrow('no page');
          expect(controller.state).toBe('stopped');
        });

        test('a page that never loads does not hold up the next step for good', async () => {
          vi.useFakeTimers();
          try {
            load = async (index) => {
              if (index === 2) await new Promise(() => {});
            };
            void controller.forward();
            await vi.advanceTimersByTimeAsync(10);
            void controller.forward();
            await vi.advanceTimersByTimeAsync(5000);
            expect(textSource()).toBe(pages[3]);
          } finally {
            vi.useRealTimers();
          }
        });

        test.each([
          ['one slow page', [3400, 1], 2],
          ['two in a row', [1800, 1800, 1], 3],
        ])('a page that loads after the wait keeps the newer text: %s', async (_, ms, presses) => {
          vi.useFakeTimers();
          try {
            pages.push(pdfPage('Page five opens. Page five ends.'));
            (mockView.book as unknown as { sections: unknown[] }).sections = pages.map(
              (doc, index) => ({
                createDocument: () => wait(ms[index - 2] ?? 1).then(() => doc),
              }),
            );
            for (let i = 0; i < presses; i++) {
              void controller.forward();
              await vi.advanceTimersByTimeAsync(10);
            }
            await vi.advanceTimersByTimeAsync(10_000);
            expect(controller.getSectionIndex()).toBe(1 + presses);
            expect(textSource()).toBe(pages[1 + presses]);
          } finally {
            vi.useRealTimers();
          }
        });

        test('a step still waiting when the session closes loads nothing', async () => {
          let loaded = () => {};
          const page = new Promise<void>((resolve) => (loaded = resolve));
          load = async (index) => {
            if (index === 2) await page;
          };
          const first = controller.forward();
          await wait(2);
          const second = controller.forward();
          await wait(2);
          await controller.shutdown();
          loaded();
          await Promise.all([first, second]);
          expect(loads).toEqual([2]);
        });
      });

      test('reading on by itself still goes sentence by sentence', async () => {
        await controller.forward(false, true);
        expect(controller.getSectionIndex()).toBe(1);
        expect(mockView.tts!.getLastRange()?.toString()).toBe('Page two ends.');
      });
    });
  });

  // A section too big to lay out whole is rendered in chunks (foliate-js
  // section-chunks.js); Read Aloud reads the rendered chunk.
  describe('chunked sections', () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const chunkDoc = (own: number) =>
      new DOMParser().parseFromString(
        `<html><body>${[0, 1, 2]
          .map((k) => (k === own ? `<p>Chunk ${k}.</p>` : `<p data-foliate-chunk="${k}"></p>`))
          .join('')}</body></html>`,
        'text/html',
      );

    let docs: Document[];
    let goTo: ReturnType<typeof vi.fn>;
    let sectionChanges: number[];

    // The view shows chunk `current` of section 0; going to an element of
    // another chunk renders that chunk instead.
    const showChunk = (current: number) => {
      const renderer = mockView.renderer as unknown as Record<string, unknown>;
      renderer['getContents'] = vi
        .fn()
        .mockReturnValue([
          { doc: docs[current], index: 0, overlayer: { remove: vi.fn(), add: vi.fn() } },
        ]);
    };

    const arriveAtChunkEnd = async (chunk: number) => {
      docs = [0, 1, 2].map(chunkDoc);
      showChunk(chunk);
      goTo = vi.fn(async ({ anchor }: { anchor: (doc: Document) => Range }) => {
        const owner = docs.findIndex(
          (doc) => !(anchor(doc).startContainer as Element).hasAttribute('data-foliate-chunk'),
        );
        showChunk(owner);
      });
      (mockView.renderer as unknown as Record<string, unknown>)['goTo'] = goTo;
      await controller.init();
      await controller.initViewTTS(0);
      sectionChanges = [];
      controller.addEventListener('tts-section-change', (event) => {
        sectionChanges.push((event as CustomEvent<{ sectionIndex: number }>).detail.sectionIndex);
      });
      const tts = mockView.tts as unknown as Record<string, ReturnType<typeof vi.fn>>;
      tts['next'] = vi.fn().mockReturnValue(undefined);
      tts['nextMark'] = vi.fn().mockReturnValue(undefined);
      controller.state = 'playing';
      speakingControllers.push(controller);
    };

    const sectionOpened = (index: number) => {
      const { sections } = mockView.book as unknown as {
        sections: { createDocument: ReturnType<typeof vi.fn> }[];
      };
      return sections[index]!.createDocument.mock.calls.length > 0;
    };

    test('reads on into the next chunk of the section', async () => {
      await arriveAtChunkEnd(0);

      await controller.forward(false, true);
      await flush();

      expect(goTo).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));
      const [{ anchor }] = goTo.mock.calls[0]!;
      expect(anchor(docs[1]!).startContainer.textContent).toBe('Chunk 1.');
      expect(controller.getSectionIndex()).toBe(0);
      expect(sectionChanges).toEqual([]);
      expect(sectionOpened(1)).toBe(false);
      const { TTS } = await import('foliate-js/tts.js');
      expect(vi.mocked(TTS).mock.calls.at(-1)![0]).toBe(docs[1]);
      expect(controller.state).toBe('playing');
    });

    test('preloads the opening of the next chunk, not of the next section', async () => {
      await arriveAtChunkEnd(0);
      const section0 = (
        mockView.book as unknown as { sections: { createDocument: ReturnType<typeof vi.fn> }[] }
      ).sections[0]!;
      section0.createDocument.mockResolvedValue(
        new DOMParser().parseFromString(
          '<html><body><p>Chunk 0.</p><p>Chunk 1.</p><p>Chunk 2.</p></body></html>',
          'text/html',
        ),
      );
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: true,
        gapControl: true,
        liveRateChange: false,
        preloadsAudio: true,
      }) as unknown as typeof controller.ttsClient.getCapabilities;
      const { TTS } = await import('foliate-js/tts.js');
      vi.mocked(controller.ttsClient.speak).mockClear();

      await controller.preloadNextSSML();

      expect(sectionOpened(1)).toBe(false);
      const opening = vi.mocked(TTS).mock.results.at(-1)!.value as {
        from: ReturnType<typeof vi.fn>;
      };
      const [range] = opening.from.mock.calls[0]! as [Range];
      expect(range.startContainer.textContent).toBe('Chunk 1.');
      const preloaded = vi.mocked(controller.ttsClient.speak).mock.calls.map(([ssml]) => ssml);
      expect(preloaded[0]).toContain('A');
    });

    test('names a new lyric sheet when reading moves on to the next chunk', async () => {
      // Same section index, different document: the lyric view must reload.
      await arriveAtChunkEnd(0);
      const sheets: (number | undefined)[] = [];
      controller.addEventListener('tts-position', (event) => {
        sheets.push((event as CustomEvent<{ sheet?: number }>).detail.sheet);
      });
      const mark = { offset: 0, name: '0', text: 'Chunk', language: 'en' };
      controller.dispatchSpeakMark(mark);

      await controller.forward(false, true);
      await flush();
      controller.dispatchSpeakMark(mark);

      expect(controller.getSectionIndex()).toBe(0);
      const first = sheets[0];
      const last = sheets.at(-1);
      expect(first).toBeTypeOf('number');
      expect(last).toBeTypeOf('number');
      expect(last).not.toBe(first);
    });

    test('stop at end of chapter does not stop between chunks', async () => {
      await arriveAtChunkEnd(1);
      controller.stopAtChapterEnd = true;

      await controller.forward(false, true);
      await flush();

      expect(controller.getSectionIndex()).toBe(0);
      expect(controller.state).toBe('playing');
    });

    test('leaves the section after its last chunk', async () => {
      await arriveAtChunkEnd(2);

      await controller.forward(false, true);
      await flush();

      expect(goTo).not.toHaveBeenCalled();
      expect(controller.getSectionIndex()).toBe(1);
    });

    test('reads back into the previous chunk', async () => {
      await arriveAtChunkEnd(2);
      const tts = mockView.tts as unknown as Record<string, ReturnType<typeof vi.fn>>;
      tts['prev'] = vi.fn().mockReturnValue(undefined);

      await controller.backward();
      await flush();

      const [{ anchor }] = goTo.mock.calls[0]!;
      expect(anchor(docs[1]!).startContainer.textContent).toBe('Chunk 1.');
      expect(controller.getSectionIndex()).toBe(0);
    });
  });

  describe('sentence stepping (#5233)', () => {
    type Mocked = Record<string, ReturnType<typeof vi.fn>>;
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const CFI_A = 'epubcfi(/6/4!/4/2/1:0)';
    const CFI_B = 'epubcfi(/6/4!/4/10/1:0)';
    let tts: Mocked;
    const cfis = new Map<Range, string>();

    // Make `cfi` the sentence the reader is on.
    const readingAt = (cfi: string) => {
      const range = new Range();
      cfis.set(range, cfi);
      tts['getLastRange']!.mockReturnValue(range);
      return range;
    };

    // Utterances actually spoken, not preloads.
    const spoken = () =>
      (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mock.calls
        .filter((call) => !call[2])
        .map((call) => call[0] as string);

    // The first utterance ends normally; later ones play nothing, so the speak
    // loop stops instead of reading on through the mock book forever.
    const endFirstUtteranceOnly = () => {
      let count = 0;
      controller.ttsClient.speak = vi.fn().mockImplementation(async function* (
        _ssml: string,
        _signal: AbortSignal,
        preload?: boolean,
      ): AsyncGenerator<TTSMessageEvent> {
        if (preload || count++ > 0) return;
        yield { code: 'end' };
      });
    };

    beforeEach(async () => {
      cfis.clear();
      await controller.init();
      await controller.initViewTTS(0);
      controller.setParagraphGap(0);
      tts = mockView.tts as unknown as Mocked;
      (mockView.getCFI as ReturnType<typeof vi.fn>).mockImplementation(
        (_index: number, range: Range) => cfis.get(range) ?? 'cfi-string',
      );
      speakingControllers.push(controller);
    });

    test('sentence-by-sentence speaks one sentence, then parks on the next', async () => {
      endFirstUtteranceOnly();
      controller.pauseAfterSentence = true;

      await controller.speak('<speak>hello</speak>');
      await flush();

      expect(spoken()).toEqual(['first(0):<speak>hello</speak>']);
      expect(tts['nextMark']).toHaveBeenCalledWith(true);
      expect(controller.state).toBe('forward-paused');
    });

    test('switched on mid-paragraph, it stops at the next sentence boundary', async () => {
      let readOn = false;
      controller.ttsClient.speak = vi.fn().mockImplementation(async function* (
        _ssml: string,
        _signal: AbortSignal,
        preload?: boolean,
      ): AsyncGenerator<TTSMessageEvent> {
        if (preload) return;
        yield { code: 'boundary', mark: '0' };
        controller.pauseAfterSentence = true;
        yield { code: 'boundary', mark: '1' };
        readOn = true;
        yield { code: 'end' };
      });

      await controller.speak('<speak>hello</speak>');
      await flush();

      expect(spoken()).toEqual(['<speak>hello</speak>']);
      expect(readOn).toBe(false);
      // The boundary already moved the cursor onto the next sentence.
      expect(tts['nextMark']).not.toHaveBeenCalled();
      expect(controller.state).toBe('forward-paused');
    });

    test('A-B marks cycle A, A-B, off', () => {
      readingAt(CFI_A);
      expect(controller.toggleLoopPoint()).toBe('a');
      readingAt(CFI_B);
      expect(controller.toggleLoopPoint()).toBe('ab');
      expect(controller.toggleLoopPoint()).toBe('off');
    });

    test('after B, playback goes back to A', async () => {
      endFirstUtteranceOnly();
      readingAt(CFI_A);
      controller.toggleLoopPoint();
      readingAt(CFI_B);
      controller.toggleLoopPoint();

      await controller.speak('<speak>B</speak>');
      await flush();

      expect(mockView.resolveCFI).toHaveBeenCalledWith(CFI_A);
      expect(tts['from']).toHaveBeenCalled();
      expect(spoken()).toEqual(['first(0):<speak>B</speak>', 'first(0):<speak>A</speak>']);
    });

    test('B marked before A swaps the two', async () => {
      endFirstUtteranceOnly();
      readingAt(CFI_B);
      controller.toggleLoopPoint();
      readingAt(CFI_A);
      controller.toggleLoopPoint();
      readingAt(CFI_B);

      await controller.speak('<speak>B</speak>');
      await flush();

      expect(mockView.resolveCFI).toHaveBeenCalledWith(CFI_A);
    });

    test('a sentence before B reads on by sentence, not by paragraph', async () => {
      endFirstUtteranceOnly();
      readingAt(CFI_A);
      controller.toggleLoopPoint();
      readingAt(CFI_B);
      controller.toggleLoopPoint();
      readingAt(CFI_A);
      const forwardSpy = vi.spyOn(controller, 'forward').mockResolvedValue();

      await controller.speak('<speak>A</speak>');
      await flush();

      expect(forwardSpy).toHaveBeenCalledWith(true, true);
    });

    test('with sentence-by-sentence on, B parks on A', async () => {
      endFirstUtteranceOnly();
      readingAt(CFI_A);
      controller.toggleLoopPoint();
      readingAt(CFI_B);
      controller.toggleLoopPoint();
      controller.pauseAfterSentence = true;

      await controller.speak('<speak>B</speak>');
      await flush();

      expect(mockView.resolveCFI).toHaveBeenCalledWith(CFI_A);
      expect(spoken()).toHaveLength(1);
      expect(controller.state).toBe('forward-paused');
    });

    // A system voice plays out a sentence paused in its last second, so the
    // first utterance ends after the Pause.
    const pauseNearSentenceEnd = async () => {
      let finishSentence!: () => void;
      const sentenceEnd = new Promise<void>((resolve) => (finishSentence = resolve));
      let count = 0;
      controller.ttsClient.speak = vi.fn().mockImplementation(async function* (
        _ssml: string,
        _signal: AbortSignal,
        preload?: boolean,
      ): AsyncGenerator<TTSMessageEvent> {
        if (preload || count++ > 0) return;
        yield { code: 'boundary', mark: '0' };
        await sentenceEnd;
        yield { code: 'end' };
      });
      await controller.speak('<speak>hello</speak>');
      await flush();
      await controller.pause();
      finishSentence();
      await flush();
      expect(controller.state).toBe('paused');
      expect(spoken()).toHaveLength(1);
    };

    test('a sentence that ends while paused is followed by the next one on Play', async () => {
      await pauseNearSentenceEnd();

      await controller.resume();
      await flush();

      expect(spoken()).toEqual(['<speak>hello</speak>', '<speak>next</speak>']);
    });

    test('sentence-by-sentence, Play after a sentence ended while paused reads the next', async () => {
      controller.pauseAfterSentence = true;
      await pauseNearSentenceEnd();

      await controller.resume();
      await flush();

      expect(tts['nextMark']).toHaveBeenCalledTimes(1);
      expect(spoken()).toHaveLength(2);
    });

    test.each([
      ['', false],
      [', sentence-by-sentence too', true],
    ])('Play after B ended while paused goes back to A%s', async (_, pauseAfterSentence) => {
      controller.pauseAfterSentence = pauseAfterSentence;
      readingAt(CFI_A);
      controller.toggleLoopPoint();
      readingAt(CFI_B);
      controller.toggleLoopPoint();
      await pauseNearSentenceEnd();

      await controller.resume();
      await flush();

      expect(mockView.resolveCFI).toHaveBeenCalledWith(CFI_A);
      expect(spoken()).toHaveLength(2);
    });

    test('Next Sentence after a sentence ended while paused moves on once, still paused', async () => {
      await pauseNearSentenceEnd();

      await controller.forward(true);
      await flush();

      expect(tts['nextMark']).toHaveBeenCalledTimes(1);
      expect(spoken()).toHaveLength(1);
      expect(controller.state).toBe('forward-paused');
    });

    test('the A-B range is tinted in the book until the loop is cleared', () => {
      const content = (
        mockView.renderer.getContents() as { doc: Document; overlayer: Mocked }[]
      )[0]!;
      content.doc = document;
      const { overlayer } = content;
      readingAt(CFI_A);
      controller.toggleLoopPoint();
      readingAt(CFI_B);
      controller.toggleLoopPoint();

      expect(overlayer['add']).toHaveBeenCalledWith(
        'tts-loop',
        expect.any(Range),
        expect.any(Function),
        expect.objectContaining({ color: 'gray' }),
      );

      overlayer['add']!.mockClear();
      controller.toggleLoopPoint();
      expect(overlayer['remove']).toHaveBeenCalledWith('tts-loop');
      expect(overlayer['add']).not.toHaveBeenCalled();
    });

    test('the A-B tint covers a ruby word its sentence starts in', () => {
      // A sentence that opens on a word with furigana starts inside its <rt>,
      // which the overlayer never paints.
      document.body.innerHTML = '<p><ruby>彼<rt>かれ</rt></ruby>は走った。</p>';
      const p = document.body.firstElementChild!;
      const content = (
        mockView.renderer.getContents() as { doc: Document; overlayer: Mocked }[]
      )[0]!;
      content.doc = document;
      const range = readingAt(CFI_A);
      range.setStart(p.querySelector('rt')!.firstChild!, 0);
      range.setEnd(p.lastChild!, (p.lastChild as Text).length);
      vi.mocked(mockView.resolveCFI).mockReturnValue({ index: 0, anchor: () => range });

      controller.toggleLoopPoint();

      const [key, tinted] = content.overlayer['add']!.mock.calls.at(-1)!;
      expect(key).toBe('tts-loop');
      expect(String(tinted)).toBe('彼かれは走った。');
    });

    test('a paired audiobook ignores sentence-by-sentence', async () => {
      // Its marks are chapters, not sentences.
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: false,
        mediaClock: true,
        gapControl: false,
        liveRateChange: true,
        textHighlight: false,
      });
      controller.pauseAfterSentence = true;
      const forwardSpy = vi.spyOn(controller, 'forward').mockResolvedValue();

      await controller.speak('<speak>hello</speak>');
      await flush();

      expect(spoken()).toEqual(['<speak>hello</speak>']);
      expect(forwardSpy).toHaveBeenCalledWith(false, true);
    });
  });

  describe('shutdown', () => {
    test('stops playback and clears tts', async () => {
      const stopSpy = vi.spyOn(controller, 'stop').mockResolvedValue();
      controller.ttsWebClient.initialized = true;
      controller.ttsEdgeClient.initialized = true;

      await controller.shutdown();

      expect(stopSpy).toHaveBeenCalled();
      expect(mockView.tts).toBeNull();
      expect(controller.ttsWebClient.shutdown).toHaveBeenCalled();
      expect(controller.ttsEdgeClient.shutdown).toHaveBeenCalled();
    });

    test('shuts down native client when initialized', async () => {
      const androidService = createMockAppService(true);
      const c = new TTSController(androidService, mockView);
      await c.init();
      c.ttsNativeClient!.initialized = true;

      vi.spyOn(c, 'stop').mockResolvedValue();
      await c.shutdown();

      expect(c.ttsNativeClient!.shutdown).toHaveBeenCalled();
    });

    test('skips shutdown of uninitialized clients', async () => {
      vi.spyOn(controller, 'stop').mockResolvedValue();
      controller.ttsWebClient.initialized = false;
      controller.ttsEdgeClient.initialized = false;

      await controller.shutdown();

      expect(controller.ttsWebClient.shutdown).not.toHaveBeenCalled();
      expect(controller.ttsEdgeClient.shutdown).not.toHaveBeenCalled();
    });
  });

  describe('start', () => {
    test('uses tts.resume() not tts.start() when state is stopped (play/pause race fix)', async () => {
      // Repro: `forward()` transitions state to 'stopped' transiently between its
      // `await this.stop()` and the follow-up navigation. If the user taps play
      // in that window, `start()` previously called `tts.start()` — which resets
      // the TTS list to position 0 (section beginning) instead of resuming the
      // current paragraph. The fix: always use `tts.resume()` (which itself
      // falls back to `next()` on a fresh TTS), so there's no way `start()`
      // ever rewinds to the top of a section.
      await controller.initViewTTS(0);

      const ttsStartMock = vi.fn().mockReturnValue('<speak>section-start</speak>');
      const ttsResumeMock = vi.fn().mockReturnValue('<speak>current</speak>');
      const tts = mockView.tts as unknown as {
        start: typeof ttsStartMock;
        resume: typeof ttsResumeMock;
        next: ReturnType<typeof vi.fn>;
        prev: ReturnType<typeof vi.fn>;
      };
      tts.start = ttsStartMock;
      tts.resume = ttsResumeMock;
      tts.next = vi.fn().mockReturnValue(undefined);
      tts.prev = vi.fn();

      // Simulate the race: state is 'stopped' (transient during forward())
      controller.state = 'stopped';
      await controller.start();

      expect(ttsResumeMock).toHaveBeenCalled();
      expect(ttsStartMock).not.toHaveBeenCalled();
    });
  });

  describe('forward and backward', () => {
    test('forward sets forward-paused state when not playing', async () => {
      // Set up controller with a mock tts on the view
      mockView.tts = {
        next: vi.fn().mockReturnValue('<speak>next</speak>'),
        nextMark: vi.fn().mockReturnValue('<speak>nextMark</speak>'),
        start: vi.fn(),
        doc: null,
      } as unknown as FoliateView['tts'];

      controller.state = 'paused';
      await controller.forward();
      expect(controller.state).toBe('forward-paused');
    });

    test('backward sets backward-paused state when not playing', async () => {
      mockView.tts = {
        prev: vi.fn().mockReturnValue('<speak>prev</speak>'),
        prevMark: vi.fn().mockReturnValue('<speak>prevMark</speak>'),
        start: vi.fn(),
        doc: null,
      } as unknown as FoliateView['tts'];

      controller.state = 'paused';
      await controller.backward();
      expect(controller.state).toBe('backward-paused');
    });
  });

  describe('stop', () => {
    test('calls ttsClient.stop', async () => {
      await controller.stop();
      expect(controller.ttsClient.stop).toHaveBeenCalled();
    });

    test('sets state to stopped', async () => {
      controller.state = 'playing';
      await controller.stop();
      expect(controller.state).toBe('stopped');
    });

    test('handles client stop errors gracefully', async () => {
      vi.mocked(controller.ttsClient.stop).mockRejectedValue(new Error('stop err'));
      // should not throw
      await controller.stop();
      expect(controller.state).toBe('stopped');
    });
  });

  // Regression: Android System TTS (and iOS) read offline can report a terminal
  // 'error' for an utterance it cannot synthesize — typically a specific
  // unsupported character, hit characteristically on the first utterance after
  // a chapter boundary even with a local/offline voice (online the engine often
  // network-falls-back, which is why it only breaks offline). #speak only
  // auto-advances on 'end', so without handling, one such error dead-ends
  // playback ("stops at the end of the chapter") with the controls wedged in
  // 'playing'. Re-speaking the same text would just fail again, so the
  // controller skips the bad chunk and advances, bounding consecutive failures
  // so a wholly-unusable engine still stops gracefully. See #4613, #4408.
  describe('native TTS offline error recovery (#4613, #4408)', () => {
    // An Android controller whose ACTIVE client is the native client, so the
    // native-scoped recovery in #speak() is exercised.
    const makeAndroidNativeController = async () => {
      const androidService = createMockAppService(true);
      const c = new TTSController(androidService, mockView);
      await c.init();
      c.ttsClient = c.ttsNativeClient!;
      await c.initViewTTS(0);
      speakingControllers.push(c);
      return c;
    };

    // A native speak() mock that always reports a terminal 'error' for real
    // (non-preload) utterances — i.e. a deterministically unspeakable chunk.
    // Preload calls (used to warm caches) resolve immediately like the real
    // client and never count as attempts.
    const alwaysErrorSpeakMock = (state: { attempts: number }) =>
      async function* (
        _ssml: string,
        _signal: AbortSignal,
        preload?: boolean,
      ): AsyncGenerator<TTSMessageEvent> {
        if (preload) {
          yield { code: 'end' };
          return;
        }
        state.attempts += 1;
        yield { code: 'error', message: 'TTS playback error:-8' };
      };

    test('skips a chunk the engine cannot speak and advances instead of dead-ending', async () => {
      const c = await makeAndroidNativeController();
      // Stub forward() so the skip is observable without recursing through the
      // mock sections; the point is that an error triggers an advance at all
      // (retrying the same unspeakable text would be futile).
      const forwardSpy = vi.spyOn(c, 'forward').mockResolvedValue();

      const state = { attempts: 0 };
      vi.mocked(c.ttsNativeClient!.speak).mockImplementation(alwaysErrorSpeakMock(state));

      c.speak('<speak>bad-char</speak>');

      await vi.waitFor(
        () => {
          expect(forwardSpy).toHaveBeenCalled(); // advanced past the bad chunk
        },
        { timeout: 5000 },
      );
      // It advanced rather than freezing in a phantom 'playing' halt.
      expect(c.state).toBe('playing');
    });

    test('stops gracefully after a run of consecutive unspeakable chunks', async () => {
      const c = await makeAndroidNativeController();
      // Real forward(): each error skips to the next (mock) chunk, which also
      // errors, until the consecutive-error cap stops playback.

      const state = { attempts: 0 };
      vi.mocked(c.ttsNativeClient!.speak).mockImplementation(alwaysErrorSpeakMock(state));

      c.speak('<speak>bad-char</speak>');

      // It skips past each unspeakable chunk — attempts climb past 1 (not an
      // immediate halt) — until the consecutive-error cap is reached. (We key
      // off attempts, not state: the controller starts 'stopped' and forward()
      // transiently re-enters 'stopped' between chunks.)
      await vi.waitFor(() => expect(state.attempts).toBeGreaterThanOrEqual(5), { timeout: 8000 });

      // Confirm the cap-stop settled (bounded, not racing to the end of the book).
      await vi.waitFor(() => expect(c.state).not.toBe('playing'));
      expect(c.state).not.toBe('playing');
      expect(state.attempts).toBeLessThanOrEqual(10);
    });
  });

  describe('native TTS background keep-alive (#4408)', () => {
    // Android controller whose ACTIVE client is the direct-speak native engine
    // (mediaClock === false): its audio renders in the OS, not the WebView.
    const makeAndroidNativeController = async () => {
      const c = new TTSController(createMockAppService(true), mockView);
      await c.init();
      c.ttsClient = c.ttsNativeClient!;
      await c.initViewTTS(0);
      speakingControllers.push(c);
      return c;
    };

    test('starts an inaudible keep-alive when native TTS begins playing on Android', async () => {
      const c = await makeAndroidNativeController();
      vi.spyOn(c, 'forward').mockResolvedValue();

      c.speak('<speak>hello</speak>');

      await vi.waitFor(() => expect(startKeepAlive).toHaveBeenCalled(), { timeout: 5000 });
      expect(c.state).toBe('playing');
      expect(stopKeepAlive).not.toHaveBeenCalled();
    });

    test('does not keep the WebView awake for a buffered (Edge) engine — it emits its own audio', async () => {
      const c = await makeAndroidNativeController();
      c.ttsClient = c.ttsEdgeClient; // mediaClock === true
      vi.spyOn(c, 'forward').mockResolvedValue();

      c.speak('<speak>hello</speak>');

      await vi.waitFor(() => expect(c.state).toBe('playing'), { timeout: 5000 });
      expect(startKeepAlive).not.toHaveBeenCalled();
    });

    // #8141: what ttsMediaBridge tells Android's media service, which pauses
    // and resumes the native narration player itself while the page is frozen.
    test('reports native playout from the active engine', async () => {
      const c = await makeAndroidNativeController();
      expect(c.nativePlayout).toBe(false);

      vi.spyOn(c.ttsClient, 'getCapabilities').mockReturnValue({
        ...c.ttsClient.getCapabilities(),
        nativePlayout: true,
      });

      expect(c.nativePlayout).toBe(true);
    });

    test('does not start the keep-alive off Android', async () => {
      // Default controller: appService.isAndroidApp === false, web engine.
      await controller.initViewTTS(0);
      vi.spyOn(controller, 'forward').mockResolvedValue();

      controller.speak('<speak>hello</speak>');

      await vi.waitFor(() => expect(controller.state).toBe('playing'), { timeout: 5000 });
      expect(startKeepAlive).not.toHaveBeenCalled();
    });

    // A paused session is still a live session: its lock-screen / Bluetooth
    // transport handlers run in the WebView. Dropping the keep-alive at pause
    // let Android freeze the hidden page, after which Play from a headset only
    // flipped the notification (the media session lives in the app process)
    // while the reader never woke up to speak. See #5561.
    test('keeps the keep-alive running while paused so transport still reaches the page', async () => {
      const c = await makeAndroidNativeController();
      vi.spyOn(c, 'forward').mockResolvedValue();
      c.speak('<speak>hello</speak>');
      await vi.waitFor(() => expect(startKeepAlive).toHaveBeenCalled(), { timeout: 5000 });
      startKeepAlive.mockClear();
      stopKeepAlive.mockClear();

      await c.pause();

      expect(startKeepAlive).toHaveBeenCalled();
      expect(stopKeepAlive).not.toHaveBeenCalled();
    });

    // Buffered engines earn the exemption for free only while they are actually
    // speaking; a paused WebAudio session emits nothing either, so it needs the
    // tone exactly as the direct-speak engines do.
    test('starts the keep-alive when a buffered (Edge) session is paused', async () => {
      const c = await makeAndroidNativeController();
      c.ttsClient = c.ttsEdgeClient; // mediaClock === true
      vi.spyOn(c, 'forward').mockResolvedValue();
      c.speak('<speak>hello</speak>');
      await vi.waitFor(() => expect(c.state).toBe('playing'), { timeout: 5000 });
      expect(startKeepAlive).not.toHaveBeenCalled();

      await c.pause();

      expect(startKeepAlive).toHaveBeenCalled();
    });

    // The tone keeps an audio output open, so a session left paused held one
    // open for good and kept a sleeping BOOX from suspending (#7546).
    // Transport still reaches the page for as long as Media3 keeps a paused
    // player in the foreground.
    test.each([
      ['native', false],
      ['Edge', true],
    ] as const)('drops the keep-alive once a paused %s session has idled for ten minutes', async (_engine, buffered) => {
      const c = await makeAndroidNativeController();
      if (buffered) c.ttsClient = c.ttsEdgeClient;
      vi.spyOn(c, 'forward').mockResolvedValue();
      c.speak('<speak>hello</speak>');
      await vi.waitFor(() => expect(c.state).toBe('playing'), { timeout: 5000 });
      vi.useFakeTimers();
      try {
        await c.pause();
        expect(startKeepAlive).toHaveBeenCalled();
        stopKeepAlive.mockClear();

        await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
        expect(stopKeepAlive).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(stopKeepAlive).toHaveBeenCalled();
        expect(c.state).toContain('paused');
      } finally {
        vi.useRealTimers();
      }
    });

    test('a session played again before the limit keeps its keep-alive', async () => {
      const c = await makeAndroidNativeController();
      vi.spyOn(c, 'forward').mockResolvedValue();
      c.speak('<speak>hello</speak>');
      await vi.waitFor(() => expect(c.state).toBe('playing'), { timeout: 5000 });
      vi.useFakeTimers();
      try {
        await c.pause();
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        c.speak('<speak>hello again</speak>');
        await vi.advanceTimersByTimeAsync(0);
        expect(c.state).toBe('playing');
        stopKeepAlive.mockClear();

        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(stopKeepAlive).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    test('a session parked by sentence-by-sentence mode drops the keep-alive after ten minutes', async () => {
      const c = await makeAndroidNativeController();
      let count = 0;
      c.ttsClient.speak = vi.fn().mockImplementation(async function* (
        _ssml: string,
        _signal: AbortSignal,
        preload?: boolean,
      ): AsyncGenerator<TTSMessageEvent> {
        if (preload || count++ > 0) return;
        yield { code: 'end' };
      });
      c.pauseAfterSentence = true;
      vi.useFakeTimers();
      try {
        await c.speak('<speak>hello</speak>');
        await vi.advanceTimersByTimeAsync(0);
        expect(c.state).toBe('forward-paused');
        stopKeepAlive.mockClear();

        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(stopKeepAlive).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    // A direct-speak engine that pauses in place (Web Speech) resumes through
    // resume(), not a new speak(), so the tone dropped at the limit must come
    // back there or the hidden page stalls between sentences again (#4408).
    test('resuming in place after the limit restores the keep-alive', async () => {
      const c = await makeAndroidNativeController();
      vi.spyOn(c, 'forward').mockResolvedValue();
      c.speak('<speak>hello</speak>');
      await vi.waitFor(() => expect(c.state).toBe('playing'), { timeout: 5000 });
      vi.useFakeTimers();
      try {
        await c.pause();
        expect(c.state).toBe('paused');
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(stopKeepAlive).toHaveBeenCalled();
        startKeepAlive.mockClear();

        await c.resume();
        expect(startKeepAlive).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    test('does not keep the page awake while paused off Android', async () => {
      await controller.initViewTTS(0);
      vi.spyOn(controller, 'forward').mockResolvedValue();
      controller.speak('<speak>hello</speak>');
      await vi.waitFor(() => expect(controller.state).toBe('playing'), { timeout: 5000 });

      await controller.pause();

      expect(startKeepAlive).not.toHaveBeenCalled();
      expect(stopKeepAlive).toHaveBeenCalled();
    });

    test('stops the keep-alive on shutdown', async () => {
      const c = await makeAndroidNativeController();
      vi.spyOn(c, 'forward').mockResolvedValue();
      c.speak('<speak>hello</speak>');
      await vi.waitFor(() => expect(startKeepAlive).toHaveBeenCalled(), { timeout: 5000 });

      await c.shutdown();

      expect(stopKeepAlive).toHaveBeenCalled();
    });
  });

  test.each([
    'preload',
    'preprocess',
  ] as const)('a skipped utterance awaiting %s cannot abort the speech that replaced it (#7065)', async (pendingStage) => {
    await controller.initViewTTS(0);
    controller.ttsClient = controller.ttsEdgeClient;
    vi.spyOn(controller, 'preloadNextSSML').mockResolvedValue();
    let finishOldPreload!: () => void;
    const oldPreload = new Promise<void>((resolve) => {
      finishOldPreload = resolve;
    });
    const preprocess = vi.fn(async (ssml: string) => {
      if (pendingStage === 'preprocess' && ssml.includes('old')) await oldPreload;
      return ssml;
    });
    controller.preprocessCallback = preprocess;
    const playbackSignals: AbortSignal[] = [];
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (ssml, signal, preload) {
        if (preload) {
          if (pendingStage === 'preload' && ssml.includes('old')) await oldPreload;
          return;
        }
        playbackSignals.push(signal);
        yield { code: 'boundary', mark: '0' };
        if (!signal.aborted) {
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
        }
      },
    );

    await controller.speak('<speak>old uncached sentence</speak>');
    await vi.waitFor(() => {
      if (pendingStage === 'preload') {
        expect(controller.ttsClient.speak).toHaveBeenCalledWith(
          '<speak>old uncached sentence</speak>',
          expect.anything(),
          true,
        );
      } else {
        expect(preprocess).toHaveBeenCalledWith('<speak>old uncached sentence</speak>');
      }
    });
    await controller.forward(true);
    await vi.waitFor(() => expect(playbackSignals).toHaveLength(1));
    expect(playbackSignals[0]!.aborted).toBe(false);

    finishOldPreload();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      playbackSignals[0]!.aborted,
      'finishing a skipped preload must leave the new utterance playing',
    ).toBe(false);
    expect(controller.state).toBe('playing');
    expect(playbackSignals).toHaveLength(1);
  });

  describe('preloadSSML', () => {
    test('does nothing when ssml is undefined', async () => {
      await controller.preloadSSML(undefined, new AbortController().signal);
      expect(controller.ttsClient.speak).not.toHaveBeenCalled();
    });

    test('calls speak with preload flag', async () => {
      await controller.preloadSSML('<speak>hi</speak>', new AbortController().signal);
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(
        '<speak>hi</speak>',
        expect.anything(),
        true,
      );
    });
  });

  describe('preloadNextSSML', () => {
    test('keeps inline readings in synthesized speech when the option is disabled', async () => {
      mockView.tts = {
        next: vi
          .fn()
          .mockReturnValueOnce('<speak>彼は憂鬱（ゆううつ）な気分だった。</speak>')
          .mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];

      await controller.preloadNextSSML(1);

      expect(controller.ttsClient.speak).toHaveBeenCalledWith(
        expect.stringContaining('（ゆううつ）'),
        expect.anything(),
        true,
      );
    });

    test('removes inline readings from synthesized speech when the option is enabled', async () => {
      mockView.tts = {
        next: vi
          .fn()
          .mockReturnValueOnce('<speak>彼は憂鬱（ゆううつ）な気分だった。</speak>')
          .mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      controller.setSkipInlineAnnotations(true);

      await controller.preloadNextSSML(1);

      expect(controller.ttsClient.speak).toHaveBeenCalledWith(
        expect.not.stringContaining('（ゆううつ）'),
        expect.anything(),
        true,
      );
    });

    test('a windowed client gets about three minutes of upcoming paragraphs, not four', async () => {
      // 450 Latin chars is about 30 s at the default estimate: six reach 180 s.
      const paragraph = `<speak>${'a'.repeat(450)}</speak>`;
      mockView.tts = {
        next: vi.fn().mockReturnValue(paragraph),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: true,
        gapControl: true,
        liveRateChange: false,
        windowedPrefetch: true,
      }) as unknown as typeof controller.ttsClient.getCapabilities;

      await controller.preloadNextSSML();

      expect(controller.ttsClient.speak).toHaveBeenCalledTimes(6);
    });

    test('a windowed client preloads into the next chapter when this one ends', async () => {
      // The section ends after one more paragraph: the next section's opening
      // (the throwaway foliate TTS starts at "hello") follows it.
      mockView.tts = {
        next: vi.fn().mockReturnValueOnce('<speak>last</speak>').mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: true,
        gapControl: true,
        liveRateChange: false,
        windowedPrefetch: true,
      }) as unknown as typeof controller.ttsClient.getCapabilities;

      await controller.preloadNextSSML();

      const preloaded = vi.mocked(controller.ttsClient.speak).mock.calls.map(([ssml]) => ssml);
      expect(preloaded[0]).toContain('last');
      expect(preloaded[1]).toContain('hello');
    });

    test('a client whose preloads synthesize audio preloads into the next chapter too', async () => {
      // Edge TTS and custom services buffer what they preload: without this, a
      // chapter change starts with nothing synthesized and the listener waits.
      mockView.tts = {
        next: vi.fn().mockReturnValueOnce('<speak>last</speak>').mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: true,
        gapControl: true,
        liveRateChange: false,
        preloadsAudio: true,
      }) as unknown as typeof controller.ttsClient.getCapabilities;

      await controller.preloadNextSSML();

      const preloaded = vi.mocked(controller.ttsClient.speak).mock.calls.map(([ssml]) => ssml);
      expect(preloaded[0]).toContain('last');
      expect(preloaded[1]).toContain('hello');
      // Still the usual handful, not a windowed engine's minutes.
      expect(preloaded.length).toBeLessThanOrEqual(4);
    });

    test('preloads the next chapter in the language the reader will speak it in', async () => {
      // The view fills in the book's language on a rendered page with no lang
      // attribute; a file carrying only xml:lang="zh-CN" is then read as "zh".
      // Preloading it as "zh-CN" caches audio under keys playback never asks for.
      mockView.tts = {
        next: vi.fn().mockReturnValueOnce('<speak>last</speak>').mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      (mockView as unknown as { language: object }).language = { isCJK: true, canonical: 'zh' };
      const sections = (
        mockView.book as unknown as { sections: { createDocument: ReturnType<typeof vi.fn> }[] }
      ).sections;
      for (const section of sections) {
        section.createDocument.mockResolvedValue(
          new DOMParser().parseFromString(
            '<html xml:lang="zh-CN"><body><p>下一章</p></body></html>',
            'text/html',
          ),
        );
      }
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: true,
        gapControl: true,
        liveRateChange: false,
        preloadsAudio: true,
      }) as unknown as typeof controller.ttsClient.getCapabilities;
      const { TTS } = await import('foliate-js/tts.js');

      await controller.preloadNextSSML();

      const doc = vi.mocked(TTS).mock.calls.at(-1)![0] as Document;
      expect(doc.documentElement.getAttribute('lang')).toBe('zh');
    });

    test('clients whose preloads do nothing never preload past the chapter', async () => {
      mockView.tts = {
        next: vi.fn().mockReturnValueOnce('<speak>last</speak>').mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      const sections = (
        mockView.book as unknown as { sections: { createDocument: ReturnType<typeof vi.fn> }[] }
      ).sections;
      for (const s of sections) s.createDocument.mockClear();

      await controller.preloadNextSSML();

      expect(controller.ttsClient.speak).toHaveBeenCalledTimes(1);
      expect(sections.some((s) => s.createDocument.mock.calls.length > 0)).toBe(false);
    });

    test('other clients keep preloading four paragraphs', async () => {
      mockView.tts = {
        next: vi.fn().mockReturnValue(`<speak>${'a'.repeat(450)}</speak>`),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];

      await controller.preloadNextSSML();

      expect(controller.ttsClient.speak).toHaveBeenCalledTimes(4);
    });

    test('a voice change withdraws the preloads queued under the old voice', async () => {
      // A windowed provider keeps queued preloads until their signal aborts:
      // left alive, old-voice sentences keep reaching the worker after the
      // switch, preempting the new voice's buffer and charging the quota.
      mockView.tts = {
        next: vi.fn().mockReturnValueOnce('<speak>one</speak>').mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      await controller.preloadNextSSML(1);
      const [, signal] = vi.mocked(controller.ttsClient.speak).mock.calls[0]!;
      expect((signal as AbortSignal).aborted).toBe(false);

      controller.ttsEdgeVoices = [{ id: 'edge-voice-1', name: 'Edge Voice', lang: 'en-US' }];
      await controller.setVoice('edge-voice-1', 'en');

      expect((signal as AbortSignal).aborted).toBe(true);
    });

    test('stopping withdraws queued preloads', async () => {
      mockView.tts = {
        next: vi.fn().mockReturnValueOnce('<speak>one</speak>').mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      await controller.preloadNextSSML(1);
      const [, signal] = vi.mocked(controller.ttsClient.speak).mock.calls[0]!;

      await controller.stop();

      expect((signal as AbortSignal).aborted).toBe(true);
    });

    test('a paragraph handover keeps queued preloads', async () => {
      // Each paragraph's speak starts with stop(true): withdrawing there would
      // drop the next paragraphs' audio at every paragraph boundary.
      mockView.tts = {
        next: vi.fn().mockReturnValueOnce('<speak>one</speak>').mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      await controller.preloadNextSSML(1);
      const [, signal] = vi.mocked(controller.ttsClient.speak).mock.calls[0]!;

      await controller.stop(true);

      expect((signal as AbortSignal).aborted).toBe(false);
    });

    test('preloads the next paragraphs one after another, in reading order', async () => {
      // A windowed provider queues preloads in the order they reach it: the
      // paragraph read next must not land behind a later one.
      mockView.tts = {
        next: vi
          .fn()
          .mockReturnValueOnce('<speak>one</speak>')
          .mockReturnValueOnce('<speak>two</speak>')
          .mockReturnValue(undefined),
        prev: vi.fn(),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];
      const order: string[] = [];
      vi.mocked(controller.ttsClient.speak).mockImplementation((ssml: string) => {
        const name = ssml.includes('one') ? 'one' : 'two';
        order.push(`start ${name}`);
        return (async function* () {
          await new Promise((r) => setTimeout(r, name === 'one' ? 20 : 0));
          order.push(`end ${name}`);
        })();
      });

      await controller.preloadNextSSML(2);

      expect(order).toEqual(['start one', 'end one', 'start two', 'end two']);
    });

    test('calls tts.next() and tts.prev() synchronously without async gaps between them', async () => {
      // This test verifies the fix for a race condition where async gaps between
      // tts.next() calls in preloadNextSSML allowed #speak() to interleave and
      // read corrupted #ranges state (replaced by next() for a different block).
      const callOrder: string[] = [];
      let asyncOpHappened = false;

      mockView.tts = {
        next: vi.fn().mockImplementation(() => {
          if (asyncOpHappened) {
            callOrder.push('next-after-async');
          } else {
            callOrder.push('next');
          }
          return '<speak>chunk</speak>';
        }),
        prev: vi.fn().mockImplementation(() => {
          callOrder.push('prev');
        }),
        doc: {},
        getLastRange: vi.fn(),
      } as unknown as FoliateView['tts'];

      // Use preprocessCallback to detect when async processing happens
      controller.preprocessCallback = async (ssml: string) => {
        asyncOpHappened = true;
        callOrder.push('preprocess');
        return ssml;
      };

      await controller.preloadNextSSML(2);

      // All next() calls should happen before any preprocess (async operation)
      const firstPreprocessIdx = callOrder.indexOf('preprocess');
      const nextIndices = callOrder.map((op, i) => (op === 'next' ? i : -1)).filter((i) => i >= 0);
      const prevIndices = callOrder.map((op, i) => (op === 'prev' ? i : -1)).filter((i) => i >= 0);

      // All next() calls must come before any async preprocessing
      for (const idx of nextIndices) {
        expect(idx).toBeLessThan(firstPreprocessIdx);
      }
      // All prev() calls must come before any async preprocessing
      for (const idx of prevIndices) {
        expect(idx).toBeLessThan(firstPreprocessIdx);
      }
      // No next() should happen after an async operation
      expect(callOrder).not.toContain('next-after-async');
    });
  });

  describe('extends EventTarget', () => {
    test('can add and dispatch custom events', () => {
      const handler = vi.fn();
      controller.addEventListener('test-event', handler);
      controller.dispatchEvent(new CustomEvent('test-event', { detail: 'data' }));
      expect(handler).toHaveBeenCalledTimes(1);
    });
  });

  describe('highlight hygiene', () => {
    test('section change clears highlights from every live view, not just the primary', async () => {
      // Two sections rendered at once (spread / preloaded adjacent view); the
      // view has already navigated ahead so the primary is the NEW section.
      const mockDoc = { querySelector: vi.fn().mockReturnValue(null) } as unknown as Document;
      const overlayers = [
        { remove: vi.fn(), add: vi.fn() },
        { remove: vi.fn(), add: vi.fn() },
      ];
      const twoSectionView = {
        renderer: {
          primaryIndex: 1,
          getContents: vi.fn().mockReturnValue([
            { doc: mockDoc, index: 0, overlayer: overlayers[0] },
            { doc: mockDoc, index: 1, overlayer: overlayers[1] },
          ]),
        },
        book: {
          sections: [
            { createDocument: vi.fn().mockResolvedValue(mockDoc) },
            { createDocument: vi.fn().mockResolvedValue(mockDoc) },
          ],
        },
        language: { isCJK: false },
        tts: null,
        getCFI: vi.fn().mockReturnValue('cfi-string'),
        resolveCFI: vi.fn().mockReturnValue({ anchor: vi.fn().mockReturnValue(new Range()) }),
      } as unknown as FoliateView;
      const c = new TTSController(mockAppService, twoSectionView, false);
      // Every section entry (start, prev/next, auto-advance) funnels through
      // #initTTSForSection; entering a section must scrub the TTS highlight
      // from EVERY live view, or the outgoing section's last spoken word
      // stays highlighted forever in the preloaded neighbor.
      await c.initViewTTS(0);
      expect(overlayers[0]!.remove).toHaveBeenCalledWith('tts-highlight');
      expect(overlayers[1]!.remove).toHaveBeenCalledWith('tts-highlight');
    });

    test('reapplyCurrentHighlight never draws the sentence in word mode while playing', async () => {
      await controller.initViewTTS(0);
      controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
        wordBoundaries: true,
        mediaClock: false,
        gapControl: false,
        liveRateChange: false,
      }) as unknown as typeof controller.ttsClient.getCapabilities;
      controller.setHighlightGranularity('word');
      controller.state = 'playing';
      const content = (
        mockView.renderer.getContents() as unknown as {
          overlayer: { add: ReturnType<typeof vi.fn> };
        }[]
      )[0]!;
      content.overlayer.add.mockClear();

      // Between a sentence's mark and its first word boundary a page relocate
      // triggers a re-apply; the whole sentence must not flash in.
      controller.reapplyCurrentHighlight();
      expect(content.overlayer.add.mock.calls.map((call) => call[0])).not.toContain(
        'tts-highlight',
      );

      // Paused, the tint still marks the sentence.
      controller.state = 'paused';
      controller.reapplyCurrentHighlight();
      expect(content.overlayer.add.mock.calls.map((call) => call[0])).toEqual([
        'tts-sentence',
        'tts-sentence',
      ]);
    });

    test('setHideTextAhead applies ahead-mask on highlight and clears on disable and shutdown', async () => {
      await controller.initViewTTS(0);
      const content = (
        mockView.renderer.getContents() as unknown as {
          doc: Document;
          overlayer: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
        }[]
      )[0]!;
      content.doc = document;
      content.doc.body.innerHTML = '<p>First sentence. Second sentence.</p>';
      const text = content.doc.querySelector('p')!.firstChild!;
      const activeRange = content.doc.createRange();
      activeRange.setStart(text, 0);
      activeRange.setEnd(text, 5);
      mockView.resolveCFI = vi.fn(() => ({
        anchor: () => activeRange,
      })) as unknown as typeof mockView.resolveCFI;
      controller.setHideTextAhead(true, { maskColor: '#fefefe' });
      expect(content.overlayer.add.mock.calls.map((c) => c[0])).toContain('ahead-mask');

      content.overlayer.remove.mockClear();
      controller.setHideTextAhead(false);
      expect(content.overlayer.remove).toHaveBeenCalledWith('ahead-mask');

      controller.setHideTextAhead(true, { maskColor: '#fefefe' });
      content.overlayer.remove.mockClear();
      await controller.shutdown();
      expect(content.overlayer.remove).toHaveBeenCalledWith('ahead-mask');
    });

    describe('Hide Text Ahead with real ranges', () => {
      // An overlayer that keeps what is drawn on it, by key, bottom to top:
      // like foliate's, it draws a key added again over the others.
      const keepingOverlayer = () => {
        const keys = new Map<string, string>();
        return {
          keys,
          add: vi.fn((key: string, range: Range) => {
            keys.delete(key);
            keys.set(key, String(range));
          }),
          remove: vi.fn((key: string) => keys.delete(key)),
        };
      };
      let overlayer: ReturnType<typeof keepingOverlayer>;
      let sentence: Range;

      beforeEach(async () => {
        document.body.innerHTML = '<p>Hello brave world. Next one.</p>';
        const text = document.querySelector('p')!.firstChild as Text;
        sentence = document.createRange();
        sentence.setStart(text, 0);
        sentence.setEnd(text, 18);
        overlayer = keepingOverlayer();
        vi.mocked(mockView.renderer.getContents).mockReturnValue([
          { doc: document, index: 0, overlayer },
        ] as never);
        // CFIs round-trip the ranges they were made from.
        const byCfi: Range[] = [];
        mockView.getCFI = vi.fn((_index: number, range: Range) =>
          String(byCfi.push(range) - 1),
        ) as unknown as typeof mockView.getCFI;
        mockView.resolveCFI = vi.fn((cfi: string) => ({
          anchor: () => byCfi[Number(cfi)],
        })) as unknown as typeof mockView.resolveCFI;
        await controller.initViewTTS(0);
        controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
          wordBoundaries: true,
          mediaClock: true,
          gapControl: false,
          liveRateChange: false,
        }) as unknown as typeof controller.ttsClient.getCapabilities;
        mockView.tts = {
          setMark: vi.fn().mockReturnValue(sentence),
          getLastRange: vi.fn().mockImplementation(() => sentence.cloneRange()),
        } as unknown as FoliateView['tts'];
        controller.setHideTextAhead(true, { maskColor: '#fefefe' });
      });
      const mark = { offset: 0, name: '0', text: 'Hello brave world.', language: 'en' };

      test('word mode masks the rest of the section once per sentence, then only the sentence', () => {
        controller.setHighlightGranularity('word');
        controller.dispatchSpeakMark(mark);
        controller.prepareSpeakWords(['Hello', 'brave', 'world']);
        controller.dispatchSpeakWord(0);
        controller.dispatchSpeakWord(1);
        const masks = overlayer.add.mock.calls
          .filter(([key]) => key.startsWith('ahead-mask'))
          .map(([key, range]) => [key, String(range)]);
        expect(masks.slice(-4)).toEqual([
          ['ahead-mask', ' Next one.'],
          ['ahead-mask-head', 'Hello brave world.'],
          ['ahead-mask-head', ' brave world.'],
          ['ahead-mask-head', ' world.'],
        ]);
      });

      test('word mode masks the unread words over the sentence tint, from the mark on', () => {
        controller.sentenceTint = true;
        controller.setHighlightGranularity('word');
        const maskedOverTint = () => {
          const order = [...overlayer.keys.keys()];
          return order.indexOf('ahead-mask-head') > order.indexOf('tts-sentence');
        };
        controller.dispatchSpeakMark(mark);
        expect(maskedOverTint()).toBe(true);
        controller.prepareSpeakWords(['Hello', 'brave', 'world']);
        controller.dispatchSpeakWord(0);
        expect(maskedOverTint()).toBe(true);
      });

      test('a section the view opens while paused is masked as unread', () => {
        controller.setHighlightGranularity('sentence');
        controller.dispatchSpeakMark(mark);
        controller.state = 'paused';
        const ahead = document.implementation.createHTMLDocument('');
        ahead.body.innerHTML = '<p>Later chapter.</p>';
        const aheadOverlayer = keepingOverlayer();
        vi.mocked(mockView.renderer.getContents).mockReturnValue([
          { doc: ahead, index: 2, overlayer: aheadOverlayer },
        ] as never);
        Object.assign(mockView.renderer, { primaryIndex: 2 });
        try {
          // create-overlay re-applies the highlight for the new section.
          controller.reapplyCurrentHighlight();
          expect(aheadOverlayer.keys.get('ahead-mask')).toBe('Later chapter.');
        } finally {
          Object.assign(mockView.renderer, { primaryIndex: 0 });
        }
      });

      test('a section the view opens while paused in word mode is masked as unread', () => {
        controller.setHighlightGranularity('word');
        controller.dispatchSpeakMark(mark);
        controller.state = 'paused';
        const ahead = document.implementation.createHTMLDocument('');
        ahead.body.innerHTML = '<p>Later chapter.</p>';
        const aheadOverlayer = keepingOverlayer();
        vi.mocked(mockView.renderer.getContents).mockReturnValue([
          { doc: ahead, index: 2, overlayer: aheadOverlayer },
        ] as never);
        Object.assign(mockView.renderer, { primaryIndex: 2 });
        try {
          controller.reapplyCurrentHighlight();
          expect(aheadOverlayer.keys.get('ahead-mask')).toBe('Later chapter.');
        } finally {
          Object.assign(mockView.renderer, { primaryIndex: 0 });
        }
      });

      test('a page redrawn while paused before the first word keeps the sentence masked', () => {
        controller.setHighlightGranularity('word');
        controller.dispatchSpeakMark(mark);
        controller.prepareSpeakWords(['Hello', 'brave', 'world']);
        controller.state = 'paused';
        // A PDF page drawn again gets a new overlayer with nothing on it.
        const redrawn = keepingOverlayer();
        vi.mocked(mockView.renderer.getContents).mockReturnValue([
          { doc: document, index: 0, overlayer: redrawn },
        ] as never);

        controller.reapplyCurrentHighlight();

        expect(redrawn.keys.get('ahead-mask')).toBe(' Next one.');
        expect(redrawn.keys.get('ahead-mask-head')).toBe('Hello brave world.');
      });

      test('the view away from the spoken section leaves its unread sentence masked', () => {
        // The spoken section stays rendered beside the one the view shows.
        const ahead = document.implementation.createHTMLDocument('');
        ahead.body.innerHTML = '<p>Later chapter.</p>';
        const aheadOverlayer = keepingOverlayer();
        vi.mocked(mockView.renderer.getContents).mockReturnValue([
          { doc: ahead, index: 2, overlayer: aheadOverlayer },
          { doc: document, index: 0, overlayer },
        ] as never);
        Object.assign(mockView.renderer, { primaryIndex: 2 });
        try {
          controller.setHighlightGranularity('word');
          controller.dispatchSpeakMark(mark);
          expect(aheadOverlayer.keys.get('ahead-mask')).toBe('Later chapter.');
          expect(overlayer.keys.get('ahead-mask-head')).toBe('Hello brave world.');
        } finally {
          Object.assign(mockView.renderer, { primaryIndex: 0 });
        }
      });

      test('with the book closed, a word-mode mark leaves the closed view alone', () => {
        controller.setHighlightGranularity('word');
        controller.detachView();
        vi.mocked(mockView.renderer.getContents).mockImplementation(() => {
          throw new Error('renderer destroyed');
        });
        const positions = vi.fn();
        controller.addEventListener('tts-highlight-mark', positions);

        controller.dispatchSpeakMark(mark);

        expect(positions).toHaveBeenCalledTimes(1);
      });

      test('a sentence marked in sentence mode stays readable after switching to word mode', () => {
        controller.setHighlightGranularity('sentence');
        controller.dispatchSpeakMark(mark);
        controller.setHighlightGranularity('word');
        controller.state = 'playing';
        // A page turn mid-sentence re-applies the highlight.
        controller.reapplyCurrentHighlight();
        expect(overlayer.keys.get('ahead-mask')).toBe(' Next one.');
        expect(overlayer.keys.has('ahead-mask-head')).toBe(false);
      });
    });
  });

  describe('vertical writing mode overlays', () => {
    const getOverlayer = () =>
      (
        mockView.renderer.getContents() as unknown as Array<{
          doc: Document;
          overlayer: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
        }>
      )[0]!.overlayer;

    const makeVerticalRange = () => {
      document.body.innerHTML = '<p>Vertical read aloud text</p>';
      const textNode = document.body.firstElementChild!.firstChild as Text;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, textNode.length);
      mockView.resolveCFI = vi.fn(() => ({
        index: 0,
        anchor: () => range.cloneRange(),
      })) as unknown as FoliateView['resolveCFI'];
      return range;
    };

    test('passes vertical and writingMode for highlight, underline, squiggly, and strikethrough', async () => {
      const range = makeVerticalRange();
      const content = (
        mockView.renderer.getContents() as unknown as Array<{ doc: Document; overlayer: unknown }>
      )[0]!;
      content.doc = document;
      const spy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({
        writingMode: 'vertical-rl',
      } as CSSStyleDeclaration);
      try {
        controller.setHighlightGranularity('sentence');
        for (const style of ['highlight', 'underline', 'squiggly', 'strikethrough'] as const) {
          controller.updateHighlightOptions({ style, color: 'blue' });
          await controller.initViewTTS(0);
          const overlayer = getOverlayer();
          mockView.tts = {
            setMark: vi.fn().mockReturnValue(range),
            getLastRange: vi.fn().mockImplementation(() => range.cloneRange()),
          } as unknown as FoliateView['tts'];
          controller.dispatchSpeakMark({
            offset: 0,
            name: '0',
            text: 'Vertical read aloud text',
            language: 'ja',
          });
          overlayer.add.mockClear();
          controller.reapplyCurrentHighlight();
          const call = overlayer.add.mock.calls[0];
          expect(call?.[0]).toBe('tts-highlight');
          expect(call?.[1]).toBeInstanceOf(Range);
          expect(call?.[3]).toEqual({
            color: 'blue',
            vertical: true,
            writingMode: 'vertical-rl',
          });
        }
      } finally {
        spy.mockRestore();
      }
    });

    test('passes vertical and writingMode for word-mode sentence tint and A-B loop tint', async () => {
      const range = makeVerticalRange();
      const content = (
        mockView.renderer.getContents() as unknown as Array<{ doc: Document; overlayer: unknown }>
      )[0]!;
      content.doc = document;
      const spy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({
        writingMode: 'vertical-rl',
      } as CSSStyleDeclaration);
      try {
        controller.updateHighlightOptions({ style: 'highlight', color: 'gray' });
        await controller.initViewTTS(0);
        controller.ttsClient.getCapabilities = vi.fn().mockReturnValue({
          wordBoundaries: true,
          mediaClock: true,
          gapControl: false,
          liveRateChange: false,
        }) as unknown as typeof controller.ttsClient.getCapabilities;
        mockView.tts = {
          setMark: vi.fn().mockReturnValue(range),
          getLastRange: vi.fn().mockImplementation(() => range.cloneRange()),
        } as unknown as FoliateView['tts'];
        const overlayer = getOverlayer();
        overlayer.add.mockClear();
        controller.dispatchSpeakMark({
          offset: 0,
          name: '0',
          text: 'Vertical read aloud text',
          language: 'ja',
        });
        expect(overlayer.add).toHaveBeenCalledWith(
          'tts-sentence',
          expect.any(Range),
          expect.any(Function),
          { color: 'gray', vertical: true, writingMode: 'vertical-rl' },
        );

        const cfiA = 'epubcfi(/6/2!/4/2/1:0)';
        const cfiB = 'epubcfi(/6/2!/4/2/1:9)';
        mockView.resolveCFI = vi.fn((cfi: string) => ({
          index: 0,
          anchor: () => {
            const word = range.cloneRange();
            word.setStart(range.startContainer, cfi === cfiA ? 0 : 9);
            word.setEnd(range.startContainer, cfi === cfiA ? 8 : 13);
            return word;
          },
        })) as unknown as FoliateView['resolveCFI'];
        mockView.getCFI = vi.fn(() => cfiA);
        expect(controller.toggleLoopPoint()).toBe('a');
        overlayer.add.mockClear();
        mockView.getCFI = vi.fn(() => cfiB);
        expect(controller.toggleLoopPoint()).toBe('ab');
        const [key, tinted, , options] = overlayer.add.mock.calls.at(-1)!;
        expect(key).toBe('tts-loop');
        expect(String(tinted)).toBe('Vertical read');
        expect(options).toEqual({ color: 'gray', vertical: true, writingMode: 'vertical-rl' });
      } finally {
        spy.mockRestore();
      }
    });

    test('the A-B tint follows the direction of a section the loop continues into', async () => {
      const range = makeVerticalRange();
      // Some books set the writing mode on the first child of <body>.
      const p = document.body.firstElementChild!;
      const spy = vi
        .spyOn(window, 'getComputedStyle')
        .mockImplementation(
          (el) =>
            ({ writingMode: el === p ? 'vertical-rl' : 'horizontal-tb' }) as CSSStyleDeclaration,
        );
      const content = (
        mockView.renderer.getContents() as unknown as Array<{ doc: Document; index: number }>
      )[0]!;
      content.doc = document;
      // Mark the sentence being read in a section.
      const markIn = (index: number) => {
        mockView.tts = {
          next: vi.fn(),
          getLastRange: vi.fn(() => range.cloneRange()),
        } as unknown as FoliateView['tts'];
        mockView.getCFI = vi.fn(() => `epubcfi(/6/${2 * (index + 1)}!/4/2/1:0)`);
        return controller.toggleLoopPoint();
      };
      try {
        await controller.initViewTTS(0);
        expect(markIn(0)).toBe('a');
        content.index = 1;
        await controller.forward(); // no text left in section 0
        const overlayer = getOverlayer();
        overlayer.add.mockClear();
        expect(markIn(1)).toBe('ab');

        const [key, tinted, , options] = overlayer.add.mock.calls.at(-1)!;
        expect(key).toBe('tts-loop');
        expect(tinted.startContainer).toBe(document.body);
        expect(options).toEqual({ color: 'gray', vertical: true });
      } finally {
        spy.mockRestore();
      }
    });
  });
});
