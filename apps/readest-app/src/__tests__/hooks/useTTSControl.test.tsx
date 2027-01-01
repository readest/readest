// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useReducer, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// --- Dependency mocks (must be set up before importing the hook) ---

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { isIOSApp: false, isMobile: false },
    envConfig: {},
  }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));

const theme = vi.hoisted(() => ({ isDarkMode: false }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: Object.assign(() => ({ ...theme }), { getState: () => theme }),
}));

// The renderer's own events: the view scrolling.
const rendererEvents = new EventTarget();
// What watches the view's size: jsdom has no ResizeObserver.
const resizeObservers = new Set<() => void>();
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(private callback: () => void) {}
    // A ResizeObserver reports the size once when it starts watching.
    observe() {
      resizeObservers.add(this.callback);
      this.callback();
    }
    disconnect() {
      resizeObservers.delete(this.callback);
    }
  },
);
// The view's own events: a page getting a new overlayer.
const viewEvents = new EventTarget();

const mockView = {
  isConnected: true,
  addEventListener: viewEvents.addEventListener.bind(viewEvents),
  removeEventListener: viewEvents.removeEventListener.bind(viewEvents),
  book: {
    primaryLanguage: 'en',
    sections: [{ id: 0 }],
    rendition: undefined as { layout: string } | undefined,
  },
  renderer: {
    getContents: () => [{ index: 0, doc: document as unknown as Document }],
    scrollToAnchor: vi.fn(),
    primaryIndex: 0,
    scrolled: false,
    nextSection: vi.fn(),
    start: 0,
    end: 0,
    containerPosition: 0,
    sideProp: 'height' as 'height' | 'width',
    viewSize: 0,
    next: vi.fn(),
    goTo: vi.fn(),
    hasAttribute: vi.fn().mockReturnValue(false),
    getAttribute: vi.fn().mockReturnValue(null),
    addEventListener: rendererEvents.addEventListener.bind(rendererEvents),
    removeEventListener: rendererEvents.removeEventListener.bind(rendererEvents),
  },
  resolveCFI: vi.fn().mockReturnValue({ index: 0, anchor: () => new Range() }),
  getCFI: vi.fn().mockReturnValue('cfi'),
  deselect: vi.fn(),
  resolveNavigation: vi.fn(),
  goTo: vi.fn(),
  history: { back: vi.fn(), forward: vi.fn() },
  tts: {
    from: vi.fn().mockReturnValue('<speak>hello</speak>'),
    start: vi.fn().mockReturnValue('<speak>hello</speak>'),
    getLastRange: vi.fn().mockReturnValue(null),
    highlight: vi.fn(),
  },
};

let mockProgress = {
  location: { start: { cfi: '' }, end: { cfi: '' } },
  index: 0,
  range: null as Range | null,
  sectionLabel: '',
};

const mockViewSettings = {
  ttsLocation: null as string | null,
  ttsRate: 1,
  ttsSentenceGap: 0.15,
  ttsParagraphGap: 0.3,
  ttsHighlightOptions: { style: 'highlight', color: '#ffff00' },
  ttsSkipInlineAnnotations: false,
  hideEmbeddedTranslation: false,
  isEink: false,
  ttsMediaMetadata: 'sentence',
  translationEnabled: false,
  ttsReadAloudText: 'source',
  showHeader: false,
  marginTopPx: 0,
  marginRightPx: 0,
  scrollingOverlap: 0,
};

// A session asks for the book's characters as they are now, not as they were
// when it began.
const expectRolesOf = ({ getRoles }: Pick<TTSController, 'getRoles'>) => {
  const ttsRoles = { enabled: true, characters: [] };
  Object.assign(mockViewSettings, { ttsRoles });
  expect(getRoles?.()).toBe(ttsRoles);
  Object.assign(mockViewSettings, { ttsRoles: undefined });
};

const mockBookData = {
  isFixedLayout: false,
  book: { primaryLanguage: 'en', title: 'T', author: 'A', coverImageUrl: '' },
};

// What the store holds for the open book. A trim toggle swaps the view.
const viewState = { inited: true, view: null as unknown };

vi.mock('@/store/readerStore', () => {
  const store = {
    get viewStates() {
      return { 'book-1': viewState };
    },
    hoveredBookKey: null,
    bookKeys: ['book-1'],
    getView: () => viewState.view ?? mockView,
    getProgress: () => mockProgress,
    getViewSettings: () => mockViewSettings,
    setViewSettings: vi.fn(),
    setTTSLocation: vi.fn((_key: string, cfi: string) => {
      mockViewSettings.ttsLocation = cfi;
    }),
    setTTSEnabled: vi.fn(),
  };
  // Production code uses per-field selectors; mock must apply them.
  const useReaderStore = <R,>(selector?: (s: typeof store) => R) =>
    selector ? selector(store) : store;
  useReaderStore.getState = () => store;
  return { useReaderStore };
});

const mockSettings = {
  globalViewSettings: { ttsRate: 1, ttsSentenceGap: 0.15, ttsParagraphGap: 0.3 },
};
const mockSaveSettings = vi.fn();
vi.mock('@/store/settingsStore', () => {
  // Lazy accessors only: the factory is hoisted above the consts it reads.
  const state = {
    get settings() {
      return mockSettings;
    },
    setSettings: vi.fn(),
    saveSettings: (...args: unknown[]) => mockSaveSettings(...args),
  };
  return {
    useSettingsStore: Object.assign(() => state, { getState: () => state }),
  };
});

vi.mock('@/store/bookDataStore', () => {
  const state = { getBookData: () => mockBookData };
  return {
    useBookDataStore: <R,>(selector?: (s: typeof state) => R) =>
      selector ? selector(state) : state,
  };
});

// useTTSControl now reads progress reactively from readerProgressStore.
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => mockProgress,
  getBookProgress: () => mockProgress,
}));

vi.mock('@/store/proofreadStore', () => ({
  useProofreadStore: () => ({
    getMergedRules: () => [],
  }),
}));

vi.mock('@/services/transformers/proofread', () => ({
  proofreadTransformer: {
    transform: vi.fn(async (ctx: { content: string }) => ctx.content),
  },
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

// Track TTSController instantiations — this is the assertion target.
const ttsControllerInstances: unknown[] = [];
const mockLoadOverlayRecording = vi.hoisted(() => vi.fn(async () => null));
vi.mock('@/services/audiobookshelf/overlayRecording', () => ({
  loadOverlayRecording: mockLoadOverlayRecording,
}));

// Gate init() calls so that handleTTSSpeak stays suspended inside an `await`.
// This is the exact point where a second concurrent invocation would otherwise
// race ahead and construct a second TTSController. The test releases all
// pending resolvers once both dispatches have had a chance to interleave.
const pendingInitResolvers: Array<() => void> = [];

vi.mock('@/services/tts', () => ({
  TTSController: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, {
      init: vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            pendingInitResolvers.push(() => resolve());
          }),
      ),
      initViewTTS: vi.fn().mockResolvedValue(undefined),
      updateHighlightOptions: vi.fn(),
      setHighlightGranularity: vi.fn(),
      setHideTextAhead: vi.fn(),
      setSkipInlineAnnotations: vi.fn(),
      setSkipEmbeddedTranslation: vi.fn(),
      setCustomTTSServices: vi.fn(),
      setLang: vi.fn(),
      setRate: vi.fn(),
      setSentenceGap: vi.fn(),
      setParagraphGap: vi.fn(),
      supportsGapControl: vi.fn().mockReturnValue(false),
      setVoice: vi.fn(),
      setTargetLang: vi.fn(),
      speak: vi.fn(),
      pause: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn().mockResolvedValue(undefined),
      start: vi.fn().mockResolvedValue(undefined),
      startFromRange: vi.fn().mockReturnValue('<speak>hello</speak>'),
      stop: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
      unblockSilentAudio: vi.fn(),
      forward: vi.fn().mockResolvedValue(undefined),
      backward: vi.fn().mockResolvedValue(undefined),
      getVoices: vi.fn().mockResolvedValue([]),
      hasEngine: vi.fn().mockReturnValue(true),
      getVoiceId: vi.fn().mockReturnValue(''),
      redispatchPosition: vi.fn(),
      ensureTimeline: vi.fn().mockResolvedValue(null),
      getPlaybackInfo: vi.fn().mockReturnValue(null),
      seekToTime: vi.fn().mockResolvedValue(undefined),
      detachView: vi.fn(),
      attachView: vi.fn().mockResolvedValue(undefined),
      getSpeakingLang: vi.fn().mockReturnValue('en'),
      getSentenceProgress: vi.fn().mockReturnValue(null),
      isSoundingSentenceOnScreen: vi.fn().mockReturnValue(false),
      getCurrentHighlightCfi: vi.fn().mockReturnValue(null),
      getCurrentPlaybackCfi: vi.fn().mockReturnValue(null),
      getSectionIndex: vi.fn().mockReturnValue(0),
      usesAudioTransport: vi.fn().mockReturnValue(false),
      stepsByPage: vi.fn().mockReturnValue(false),
      supportsLyrics: vi.fn().mockReturnValue(false),
      supportsNarrationTimeSkip: vi.fn().mockReturnValue(false),
      reapplyCurrentHighlight: vi.fn(),
      drawLoopRange: vi.fn(),
      kind: 'tts',
      terminated: false,
      isViewAttached: true,
      narrationActive: narrationState.active,
      narrationProblem: narrationState.problem,
      retryNarration: vi.fn().mockResolvedValue(false),
      ttsLang: 'en',
      state: 'idle',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    });
    ttsControllerInstances.push(this);
  }),
  ensureSharedAudioContext: vi.fn().mockResolvedValue(undefined),
}));

// jsdom reports every rect as zero, so the layout probe cannot answer here.
// What this suite covers is the follow loop; where the page break falls is
// covered by src/__tests__/utils/ttsPageFollow.test.ts.
vi.mock('@/utils/ttsPageFollow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/ttsPageFollow')>()),
  pageBreakFraction: vi.fn(() => null),
}));

vi.mock('@/services/tts/wordHighlight', () => ({
  rangeTextExcludingInert: vi.fn(() => 'a sentence long enough to straddle a page break'),
  getTextSubRange: vi.fn(() => null),
}));

vi.mock('@/libs/mediaSession', () => ({
  TauriMediaSession: class {},
  getMediaSession: vi.fn(() => null),
}));

const { narrationState } = vi.hoisted(() => ({
  narrationState: { active: false, problem: null as string | null },
}));

const { mockSessionManager } = vi.hoisted(() => ({
  mockSessionManager: {
    claim: vi.fn(),
    detach: vi.fn(),
    release: vi.fn(),
    adopt: vi.fn(),
    getSessionByHash: vi.fn((_hash: string) => null as unknown),
    getActiveSession: vi.fn(() => null as unknown),
    stopActive: vi.fn().mockResolvedValue(undefined),
    stopBook: vi.fn().mockResolvedValue(undefined),
    stopController: vi.fn(
      async (_bookHash: string, controller: { shutdown: () => Promise<void> }) =>
        controller.shutdown().catch(() => {}),
    ),
    setSleepTimer: vi.fn(),
    getSleepTimer: vi.fn(() => null),
    setStopAtChapterEnd: vi.fn(),
    getStopAtChapterEnd: vi.fn(() => false),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  },
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  getBookHashFromKey: (key: string) => key.split('-')[0]!,
  // Mirrors the real kind gate: only a TTS source is adoptable by the reader.
  asTTSController: (source: { kind?: string } | null | undefined) =>
    source && source.kind === 'tts' ? source : null,
  ttsSessionManager: mockSessionManager,
  TTS_STOP_AT_CHAPTER_END: -1,
}));

const mockDownloadManager = vi.hoisted(() => ({ restartBook: vi.fn() }));
vi.mock('@/services/tts/ttsDownloadManager', () => ({ ttsDownloadManager: mockDownloadManager }));

vi.mock('@/utils/ssml', async (importOriginal) => ({
  genSSMLRaw: vi.fn((s: string) => `<speak>${s}</speak>`),
  parseSSMLLang: (await importOriginal<typeof import('@/utils/ssml')>()).parseSSMLLang,
}));

const throttling = vi.hoisted(() => ({ real: false }));
vi.mock('@/utils/throttle', async (importOriginal) => {
  const { throttle } = await importOriginal<typeof import('@/utils/throttle')>();
  return {
    throttle: <T extends (...args: unknown[]) => void>(fn: T, delay: number) =>
      throttling.real ? throttle(fn, delay) : fn,
  };
});

vi.mock('@/utils/cfi', () => ({
  isCfiInLocation: () => false,
}));

vi.mock('@/utils/misc', () => ({
  getLocale: () => 'en',
  getUserLang: () => 'en',
  getOSPlatform: () => 'macos',
  stubTranslation: (key: string) => key,
}));

vi.mock('@/utils/ttsMetadata', () => ({
  buildTTSMediaMetadata: () => ({
    shouldUpdate: false,
    title: '',
    artist: '',
    album: '',
  }),
}));

vi.mock('@/utils/bridge', () => ({
  invokeUseBackgroundAudio: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/utils/ttsTime', () => ({
  estimateTTSTime: () => ({
    chapterRemainingSec: 0,
    bookRemainingSec: 0,
    finishAtTimestamp: 0,
  }),
}));

// Imports must come AFTER vi.mock calls so they pick up the mocked modules.
import { useTTSControl } from '@/app/reader/hooks/useTTSControl';
import { TTSController } from '@/services/tts';
import { ttsMediaBridge } from '@/services/tts/ttsMediaBridge';
import { eventDispatcher } from '@/utils/event';
import { pageBreakFraction } from '@/utils/ttsPageFollow';
import { getTextSubRange } from '@/services/tts/wordHighlight';
import { useReaderStore } from '@/store/readerStore';
import { useNotebookDocumentStore } from '@/store/notebookDocumentStore';
import NotebookEditor from '@/app/reader/components/notebook/NotebookEditor';
import AnnotationNoteEditor from '@/app/reader/components/annotator/AnnotationNoteEditor';

const getSetTTSEnabledMock = () =>
  (
    useReaderStore as unknown as {
      getState: () => { setTTSEnabled: ReturnType<typeof vi.fn> };
    }
  ).getState().setTTSEnabled;

const Harness = () => {
  useTTSControl({ bookKey: 'book-1' });
  return null;
};

let hookApi: ReturnType<typeof useTTSControl> | null = null;
const ApiHarness = () => {
  hookApi = useTTSControl({ bookKey: 'book-1' });
  return null;
};

const SectionIndexHarness = () => {
  const { ttsSectionIndex } = useTTSControl({ bookKey: 'book-1' });
  return <output data-testid='tts-section-index'>{ttsSectionIndex ?? 'none'}</output>;
};

describe('useTTSControl section cursor', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it('hydrates from the controller and follows section-change events', async () => {
    render(<SectionIndexHarness />);

    await act(async () => {
      const start = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await start;
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

    expect(screen.getByTestId('tts-section-index').textContent).toBe('0');

    const controller = ttsControllerInstances[0] as {
      addEventListener: { mock: { calls: [string, (event: Event) => void][] } };
    };
    const listener = controller.addEventListener.mock.calls.find(
      ([eventName]) => eventName === 'tts-section-change',
    )?.[1];
    if (!listener) throw new Error('tts-section-change listener was not registered');

    act(() => {
      listener(
        new CustomEvent('tts-section-change', {
          detail: { sectionIndex: 2 },
        }),
      );
    });

    expect(screen.getByTestId('tts-section-index').textContent).toBe('2');

    await act(async () => {
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

    expect(screen.getByTestId('tts-section-index').textContent).toBe('none');
  });
});

describe('useTTSControl concurrent tts-speak events', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it('creates only one TTSController when two tts-speak events fire back-to-back', async () => {
    render(<Harness />);

    await act(async () => {
      // Kick off both dispatches without awaiting — this models rapid clicks
      // where the second click arrives while the first is still inside its
      // initial awaits (initMediaSession / backgroundAudio / init()).
      const p1 = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      const p2 = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });

      // Let both invocations drain microtasks and reach their gated await.
      // Without the single-flight guard in handleTTSSpeak, both invocations
      // would construct a TTSController here and both would be queued in
      // pendingInitResolvers.
      for (let i = 0; i < 10; i++) await Promise.resolve();

      // The assertion that matters: exactly one controller was constructed.
      expect(ttsControllerInstances.length).toBe(1);
      expect(
        (
          ttsControllerInstances[0] as {
            setSkipInlineAnnotations: ReturnType<typeof vi.fn>;
          }
        ).setSkipInlineAnnotations,
      ).toHaveBeenCalledWith(false);
      expectRolesOf(ttsControllerInstances[0] as Pick<TTSController, 'getRoles'>);

      // Release any pending init() promises so the dispatch chain can unwind
      // cleanly (otherwise the act() would never settle).
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await Promise.all([p1, p2]);
    });
  });
});

describe('useTTSControl with embedded translations hidden', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockViewSettings.hideEmbeddedTranslation = true;
  });
  afterEach(() => {
    cleanup();
    mockViewSettings.hideEmbeddedTranslation = false;
  });

  // Hide Embedded Translation (#8535): Read Aloud skips what the page hides.
  it('tells the new controller to skip them', async () => {
    render(<Harness />);

    await act(async () => {
      const started = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();

      expect(ttsControllerInstances).toHaveLength(1);
      expect(
        (ttsControllerInstances[0] as { setSkipEmbeddedTranslation: ReturnType<typeof vi.fn> })
          .setSkipEmbeddedTranslation,
      ).toHaveBeenCalledWith(true);

      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await started;
    });
  });
});

describe('useTTSControl reading a PDF', () => {
  const savedBook = mockBookData.book;
  const savedContents = mockView.renderer.getContents;

  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    const doc = document.implementation.createHTMLDocument();
    doc.body.textContent = '这一页的摘要是中文，文章的其余部分是英文。'.repeat(10);
    mockView.renderer.getContents = () => [{ index: 0, doc }];
  });
  afterEach(() => {
    cleanup();
    mockBookData.book = savedBook;
    mockView.renderer.getContents = savedContents;
  });

  const startedLang = async (language?: string) => {
    mockBookData.book = { ...savedBook, format: 'PDF', metadata: { language } } as typeof savedBook;
    render(<Harness />);
    await act(async () => {
      const started = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await started;
    });
    return (ttsControllerInstances[0] as { setLang: ReturnType<typeof vi.fn> }).setLang.mock
      .calls[0]![0];
  };

  it('reads in the language of the page', async () => {
    expect(await startedLang()).toBe('zh');
  });

  it('knows the language before it splits the page into sentences', async () => {
    mockView.tts.start.mockClear();
    await startedLang();
    const { setLang } = ttsControllerInstances[0] as { setLang: ReturnType<typeof vi.fn> };
    expect(setLang).toHaveBeenCalledTimes(1);
    expect(setLang.mock.invocationCallOrder[0]).toBeLessThan(
      mockView.tts.start.mock.invocationCallOrder[0]!,
    );
  });

  it('reads in the language set in Book Details, English included', async () => {
    expect(await startedLang('en')).toBe('en');
  });

  it('keeps that language when it starts on a sentence in another script', async () => {
    mockView.tts.start.mockReturnValueOnce(
      '<speak xml:lang="en"><mark name="0"/>这一页的摘要是中文。</speak>',
    );
    expect(await startedLang('en')).toBe('en');
  });
});

describe('useTTSControl changing the voice', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockDownloadManager.restartBook.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('restarts the book download with the new voice (audio is cached per voice)', async () => {
    render(<ApiHarness />);
    await act(async () => {
      const started = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await started;
    });
    await act(async () => {
      await hookApi!.handleSetVoice('edge:en-US-AvaNeural', 'en');
    });
    expect(mockDownloadManager.restartBook).toHaveBeenCalledWith('book');
  });

  it('reads on with the new voice when asked to, though reading is stopped', async () => {
    render(<ApiHarness />);
    await act(async () => {
      const started = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await started;
    });
    const controller = ttsControllerInstances.at(-1) as {
      state: string;
      suspension: object | null;
      start: ReturnType<typeof vi.fn>;
      setVoice: ReturnType<typeof vi.fn>;
    };
    // A voice preview stopped reading.
    controller.state = 'stop-paused';
    controller.suspension = {};
    controller.start.mockClear();
    await act(async () => {
      await hookApi!.handleSetVoice('edge:en-US-GuyNeural', 'en', true);
    });
    expect(controller.setVoice).toHaveBeenCalledWith('edge:en-US-GuyNeural', 'en');
    await waitFor(() => expect(controller.start).toHaveBeenCalled());
  });

  describe('in Settings', () => {
    const pickInSettings = async ({
      engine = 'custom-tts',
      lang = 'en',
      voiceId = 'svc:nova',
      ...session
    }: Record<string, unknown> = {}) => {
      render(<ApiHarness />);
      await act(async () => {
        const started = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
        for (let i = 0; i < 10; i++) await Promise.resolve();
        while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
        await started;
      });
      const controller = ttsControllerInstances.at(-1) as {
        state: string;
        suspension: object | null;
        start: ReturnType<typeof vi.fn>;
        setVoice: ReturnType<typeof vi.fn>;
        getVoices: ReturnType<typeof vi.fn>;
      };
      Object.assign(controller, { state: 'playing', ...session });
      controller.getVoices.mockResolvedValue([
        {
          id: 'custom',
          name: 'Custom',
          engine: 'custom-tts',
          voices: [{ id: 'svc:nova', name: 'Nova', lang: 'mul' }],
        },
      ]);
      controller.start.mockClear();
      await act(async () => {
        await eventDispatcher.dispatch('tts-default-voice', { engine, lang, voiceId });
      });
      return controller;
    };

    it('reads on with the voice picked for the language being read', async () => {
      const controller = await pickInSettings({ lang: 'en-US' });
      expect(controller.setVoice.mock.calls).toEqual([['svc:nova', 'mul', 'custom-tts']]);
      await waitFor(() => expect(controller.start).toHaveBeenCalledOnce());
    });

    it('stays paused, and Play reads with the voice picked', async () => {
      const controller = await pickInSettings({ state: 'paused' });
      expect(controller.setVoice.mock.calls).toEqual([['svc:nova', 'mul', 'custom-tts']]);
      expect(controller.start).not.toHaveBeenCalled();
    });

    // 'setvoice-paused': an earlier pick was still on its way when the preview started.
    it.each(['stop-paused', 'setvoice-paused'])('reads on after a preview (%s)', async (state) => {
      const controller = await pickInSettings({ state, suspension: {} });
      expect(controller.setVoice.mock.calls).toEqual([['svc:nova', 'mul', 'custom-tts']]);
      await waitFor(() => expect(controller.start).toHaveBeenCalledOnce());
    });

    it.each([
      ['while reading', null],
      ['after another preview', {}],
    ])('does not read over a preview started while a pick made %s was on its way', async (_, suspension) => {
      const controller = await pickInSettings({ lang: 'fr', suspension });
      let answer = (_groups: unknown) => {};
      controller.getVoices.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await act(async () => {
        const picked = eventDispatcher.dispatch('tts-default-voice', {
          engine: 'custom-tts',
          lang: 'en',
          voiceId: 'svc:nova',
        });
        Object.assign(controller, { state: 'stop-paused', suspension: {} });
        answer([{ engine: 'custom-tts', voices: [{ id: 'svc:nova', name: 'Nova', lang: 'mul' }] }]);
        await picked;
      });
      expect(controller.setVoice.mock.calls).toEqual([['svc:nova', 'mul', 'custom-tts']]);
      expect(controller.start).not.toHaveBeenCalled();
    });

    it('stays paused when the reader paused it while the pick waited', async () => {
      throttling.real = true;
      const controller = await pickInSettings();
      await waitFor(() => expect(controller.start).toHaveBeenCalledOnce());
      vi.useFakeTimers();
      try {
        Object.assign(controller, { state: 'stop-paused', suspension: {} });
        await act(async () => {
          await eventDispatcher.dispatch('tts-default-voice', {
            engine: 'custom-tts',
            lang: 'en',
            voiceId: 'svc:nova',
          });
        });
        expect(controller.setVoice, 'the second pick waits').toHaveBeenCalledOnce();
        Object.assign(controller, { state: 'paused', suspension: null });
        await vi.advanceTimersByTimeAsync(3000);
        expect(controller.setVoice).toHaveBeenCalledTimes(2);
        expect(controller.start, 'only by the first pick').toHaveBeenCalledOnce();
      } finally {
        throttling.real = false;
        vi.useRealTimers();
      }
    });

    it.each([
      'Settings',
      'the player',
    ])('does not read over a preview started while a pick in %s waited', async (place) => {
      throttling.real = true;
      const controller = await pickInSettings();
      await waitFor(() => expect(controller.start).toHaveBeenCalledOnce());
      vi.useFakeTimers();
      try {
        Object.assign(controller, { state: 'stop-paused', suspension: {} });
        await act(async () => {
          if (place === 'Settings') {
            await eventDispatcher.dispatch('tts-default-voice', {
              engine: 'custom-tts',
              lang: 'en',
              voiceId: 'svc:nova',
            });
          } else {
            await hookApi!.handleSetVoice('en-US-AvaNeural', 'en', true);
          }
        });
        controller.suspension = {};
        await vi.advanceTimersByTimeAsync(3000);
        expect(controller.setVoice).toHaveBeenCalledTimes(2);
        expect(controller.start, 'only by the first pick').toHaveBeenCalledOnce();
      } finally {
        throttling.real = false;
        vi.useRealTimers();
      }
    });

    it('gives way to a voice picked in the player before its own was looked up', async () => {
      const controller = await pickInSettings({ lang: 'fr' });
      let answer = (_groups: unknown) => {};
      controller.getVoices.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await act(async () => {
        const picked = eventDispatcher.dispatch('tts-default-voice', {
          engine: 'custom-tts',
          lang: 'en',
          voiceId: 'svc:nova',
        });
        await hookApi!.handleSetVoice('en-US-AvaNeural', 'en');
        answer([{ engine: 'custom-tts', voices: [{ id: 'svc:nova', name: 'Nova', lang: 'mul' }] }]);
        await picked;
      });
      expect(controller.setVoice.mock.calls).toEqual([['en-US-AvaNeural', 'en']]);
    });

    it("keeps reading as it was for another language's voice", async () => {
      const controller = await pickInSettings({ lang: 'fr' });
      expect(controller.setVoice).not.toHaveBeenCalled();
    });

    it('reads on with a Tagalog voice in a part marked as Filipino', async () => {
      const controller = await pickInSettings({ lang: 'tl', ttsLang: 'fil-PH' });
      expect(controller.setVoice.mock.calls).toEqual([['svc:nova', 'mul', 'custom-tts']]);
    });

    it('goes by the language of the translation when only that is read', async () => {
      const controller = await pickInSettings({ ttsTargetLang: 'fr' });
      expect(controller.setVoice).not.toHaveBeenCalled();
      await act(async () => {
        await eventDispatcher.dispatch('tts-default-voice', {
          engine: 'custom-tts',
          lang: 'fr',
          voiceId: 'svc:nova',
        });
      });
      expect(controller.setVoice.mock.calls).toEqual([['svc:nova', 'mul', 'custom-tts']]);
    });

    it("keeps the book's own narration", async () => {
      const controller = await pickInSettings({ narrationActive: true });
      expect(controller.setVoice).not.toHaveBeenCalled();
    });

    // An engine that started too late for this session can still list its voices.
    it('keeps reading as it was for a voice of an engine the session started without', async () => {
      const controller = await pickInSettings({ hasEngine: (name: string) => name === 'edge-tts' });
      expect(controller.setVoice).not.toHaveBeenCalled();
    });

    // Apple's voices have the same ids in both engines.
    it('takes the voice from the engine it was picked from', async () => {
      const controller = await pickInSettings({ lang: 'fr' });
      const samantha = { id: 'com.apple.Samantha', name: 'Samantha', lang: 'en-US' };
      controller.getVoices.mockResolvedValue([
        { id: 'system', name: 'System', engine: 'native-tts', voices: [samantha] },
        { id: 'web', name: 'Web TTS', engine: 'web-speech', voices: [samantha] },
      ]);
      await act(async () => {
        await eventDispatcher.dispatch('tts-default-voice', {
          engine: 'web-speech',
          lang: 'en',
          voiceId: samantha.id,
        });
      });
      expect(controller.setVoice.mock.calls).toEqual([[samantha.id, 'en-US', 'web-speech']]);
    });

    // A service added while reading: the session learns of it when it next starts.
    it('keeps reading as it was for a voice the session does not have', async () => {
      const controller = await pickInSettings({ voiceId: 'added:later' });
      expect(controller.setVoice).not.toHaveBeenCalled();
    });
  });

  it('plays the silent audio inside the tap, before stopping to switch voices', async () => {
    render(<ApiHarness />);
    await act(async () => {
      const started = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await started;
    });
    const controller = ttsControllerInstances.at(-1) as {
      state: string;
      stop: ReturnType<typeof vi.fn>;
      unblockSilentAudio: ReturnType<typeof vi.fn>;
    };
    controller.state = 'playing';
    const calls: string[] = [];
    controller.unblockSilentAudio.mockImplementation(() => calls.push('unblock'));
    controller.stop.mockImplementation(async () => {
      calls.push('stop');
    });
    // What runs before the first await is what runs inside the tap.
    let beforeAwait: string[] = [];
    await act(async () => {
      const switching = hookApi!.handleSetVoice('edge:en-US-AvaNeural', 'en');
      beforeAwait = [...calls];
      await switching;
    });
    expect(beforeAwait, 'the silent audio plays before the switch leaves the tap').toEqual([
      'unblock',
      'stop',
    ]);
  });
});

describe('useTTSControl a start that fails', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it('closes the player sheet it may have opened early', async () => {
    const onRequestHidePanel = vi.fn();
    const FailingHarness = () => {
      useTTSControl({ bookKey: 'book-1', onRequestHidePanel });
      return null;
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<FailingHarness />);
    await act(async () => {
      const started = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      (
        ttsControllerInstances[0] as { initViewTTS: ReturnType<typeof vi.fn> }
      ).initViewTTS.mockRejectedValueOnce(new Error('no text on this page'));
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await started;
    });
    expect(onRequestHidePanel).toHaveBeenCalled();
  });
});

describe('useTTSControl stopping while a start is still initializing', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it('turning read aloud off cancels the start, and turning it on again works', async () => {
    render(<Harness />);
    await act(async () => {
      const first = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(ttsControllerInstances).toHaveLength(1);

      // The engines are slow to initialize; the user turns read aloud off.
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      // ...and on again, without a reload.
      const second = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(ttsControllerInstances).toHaveLength(2);

      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await Promise.all([first, second]);
    });
    const [stale, live] = ttsControllerInstances as Array<{
      initViewTTS: ReturnType<typeof vi.fn>;
      speak: ReturnType<typeof vi.fn>;
      shutdown: ReturnType<typeof vi.fn>;
    }>;
    // The cancelled start never touches the view or speaks over the new session.
    expect(stale!.initViewTTS).not.toHaveBeenCalled();
    expect(stale!.speak).not.toHaveBeenCalled();
    expect(stale!.shutdown).toHaveBeenCalled();
    expect(live!.speak).toHaveBeenCalled();
  });
});

describe('useTTSControl pausing while a start is still initializing', () => {
  type Controller = Record<'speak' | 'pause' | 'resume' | 'start', ReturnType<typeof vi.fn>> & {
    state: string;
  };
  const states: string[] = [];
  const onState = (event: CustomEvent) => void states.push(event.detail.state);

  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    states.length = 0;
    eventDispatcher.on('tts-playback-state', onState);
  });

  afterEach(() => {
    eventDispatcher.off('tts-playback-state', onState);
    cleanup();
  });

  const begin = async () => {
    render(<ApiHarness />);
    let start: Promise<unknown>;
    await act(async () => {
      start = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    const controller = ttsControllerInstances[0] as Controller;
    controller.state = 'stopped';
    const voicesReady = () =>
      act(async () => {
        while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
        await start;
      });
    // What the controller asks when it takes the text over.
    const takesOverPaused = () => controller.speak.mock.calls[0]![3]() as boolean;
    return { controller, voicesReady, takesOverPaused };
  };
  const shown = () => [hookApi!.isPlaying, hookApi!.isPaused];

  it('keeps showing as playing while the start sets the speed', async () => {
    const { controller, voicesReady, takesOverPaused } = await begin();
    await voicesReady();
    const listeners = (
      controller as unknown as {
        addEventListener: { mock: { calls: [string, (event: Event) => void][] } };
      }
    ).addEventListener.mock.calls.filter(([name]) => name === 'tts-state-change');
    const report = (state: string) =>
      act(() => {
        for (const [, listener] of listeners) {
          listener(new CustomEvent('tts-state-change', { detail: { state } }));
        }
      });
    // setRate() on a controller that is not playing yet.
    report('setrate-paused');
    expect(shown()).toEqual([true, false]);

    takesOverPaused();
    report('paused');
    expect(shown()).toEqual([false, true]);
  });

  describe.each([
    ['the button', () => act(() => hookApi!.handleTogglePlay())],
    [
      'the shortcut',
      () =>
        act(async () => {
          await eventDispatcher.dispatch('tts-toggle-play', { bookKey: 'book-1' });
        }),
    ],
  ])('with %s', (_, toggle) => {
    it('stays paused once the voices are ready', async () => {
      const { controller, voicesReady, takesOverPaused } = await begin();
      await toggle();
      await voicesReady();
      expect(shown()).toEqual([false, true]);
      expect(states).toEqual(['paused']);
      expect(controller.start).not.toHaveBeenCalled();
      expect(takesOverPaused()).toBe(true);

      // From here on it is the controller's.
      controller.state = 'paused';
      await toggle();
      expect(controller.resume).toHaveBeenCalledTimes(1);
      expect(shown()).toEqual([true, false]);
    });

    it('reads on by itself after Play took the pause back', async () => {
      const { controller, voicesReady, takesOverPaused } = await begin();
      await toggle();
      await toggle();
      await voicesReady();
      expect(shown()).toEqual([true, false]);
      expect(takesOverPaused()).toBe(false);
      // Nothing sounded yet: a late answer to a pause could stop the reading.
      for (const act of ['pause', 'resume', 'start'] as const) {
        expect(controller[act]).not.toHaveBeenCalled();
      }
    });

    it('goes by the last tap until the controller takes over', async () => {
      const { voicesReady, takesOverPaused } = await begin();
      await toggle();
      await voicesReady();
      await toggle();
      expect(shown()).toEqual([true, false]);
      expect(takesOverPaused()).toBe(false);
    });
  });
});

// Reading a selection aloud has to mean different things for the two kinds of
// engine: a synthesizer can render the selected words, a recording only has the
// clips the publisher timed. Handing raw text to the narration client ended the
// utterance at once, which fired the one-shot callback and killed the session —
// the button appeared to play for a moment and stop.
describe('useTTSControl reading a selection aloud', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    narrationState.active = false;
    mockView.tts.from.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  const speakSelection = async () => {
    render(<Harness />);
    const range = new Range();
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1', range, oneTime: true });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    const controller = ttsControllerInstances[0] as unknown as {
      speak: ReturnType<typeof vi.fn>;
      startFromRange: ReturnType<typeof vi.fn>;
    };
    return { range, controller };
  };

  it('starts the recording at the selection when the book is narrated', async () => {
    narrationState.active = true;

    const { range, controller } = await speakSelection();

    expect(controller.startFromRange).toHaveBeenCalledWith(range, mockProgress.index);
    // Not a one-shot: the session goes on from that passage rather than being
    // stopped by the one-time callback as soon as the first clip ends.
    expect(controller.speak).toHaveBeenCalledWith(
      expect.anything(),
      false,
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('synthesizes the selected text when the book is not narrated', async () => {
    const { controller } = await speakSelection();

    expect(mockView.tts.from).not.toHaveBeenCalled();
    expect(controller.speak).toHaveBeenCalledWith(
      expect.anything(),
      true,
      expect.any(Function),
      expect.any(Function),
    );
  });
});

// Following the voice onto the next page moves the view past the *start* of the
// sentence being read, which is what ttsLocation records. Judged on that alone
// the reader looks like they navigated away, so the back-to-position prompt
// appeared on every page turn — while they were in fact looking at the words
// being spoken. isCfiInLocation is mocked false throughout this suite, so these
// two tests turn entirely on whether the sentence is still on screen.
describe('useTTSControl back-to-position prompt', () => {
  const BannerHarness = () => {
    const tts = useTTSControl({ bookKey: 'book-1' });
    return <div data-testid='banner'>{String(tts.showBackToCurrentTTSLocation)}</div>;
  };

  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockViewSettings.ttsLocation = 'epubcfi(/6/4!/4/2)';
  });

  afterEach(() => {
    cleanup();
    mockViewSettings.ttsLocation = null;
  });

  const startSessionThenRelocate = async (sentenceOnScreen: boolean, ttsSectionIndex = 0) => {
    const view = render(<BannerHarness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    const controller = ttsControllerInstances[0] as unknown as {
      isSoundingSentenceOnScreen: ReturnType<typeof vi.fn>;
      getSectionIndex: ReturnType<typeof vi.fn>;
    };
    controller.isSoundingSentenceOnScreen.mockReturnValue(sentenceOnScreen);
    controller.getSectionIndex.mockReturnValue(ttsSectionIndex);

    // Past the suppression window that hides the prompt right after a section
    // change, so this asserts the on-screen test rather than that grace period.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 5000);
    try {
      // A page turn republishes the location as a new object; the re-render is
      // what a store update would do, and is what re-runs the location effect.
      await act(async () => {
        mockProgress = { ...mockProgress, location: { start: { cfi: 'a' }, end: { cfi: 'b' } } };
        view.rerender(<BannerHarness />);
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });
    } finally {
      vi.useRealTimers();
    }
    return screen.getByTestId('banner').textContent;
  };

  it('stays hidden when the sentence being read is still on the page', async () => {
    expect(await startSessionThenRelocate(true)).toBe('false');
  });

  it('appears when the reader has paged away from the sentence entirely', async () => {
    expect(await startSessionThenRelocate(false)).toBe('true');
  });

  // Scrolled back into the chapter before the one being read, the voice can
  // still show below it, or read as shown when measured against the wrong
  // chapter. Following from there turns back to the voice's chapter at once,
  // undoing the scroll (#8310).
  describe('in a scrolled book', () => {
    beforeEach(() => {
      mockView.renderer.scrolled = true;
    });

    afterEach(() => {
      mockView.renderer.scrolled = false;
    });

    it('appears while the reader is in another chapter, though the voice shows', async () => {
      expect(await startSessionThenRelocate(true, 1)).toBe('true');
    });

    it('stays hidden while the voice shows in the chapter the reader is in', async () => {
      expect(await startSessionThenRelocate(true, 0)).toBe('false');
    });
  });

  it('returns to the live narration position instead of a stale saved mark', async () => {
    const BackHarness = () => {
      const tts = useTTSControl({ bookKey: 'book-1' });
      return <button onClick={tts.handleBackToCurrentTTSLocation}>Back</button>;
    };
    render(<BackHarness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    const controller = ttsControllerInstances[0] as unknown as {
      getCurrentPlaybackCfi: ReturnType<typeof vi.fn>;
    };
    controller.getCurrentPlaybackCfi.mockReturnValue('live-narration-cfi');

    fireEvent.click(screen.getByText('Back'));

    expect(mockView.resolveNavigation).toHaveBeenLastCalledWith('live-narration-cfi');
  });
});

describe('useTTSControl tts-sync-request (mode-entry replay)', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  const startSession = async () => {
    render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    return ttsControllerInstances[0] as { redispatchPosition: ReturnType<typeof vi.fn> };
  };

  it('replays the current position then the playback state when a session exists', async () => {
    const controller = await startSession();
    const order: string[] = [];
    controller.redispatchPosition.mockImplementation(() => order.push('position'));
    const stateListener = (e: Event) => {
      order.push(`state:${(e as CustomEvent).detail.state}`);
    };
    eventDispatcher.on('tts-playback-state', stateListener);

    await act(async () => {
      await eventDispatcher.dispatch('tts-sync-request', { bookKey: 'book-1' });
    });

    eventDispatcher.off('tts-playback-state', stateListener);
    // Position-before-state is required so RSVP's 'paused' handler (which drops
    // following) can't discard the replayed position.
    expect(order).toEqual(['position', 'state:playing']);
  });

  it('ignores a sync request for a different book', async () => {
    const controller = await startSession();
    controller.redispatchPosition.mockClear();

    await act(async () => {
      await eventDispatcher.dispatch('tts-sync-request', { bookKey: 'other-book' });
    });

    expect(controller.redispatchPosition).not.toHaveBeenCalled();
  });

  it('is a no-op once the session has stopped', async () => {
    const controller = await startSession();
    await act(async () => {
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    controller.redispatchPosition.mockClear();

    await act(async () => {
      await eventDispatcher.dispatch('tts-sync-request', { bookKey: 'book-1' });
    });

    expect(controller.redispatchPosition).not.toHaveBeenCalled();
  });
});

describe('useTTSControl handleStop resilience (#4676)', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  const startSession = async () => {
    render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    return ttsControllerInstances[0] as { shutdown: ReturnType<typeof vi.fn> };
  };

  it('disables TTS even when controller.shutdown rejects', async () => {
    // Regression: a native teardown that throws (observed with iOS system TTS)
    // must not skip the state resets that turn the TTS icon off.
    const controller = await startSession();
    const setTTSEnabled = getSetTTSEnabledMock();
    setTTSEnabled.mockClear();
    controller.shutdown.mockRejectedValueOnce(new Error('native teardown failed'));

    await act(async () => {
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

    expect(setTTSEnabled).toHaveBeenCalledWith('book-1', false);
  });

  it('keeps an awaited tts-stop dispatch pending until controller shutdown finishes', async () => {
    const controller = await startSession();
    let finishShutdown!: () => void;
    const teardown = new Promise<void>((resolve) => {
      finishShutdown = resolve;
    });
    controller.shutdown.mockReturnValueOnce(teardown);
    mockSessionManager.stopBook.mockReturnValueOnce(teardown);

    let firstStopped = false;
    let secondStopped = false;
    const firstStop = eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' }).then(() => {
      firstStopped = true;
    });
    const secondStop = eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' }).then(() => {
      secondStopped = true;
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(firstStopped).toBe(false);
    expect(secondStopped).toBe(false);
    expect(mockSessionManager.stopBook).toHaveBeenCalledWith('book', 'user');
    finishShutdown();
    await Promise.all([firstStop, secondStop]);
    expect(firstStopped).toBe(true);
    expect(secondStopped).toBe(true);
  });

  it('disables TTS even when controller.shutdown never resolves', async () => {
    // The state resets must run before (not after) the teardown await, so a
    // hung native teardown can never leave the TTS icon stuck on.
    const controller = await startSession();
    const setTTSEnabled = getSetTTSEnabledMock();
    setTTSEnabled.mockClear();
    controller.shutdown.mockReturnValueOnce(new Promise<void>(() => {}));

    await act(async () => {
      // Do not await the dispatch: handleStop intentionally never settles here.
      eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

    expect(setTTSEnabled).toHaveBeenCalledWith('book-1', false);
  });

  it('tears down the media session even when controller.shutdown never resolves', async () => {
    // Regression for the lock-screen Now Playing lingering with iOS system TTS:
    // the media-session teardown must not be gated behind the controller's own
    // shutdown, which can stall. The media session is owned by ttsMediaBridge
    // now; the teardown is its unbind().
    const unbindSpy = vi.spyOn(ttsMediaBridge, 'unbind');
    const controller = await startSession();
    unbindSpy.mockClear();
    controller.shutdown.mockReturnValueOnce(new Promise<void>(() => {}));

    await act(async () => {
      eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

    expect(unbindSpy).toHaveBeenCalled();
    unbindSpy.mockRestore();
  });
});

// A PDF page drawn again in place (a resize, rotation or zoom) gets a new
// overlayer with no relocate, which left Read Aloud's highlight off the page
// until the next sentence (#8582).
describe('useTTSControl when a page gets a new overlayer', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  const startSession = async () => {
    render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    return ttsControllerInstances[0] as {
      reapplyCurrentHighlight: ReturnType<typeof vi.fn>;
      drawLoopRange: ReturnType<typeof vi.fn>;
    };
  };

  // foliate emits create-overlay before the renderer holds the new overlayer,
  // and attaches it right after.
  const replaceOverlayer = async (onAttach: () => void) => {
    await act(async () => {
      viewEvents.dispatchEvent(new CustomEvent('create-overlay', { detail: { index: 0 } }));
      onAttach();
      for (let i = 0; i < 3; i++) await Promise.resolve();
    });
  };

  it('redraws the A-B tint and the spoken highlight on the attached overlayer', async () => {
    const controller = await startSession();
    let attached = false;
    const drawn: string[] = [];
    controller.drawLoopRange.mockImplementation(() => drawn.push(`loop, attached: ${attached}`));
    controller.reapplyCurrentHighlight.mockImplementation(() =>
      drawn.push(`highlight, attached: ${attached}`),
    );

    await replaceOverlayer(() => {
      attached = true;
    });

    expect(drawn).toEqual(['loop, attached: true', 'highlight, attached: true']);
  });

  it('draws nothing once Read Aloud has stopped', async () => {
    const controller = await startSession();
    await act(async () => {
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    controller.drawLoopRange.mockClear();
    controller.reapplyCurrentHighlight.mockClear();

    await replaceOverlayer(() => {});

    expect(controller.drawLoopRange).not.toHaveBeenCalled();
    expect(controller.reapplyCurrentHighlight).not.toHaveBeenCalled();
  });
});

describe('useTTSControl handleHighlightMark cross-section navigation', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockView.renderer.scrollToAnchor.mockClear();
    mockView.renderer.goTo.mockClear();
    mockView.goTo.mockClear();
    mockView.resolveCFI.mockReset();
    // Reset renderer state a test may override (a throwing assertion can skip
    // an inline restore, leaking into later tests).
    mockView.renderer.getContents = () => [{ index: 0, doc: document as unknown as Document }];
    mockView.renderer.primaryIndex = 0;
    mockView.renderer.scrolled = false;
    mockProgress.range = null;
    mockViewSettings.ttsLocation = null;
    vi.mocked(pageBreakFraction).mockReturnValue(null);
    // jsdom lays nothing out: give every range the box rendered text has.
    Range.prototype.getClientRects = () => [VISIBLE_RECT] as unknown as DOMRectList;
  });

  afterEach(() => {
    cleanup();
    delete (Range.prototype as Partial<Range>).getClientRects;
  });

  const VISIBLE_RECT = { x: 40, y: 120, width: 300, height: 24 } as DOMRect;
  // Text the book hides but still reads aloud (#7153): a display:none long
  // description has no box, screen-reader text sits off the left edge.
  const unrenderedRange = (rects: Partial<DOMRect>[]) => {
    const range = new Range();
    range.getClientRects = () => rects as unknown as DOMRectList;
    return range;
  };

  const setupAndCaptureHighlightHandler = async (
    eventName: 'tts-highlight-mark' | 'tts-highlight-word' = 'tts-highlight-mark',
    ui: ReactElement = <Harness />,
  ) => {
    render(ui);

    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });

    // Let the listener-registration useEffect run.
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

    const controller = ttsControllerInstances[0] as {
      addEventListener: { mock: { calls: [string, (e: Event) => void][] } };
    };
    const calls = controller.addEventListener.mock.calls;
    const entry = calls.find(([name]) => name === eventName);
    if (!entry) throw new Error(`${eventName} listener was not registered`);
    return entry[1];
  };

  it('navigates to the cfi via view.goTo when TTS crosses into a new section', async () => {
    const handler = await setupAndCaptureHighlightHandler();

    // primaryIndex is 0 (current view section). Make the TTS cfi resolve to section 1.
    mockView.resolveCFI.mockReturnValue({ index: 1, anchor: () => new Range() });

    await act(async () => {
      handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/8!/4/2)' } }));
    });

    expect(mockView.goTo).toHaveBeenCalledWith('epubcfi(/6/8!/4/2)');
    expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
  });

  // The position moves on every sentence; a new view state for it re-renders
  // the whole reader, holding up the frames the view glides in.
  it("saves the sentence's position without replacing the view settings", async () => {
    const handler = await setupAndCaptureHighlightHandler();
    const { setViewSettings, setTTSLocation } = useReaderStore.getState() as unknown as Record<
      'setViewSettings' | 'setTTSLocation',
      ReturnType<typeof vi.fn>
    >;
    setViewSettings.mockClear();
    setTTSLocation.mockClear();
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });

    await act(async () => {
      handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
    });

    expect(setViewSettings).not.toHaveBeenCalled();
    expect(setTTSLocation).toHaveBeenCalledWith('book-1', 'epubcfi(/6/4!/4/2)');
  });

  it('keeps in-section behaviour: scrolls via renderer without navigating', async () => {
    const handler = await setupAndCaptureHighlightHandler();

    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });

    await act(async () => {
      handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
    });

    expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledTimes(1);
    expect(mockView.goTo).not.toHaveBeenCalled();
  });

  // A sentence laid out across a page break: its mark fires once, on the page it
  // starts on, and a phrase-timed recording reports no words in between. Without
  // following the audio clock the reader is left on the first page while the
  // voice reads the tail rendered on the next one.
  it('turns the page when the voice reads past the visible part of a sentence', async () => {
    vi.useFakeTimers();
    try {
      const handler = await setupAndCaptureHighlightHandler();
      const controller = ttsControllerInstances[0] as unknown as {
        getSentenceProgress: ReturnType<typeof vi.fn>;
        state: string;
      };
      controller.state = 'playing';

      // Three quarters of the sentence is readable on this page; the tail is
      // laid out past its edge.
      vi.mocked(pageBreakFraction).mockReturnValue(0.75);
      mockView.renderer.end = 528;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });
      controller.getSentenceProgress.mockReturnValue(0);

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      // Still reading the visible part.
      controller.getSentenceProgress.mockReturnValue(0.5);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(mockView.renderer.next).not.toHaveBeenCalled();

      // Past it: the page must follow.
      controller.getSentenceProgress.mockReturnValue(0.8);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(mockView.renderer.next).toHaveBeenCalled();
    } finally {
      mockView.renderer.end = 0;
      mockView.renderer.next = vi.fn();
      vi.useRealTimers();
    }
  });

  it('does not follow a sentence that fits on the page', async () => {
    vi.useFakeTimers();
    try {
      const handler = await setupAndCaptureHighlightHandler();
      const controller = ttsControllerInstances[0] as unknown as {
        getSentenceProgress: ReturnType<typeof vi.fn>;
        state: string;
      };
      controller.state = 'playing';
      controller.getSentenceProgress.mockReturnValue(0.99);
      // The whole sentence fits: no break to follow.
      vi.mocked(pageBreakFraction).mockReturnValue(null);
      mockView.renderer.end = 528;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(mockView.renderer.next).not.toHaveBeenCalled();
    } finally {
      mockView.renderer.end = 0;
      mockView.renderer.next = vi.fn();
      vi.useRealTimers();
    }
  });

  // A right-to-left book is laid out from the section's right edge: the page
  // being read is at the right (#8685). Sizes are from an Arabic book on dev-web.
  it('turns a right-to-left page only when the voice reaches its edge', async () => {
    vi.useFakeTimers();
    const { pageBreakFraction: measureBreak } =
      await vi.importActual<typeof import('@/utils/ttsPageFollow')>('@/utils/ttsPageFollow');
    const docElement = document.documentElement;
    const text = document.body.appendChild(document.createTextNode('sentence'));
    try {
      const handler = await setupAndCaptureHighlightHandler();
      const controller = ttsControllerInstances[0] as unknown as {
        getSentenceProgress: ReturnType<typeof vi.fn>;
        state: string;
      };
      controller.state = 'playing';

      mockView.renderer.sideProp = 'width';
      mockView.renderer.end = 1006;
      mockView.renderer.getAttribute.mockImplementation((name: string) =>
        name === 'dir' ? 'rtl' : null,
      );
      docElement.getBoundingClientRect = () => ({ right: 4527 }) as DOMRect;
      // Each character 8px left of the one before it, from 819px into the page:
      // the 25th character of 47 is the first laid out past its left edge.
      vi.mocked(getTextSubRange).mockImplementation(
        (_range, offset) =>
          ({
            getBoundingClientRect: () =>
              ({
                x: 3700 - offset * 8,
                y: 40,
                width: 8,
                height: 16,
                right: 3708 - offset * 8,
              }) as DOMRect,
          }) as Range,
      );
      vi.mocked(pageBreakFraction).mockImplementation(measureBreak);
      const sentence = new Range();
      sentence.setStart(text, 0);
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => sentence });

      controller.getSentenceProgress.mockReturnValue(0.4);
      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(mockView.renderer.next).not.toHaveBeenCalled();

      controller.getSentenceProgress.mockReturnValue(0.6);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(mockView.renderer.next).toHaveBeenCalled();
    } finally {
      text.remove();
      delete (docElement as Partial<HTMLElement>).getBoundingClientRect;
      vi.mocked(getTextSubRange).mockImplementation(() => null);
      mockView.renderer.getAttribute.mockReturnValue(null);
      mockView.renderer.sideProp = 'height';
      mockView.renderer.end = 0;
      mockView.renderer.next = vi.fn();
      vi.useRealTimers();
    }
  });

  it('does not follow when the engine reports no clock', async () => {
    vi.useFakeTimers();
    try {
      const handler = await setupAndCaptureHighlightHandler();
      const controller = ttsControllerInstances[0] as unknown as {
        getSentenceProgress: ReturnType<typeof vi.fn>;
        state: string;
      };
      controller.state = 'playing';
      controller.getSentenceProgress.mockReturnValue(null);
      vi.mocked(pageBreakFraction).mockReturnValue(0.1);
      mockView.renderer.end = 528;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(mockView.renderer.next).not.toHaveBeenCalled();
    } finally {
      mockView.renderer.end = 0;
      mockView.renderer.next = vi.fn();
      vi.useRealTimers();
    }
  });

  it('does not throw when the renderer has no loaded contents (READEST-19)', async () => {
    const handler = await setupAndCaptureHighlightHandler();
    // getContents() can be empty mid-relocate (section still loading / view
    // torn down); the mark handler must not destructure `doc` off undefined.
    mockView.renderer.getContents = () => [];
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });

    expect(() => {
      handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
    }).not.toThrow();
  });

  it('holds the page for a sentence the book hides (#7153)', async () => {
    const handler = await setupAndCaptureHighlightHandler();
    for (const rects of [[], [{ x: -10000, y: 300, width: 1, height: 1 }]]) {
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => unrenderedRange(rects) });
      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/8)' } }));
      });
    }
    // foliate settles an anchor with no box on the section start.
    expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    expect(mockViewSettings.ttsLocation).toBe('epubcfi(/6/4!/4/8)');

    // The next shown sentence is followed again.
    const shown = new Range();
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => shown });
    await act(async () => {
      handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/10)' } }));
    });
    expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledWith(shown);
  });

  it('holds the scrolled view for a sentence the book hides (#7153)', async () => {
    const handler = await setupAndCaptureHighlightHandler();
    mockView.renderer.scrolled = true;
    const range = unrenderedRange([]);
    range.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect;
    mockView.renderer.start = 800;
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => range });
    try {
      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/8)' } }));
      });
      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    } finally {
      mockView.renderer.start = 0;
    }
  });

  it('holds the page for a spoken word the book hides (#7153)', async () => {
    const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
    const wordRange = unrenderedRange([]);
    wordRange.compareBoundaryPoints = vi.fn().mockReturnValue(1);
    mockProgress.range = {} as Range;
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => wordRange });

    handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/8)' } }));

    expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
  });

  it('bails without scrolling when the cfi resolves to a null range (READEST-21)', async () => {
    const handler = await setupAndCaptureHighlightHandler();
    // In-section (index 0 == primaryIndex 0) so the follow-scroll path runs,
    // but the anchor cannot resolve to a range in the doc.
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => null });

    expect(() => {
      handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
    }).not.toThrow();
    // A null range must never reach scrollToAnchor (foliate reads
    // range.startContainer inside it -> the READEST-21 crash).
    expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
  });

  it('does not throw in scrolled mode when the range is null (READEST-21)', async () => {
    const handler = await setupAndCaptureHighlightHandler();
    mockView.renderer.scrolled = true;
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => null });

    expect(() => {
      handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
    }).not.toThrow();
  });

  it('does not throw when a word highlight fires with no loaded contents (READEST-4S)', async () => {
    const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
    mockView.renderer.getContents = () => [];

    expect(() => {
      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
    }).not.toThrow();
  });

  it('follows a visible-section word using the first loaded content as fallback', async () => {
    const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
    const wordRange = {
      compareBoundaryPoints: vi.fn().mockReturnValueOnce(1).mockReturnValueOnce(0),
      getClientRects: () => [VISIBLE_RECT],
    } as unknown as Range;
    const visibleRange = {} as Range;
    mockView.renderer.primaryIndex = 1;
    mockView.renderer.getContents = () => [{ index: 0, doc: document as unknown as Document }];
    mockProgress.range = visibleRange;
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => wordRange });

    handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

    expect(wordRange.compareBoundaryPoints).toHaveBeenCalledWith(Range.END_TO_START, visibleRange);
    expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledWith(wordRange);
  });

  it('follows a word in the primary loaded section', async () => {
    const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
    const wordRange = {
      compareBoundaryPoints: vi.fn().mockReturnValueOnce(1).mockReturnValueOnce(0),
      getClientRects: () => [VISIBLE_RECT],
    } as unknown as Range;
    mockProgress.range = {} as Range;
    mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => wordRange });

    handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

    expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledWith(wordRange);
  });

  // In scrolled mode the view follows the voice by scrolling the text being
  // read to three lines below the top, so the lines just read stay on screen
  // above it, instead of to the very top (#7895).
  describe('in scrolled mode (#7895)', () => {
    let before: HTMLParagraphElement;
    let para: HTMLParagraphElement;

    beforeEach(() => {
      mockView.renderer.scrolled = true;
      // The visible part of the section: 500px to 976px.
      mockView.renderer.start = 500;
      mockView.renderer.end = 976;
      mockView.renderer.containerPosition = 1000;
      before = document.createElement('p');
      before.textContent = 'So she was considering, in her own mind.';
      para = document.createElement('p');
      para.style.lineHeight = '20px';
      para.textContent = 'Alice was beginning to get very tired of sitting by her sister.';
      document.body.append(before, para);
    });

    afterEach(() => {
      before.remove();
      para.remove();
      mockView.book.rendition = undefined;
      mockViewSettings.showHeader = false;
      mockViewSettings.marginTopPx = 0;
      mockViewSettings.marginRightPx = 0;
      mockView.renderer.sideProp = 'height';
      mockView.renderer.viewSize = 0;
      mockView.renderer.start = 0;
      mockView.renderer.end = 0;
      mockView.renderer.containerPosition = 0;
    });

    const textAt = (top: number, height: number) => {
      const range = document.createRange();
      range.setStart(para.firstChild!, 0);
      range.setEnd(para.firstChild!, 5);
      range.getBoundingClientRect = () => ({ x: 40, y: top, width: 300, height }) as DOMRect;
      return range;
    };

    it('scrolls a sentence that runs past the bottom to three lines below the top', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(950, 40) });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      // The sentence's top (950) lands 3 lines (3 x 20px) below the top (500).
      expect(mockView.renderer.containerPosition).toBe(1000 + 950 - 500 - 60);
      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    });

    it('scrolls a spoken word that reaches the bottom to three lines below the top', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      mockProgress.range = null;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(966, 20) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000 + 966 - 500 - 60);
      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    });

    it('holds still while the spoken word is on screen, whatever the last relocate saw', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      // A relocate lags a scroll, so the visible range can still end before
      // a word the view already shows.
      const stale = document.createRange();
      stale.selectNodeContents(before);
      mockProgress.range = stale;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(600, 20) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000);
      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    });

    // Text on the view's last line, 946 to 966; the rest of its paragraph goes
    // on along that line and then to lines at `nextTops`.
    const onLastLine = (...nextTops: number[]) => {
      const range = textAt(946, 20);
      range.getClientRects = () => [range.getBoundingClientRect()] as unknown as DOMRectList;
      Range.prototype.getClientRects = function (this: Range) {
        const rest = this.startContainer === para.firstChild && this.startOffset === 5;
        return (rest
          ? [
              { x: 340, y: 946, width: 200, height: 20 },
              ...nextTops.map((y) => ({ x: 40, y, width: 300, height: 20 })),
            ]
          : []) as unknown as DOMRectList;
      };
      return range;
    };

    it('scrolls on before the voice reaches a line below the view', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => onLastLine(970) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000 + 946 - 500 - 60);
    });

    it('scrolls on at a sentence whose next line is below the view', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => onLastLine(970) });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      expect(mockView.renderer.containerPosition).toBe(1000 + 946 - 500 - 60);
    });

    it('holds still as before while an A-B repeat goes back to its start', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      Object.assign(ttsControllerInstances[0]!, { loopState: 'ab' });
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => onLastLine(970) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000);
    });

    it('holds still when the text read next goes on in the next column', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => onLastLine(520, 970) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000);
    });

    it('scrolls on past furigana over the rest of the line', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => onLastLine(936, 970) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000 + 946 - 500 - 60);
    });

    // After a picture taller than the view, say.
    it('holds still when moving on would not show the line read next', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => onLastLine(1500) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000);
    });

    // The lines kept above a chapter's first sentence are the end of the
    // chapter before, which foliate then names as the one shown. That reads
    // like the reader scrolling back into it (#8310), but the follow did it.
    it('keeps following a chapter whose top it scrolled to', async () => {
      let relocate = () => {};
      const RelocatingHarness = () => {
        const [, rerender] = useReducer((n: number) => n + 1, 0);
        relocate = rerender;
        return <ApiHarness />;
      };
      const handler = await setupAndCaptureHighlightHandler(
        'tts-highlight-mark',
        <RelocatingHarness />,
      );
      const controller = ttsControllerInstances[0] as unknown as {
        isSoundingSentenceOnScreen: ReturnType<typeof vi.fn>;
        getSectionIndex: ReturnType<typeof vi.fn>;
      };
      controller.isSoundingSentenceOnScreen.mockReturnValue(true);
      controller.getSectionIndex.mockReturnValue(0);
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(490, 40) });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });
      expect(mockView.renderer.containerPosition).toBe(1000 + 490 - 500 - 60);

      mockView.renderer.primaryIndex = -1;
      await act(async () => {
        mockProgress = { ...mockProgress, location: { start: { cfi: 'a' }, end: { cfi: 'b' } } };
        relocate();
      });

      expect(hookApi!.showBackToCurrentTTSLocation).toBe(false);
    });

    // Vertical text scrolls sideways, and foliate counts its start and end
    // from the section's right edge: 2000px wide here (#8639).
    const verticalTextAt = (x: number) => {
      mockView.renderer.sideProp = 'width';
      mockView.renderer.viewSize = 2000;
      const range = textAt(0, 0);
      range.getBoundingClientRect = () => ({ x, y: 40, width: 40, height: 300 }) as DOMRect;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => range });
      return range;
    };

    it('leaves vertical text to foliate, which scrolls it sideways', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      // 1360px to 1400px from the right edge: past the view's end at 976.
      const range = verticalTextAt(600);

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledWith(range);
      expect(mockView.renderer.containerPosition).toBe(1000);
    });

    it('holds still while vertical text is on screen', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      // 760px to 800px from the right edge, inside 500px to 976px.
      verticalTextAt(1200);

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
      expect(mockView.renderer.containerPosition).toBe(1000);
    });

    // The header is a strip at the right edge, as wide as the right margin,
    // and foliate places followed text just past it. Counted as tall as a
    // header at the top, that text was followed again with each sentence.
    it('holds still on vertical text just past the header at the right edge', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockViewSettings.showHeader = true;
      mockViewSettings.marginTopPx = 44;
      mockViewSettings.marginRightPx = 16;
      // 519px to 559px from the section's right edge: 19px into the view.
      verticalTextAt(1441);

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    });

    // The out-of-view check counts a header-sized band at the top as hidden.
    // Text landing inside it would be followed again on every line.
    it('lands below the header band when that is taller than three lines', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockViewSettings.showHeader = true;
      mockViewSettings.marginTopPx = 144;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(950, 40) });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      expect(mockView.renderer.containerPosition).toBe(1000 + 950 - 500 - 144);
    });

    it('keeps the word on screen in a view shorter than six lines', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      mockView.renderer.end = 700;
      para.style.lineHeight = '80px';
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(700, 80) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      // Three 80px lines don't fit in 200px: the word lands halfway down.
      expect(mockView.renderer.containerPosition).toBe(1000 + 700 - 500 - 100);
    });

    it('keeps a short view clear of the header band when the word fits below it', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      mockView.renderer.end = 700;
      mockViewSettings.showHeader = true;
      mockViewSettings.marginTopPx = 120;
      para.style.lineHeight = '80px';
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(700, 20) });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.containerPosition).toBe(1000 + 700 - 500 - 120);
    });

    // Foliate reports a scrolled position only once the scroll has paused for
    // 250 ms. Until then a word highlight pulled the view back mid-swipe, or
    // chased the voice out of the chapter the reader scrolled into (#8310).
    describe('when the reader scrolls (#8310)', () => {
      const postInput = (type: string, data: Record<string, unknown> = {}) =>
        window.dispatchEvent(
          new MessageEvent('message', { data: { type, bookKey: 'book-1', ...data } }),
        );
      const scrollView = () => rendererEvents.dispatchEvent(new Event('scroll'));
      const startPlaying = (eventName: 'tts-highlight-mark' | 'tts-highlight-word') =>
        setupAndCaptureHighlightHandler(eventName, <ApiHarness />);
      const speakWord = (handler: (e: Event) => void) => {
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(966, 20) });
        handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      };

      it('leaves the view to a finger scrolling it, before any relocate', async () => {
        const handler = await startPlaying('tts-highlight-word');

        await act(async () => {
          postInput('iframe-touchstart');
          scrollView();
        });
        speakWord(handler);

        expect(mockView.renderer.containerPosition).toBe(1000);
        expect(hookApi!.showBackToCurrentTTSLocation).toBe(true);
      });

      it('leaves the view to a wheel scrolling it, before any relocate', async () => {
        const handler = await startPlaying('tts-highlight-word');

        await act(async () => {
          postInput('iframe-wheel', { deltaY: 100 });
          scrollView();
        });
        speakWord(handler);

        expect(mockView.renderer.containerPosition).toBe(1000);
        expect(hookApi!.showBackToCurrentTTSLocation).toBe(true);
      });

      it('stays in the chapter the reader scrolled into', async () => {
        const handler = await startPlaying('tts-highlight-mark');

        await act(async () => {
          postInput('iframe-touchstart');
          scrollView();
        });
        mockView.resolveCFI.mockReturnValue({ index: 1, anchor: () => new Range() });
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/8!/4/2)' } }));

        expect(mockView.goTo).not.toHaveBeenCalled();
      });

      it('keeps following through its own scroll', async () => {
        const handler = await startPlaying('tts-highlight-word');

        await act(async () => {
          scrollView();
        });
        speakWord(handler);

        expect(mockView.renderer.containerPosition).toBe(1000 + 966 - 500 - 60);
        expect(hookApi!.showBackToCurrentTTSLocation).toBe(false);
      });

      it('keeps following through a scroll after a tap', async () => {
        const handler = await startPlaying('tts-highlight-word');

        await act(async () => {
          postInput('iframe-touchstart');
          postInput('iframe-touchend');
          scrollView();
        });
        speakWord(handler);

        expect(mockView.renderer.containerPosition).toBe(1000 + 966 - 500 - 60);
      });

      // Without Paging Animation, on e-ink or with reduced motion, the follow
      // jumps: its scroll event arrives with no glide under way.
      it('keeps following through its own jump under a resting finger', async () => {
        const handler = await startPlaying('tts-highlight-word');

        postInput('iframe-touchstart');
        speakWord(handler);
        await act(async () => {
          scrollView();
        });

        expect(mockView.renderer.containerPosition).toBe(1000 + 966 - 500 - 60);
        expect(hookApi!.showBackToCurrentTTSLocation).toBe(false);
      });
    });

    // Turning the phone or resizing the window keeps the view's top edge where
    // it was on its page. That can leave the voice off screen, and in a PDF put
    // a page the voice isn't on under the view's middle: the location reported
    // then read as the reader leaving the voice.
    describe('when the view changes size', () => {
      const startPlaying = async () => {
        await setupAndCaptureHighlightHandler('tts-highlight-word', <ApiHarness />);
        const controller = ttsControllerInstances[0] as {
          getCurrentPlaybackCfi: ReturnType<typeof vi.fn>;
        };
        controller.getCurrentPlaybackCfi.mockReturnValue('epubcfi(/6/4!/4/2)');
        // The resize left the voice below the bottom.
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(966, 20) });
      };
      const resizeView = () =>
        act(async () => {
          resizeObservers.forEach((callback) => callback());
        });

      it('follows the voice back on screen', async () => {
        await startPlaying();

        await resizeView();

        expect(mockView.renderer.containerPosition).toBe(1000 + 966 - 500 - 60);
      });

      it('follows the voice on a page after the one named as shown', async () => {
        mockView.book.rendition = { layout: 'pre-paginated' };
        await startPlaying();
        const shown = document.implementation.createHTMLDocument();
        mockView.renderer.getContents = () => [
          { index: 0, doc: shown },
          { index: 1, doc: document as unknown as Document },
        ];
        mockView.resolveCFI.mockReturnValue({
          index: 1,
          anchor: (doc: Document) => (doc === document ? textAt(966, 20) : null),
        });

        await resizeView();

        expect(mockView.renderer.containerPosition).toBe(1000 + 966 - 500 - 60);
      });

      // The lines kept above a chapter's first sentence are the chapter before's,
      // the one foliate then measures from: 8000px into it, text near the voice's
      // own chapter's top read as far above the view, which went back a chapter.
      it('goes to the voice in the chapter after the one named as shown', async () => {
        await startPlaying();
        mockView.renderer.start = 8000;
        mockView.renderer.end = 8476;
        const shown = document.implementation.createHTMLDocument();
        mockView.renderer.getContents = () => [
          { index: 0, doc: shown },
          { index: 1, doc: document as unknown as Document },
        ];
        mockView.resolveCFI.mockReturnValue({ index: 1, anchor: () => textAt(50, 20) });

        await resizeView();

        expect(mockView.renderer.containerPosition).toBe(1000);
        expect(mockView.goTo).toHaveBeenCalledWith('epubcfi(/6/4!/4/2)');
      });

      // Vertical text is measured from its right edge, and foliate places it:
      // text on screen would jump to that edge on every step of a resize.
      it('leaves vertical text alone', async () => {
        mockView.renderer.sideProp = 'width';
        await startPlaying();

        await resizeView();

        expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
        expect(mockView.goTo).not.toHaveBeenCalled();
      });

      // Pages scrolled sideways turn to the voice with its next sentence.
      it('leaves pages scrolled sideways alone', async () => {
        mockView.book.rendition = { layout: 'pre-paginated' };
        mockView.renderer.sideProp = 'width';
        await startPlaying();
        mockView.renderer.getContents = () => [
          { index: 0, doc: document.implementation.createHTMLDocument() },
          { index: 1, doc: document as unknown as Document },
        ];
        mockView.resolveCFI.mockReturnValue({ index: 1, anchor: () => textAt(966, 20) });

        await resizeView();

        expect(mockView.renderer.containerPosition).toBe(1000);
        expect(mockView.goTo).not.toHaveBeenCalled();
      });

      it('stays where the reader scrolled', async () => {
        await startPlaying();
        await act(async () => {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: { type: 'iframe-touchstart', bookKey: 'book-1' },
            }),
          );
          rendererEvents.dispatchEvent(new Event('scroll'));
        });

        await resizeView();

        expect(mockView.renderer.containerPosition).toBe(1000);
      });

      it('holds the view while text is selected', async () => {
        await startPlaying();
        document.getSelection()?.selectAllChildren(before);
        try {
          await resizeView();
        } finally {
          document.getSelection()?.removeAllRanges();
        }

        expect(mockView.renderer.containerPosition).toBe(1000);
      });

      it('holds the view while a note is being typed', async () => {
        await startPlaying();
        const editor = document.createElement('textarea');
        editor.setAttribute('data-note-editor', '');
        document.body.appendChild(editor);
        editor.focus();
        try {
          await resizeView();
        } finally {
          editor.remove();
        }

        expect(mockView.renderer.containerPosition).toBe(1000);
      });

      // A paged view turns to the voice's page with its next sentence.
      it('leaves a paged view alone', async () => {
        await startPlaying();
        mockView.renderer.scrolled = false;

        await resizeView();

        expect(mockView.renderer.containerPosition).toBe(1000);
        expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
      });
    });

    // A fixed-layout page (a PDF page) is a frame of its own, placed along the
    // scrolled strip and scaled to the zoom, so its text is measured from the
    // page. The fixed-layout renderer has no scrollToAnchor to fall back on.
    describe('on a fixed-layout page', () => {
      beforeEach(() => {
        mockView.book.rendition = { layout: 'pre-paginated' };
        // The view's top is 50px down the window; the page's top is 150px
        // above that, drawn at 1.5x its 1000px layout height.
        Object.assign(mockView.renderer, {
          getBoundingClientRect: () => ({ x: 0, y: 50, width: 600, height: 476 }) as DOMRect,
        });
        const frame = document.createElement('iframe');
        frame.getBoundingClientRect = () =>
          ({ x: 0, y: -100, width: 900, height: 1500 }) as DOMRect;
        Object.defineProperty(frame, 'offsetHeight', { value: 1000 });
        // The page's text lives in this document, shown through the frame.
        Object.defineProperty(window, 'frameElement', { value: frame, configurable: true });
      });

      afterEach(() => {
        mockViewSettings.scrollingOverlap = 0;
        Reflect.deleteProperty(window, 'frameElement');
        delete (mockView.renderer as Partial<{ getBoundingClientRect: unknown }>)
          .getBoundingClientRect;
      });

      it('scrolls a sentence that runs past the bottom to three lines below the top', async () => {
        const handler = await setupAndCaptureHighlightHandler();
        // On the page at 440: 500 + (-100 - 50) + 440 x 1.5 = 1010 along the view.
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(440, 20) });

        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        // It lands 3 lines (3 x 20px at 1.5x) below the top (500).
        expect(mockView.renderer.containerPosition).toBe(1000 + 1010 - 500 - 90);
        expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
      });

      it('scrolls a spoken word that reaches the bottom to three lines below the top', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(440, 20) });

        handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

        expect(mockView.renderer.containerPosition).toBe(1000 + 1010 - 500 - 90);
        expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
      });

      // A sentence laid out in lines at these heights on the page, the first one
      // lowest: the sentence goes on at the top of the next column.
      const linesAt = (...tops: number[]) => {
        const range = textAt(Math.min(...tops), Math.max(...tops) + 20 - Math.min(...tops));
        range.getClientRects = () =>
          tops.map((top) => textAt(top, 20).getBoundingClientRect()) as unknown as DOMRectList;
        return range;
      };
      // Its first line shows at the bottom of the view, the rest is above it.
      const acrossColumns = () => linesAt(380, 40);

      it('holds still at the start of a sentence that goes on in the next column', async () => {
        const handler = await setupAndCaptureHighlightHandler();
        Object.assign(ttsControllerInstances[0]!, { followsWords: true });
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: acrossColumns });

        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        expect(mockView.renderer.containerPosition).toBe(1000);
      });

      // A page number drawn first: the sentence starts at the page's foot,
      // below the view, and goes on at its top, on screen.
      it('holds still while the rest of such a sentence is on screen', async () => {
        const handler = await setupAndCaptureHighlightHandler();
        Object.assign(ttsControllerInstances[0]!, { followsWords: true });
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => linesAt(440, 150) });

        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        expect(mockView.renderer.containerPosition).toBe(1000);
      });

      it('goes to the start of such a sentence when none of it is on screen', async () => {
        const handler = await setupAndCaptureHighlightHandler();
        Object.assign(ttsControllerInstances[0]!, { followsWords: true });
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => linesAt(440, 40) });

        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        // Its first line, at 1010, lands three lines below the top.
        expect(mockView.renderer.containerPosition).toBe(1000 + 1010 - 500 - 90);
      });

      // A fixed-layout page can be an SVG document, which has no body.
      it.each([
        ['', '<p>The next page.</p>', 'text/html'],
        [
          ' drawn as SVG',
          '<svg xmlns="http://www.w3.org/2000/svg"><text>The next page.</text></svg>',
          'image/svg+xml',
        ],
      ] as const)("scrolls on before the voice reaches the next page's first line%s", async (_, markup, type) => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        // This page ends at 950 along the view: -1000 + 1500 drawn, from 500 - 50.
        (window.frameElement as HTMLElement).getBoundingClientRect = () =>
          ({ x: 0, y: -1000, width: 900, height: 1500 }) as DOMRect;
        // The next page starts 10px below it, its first line 30px down it.
        const next = document.createElement('iframe');
        next.getBoundingClientRect = () => ({ x: 0, y: 510, width: 900, height: 1500 }) as DOMRect;
        Object.defineProperty(next, 'offsetHeight', { value: 1000 });
        const nextDoc = new DOMParser().parseFromString(markup, type);
        Object.defineProperty(nextDoc, 'defaultView', { value: { frameElement: next } });
        mockView.renderer.getContents = () => [
          { index: 0, doc: document },
          { index: 1, doc: nextDoc },
        ];
        // The voice is on this page's last line, at 890 along the view, and
        // nothing on the page comes after it.
        const range = textAt(960, 10);
        range.getClientRects = () => [range.getBoundingClientRect()] as unknown as DOMRectList;
        Range.prototype.getClientRects = function (this: Range) {
          return (this.startContainer.ownerDocument === nextDoc
            ? [{ x: 40, y: 20, width: 300, height: 10 }]
            : []) as unknown as DOMRectList;
        };
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => range });

        handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

        // As far as this page's end stays above the middle: 950 - 500 - 238 - 1.
        expect(mockView.renderer.containerPosition).toBe(1000 + 211);
      });

      it('scrolls on before the voice reaches the next line of an SVG page', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        const svg = new DOMParser().parseFromString(
          '<svg xmlns="http://www.w3.org/2000/svg"><text>Alice was</text><text>to get</text></svg>',
          'image/svg+xml',
        );
        Object.defineProperty(svg, 'defaultView', {
          value: {
            frameElement: window.frameElement,
            getComputedStyle: () => ({ lineHeight: '20px' }),
          },
        });
        const [line, nextLine] = Array.from(svg.querySelectorAll('text'), (t) => t.firstChild!);
        // The word at 380 on the page is 920 along the view; the next line, at
        // 410, ends at 995, below the view's end at 976.
        const range = svg.createRange();
        range.setStart(line!, 0);
        range.setEnd(line!, 5);
        const rectAt = (y: number) => ({ x: 40, y, width: 100, height: 20 });
        range.getClientRects = () => [rectAt(380)] as unknown as DOMRectList;
        range.getBoundingClientRect = () => rectAt(380) as DOMRect;
        Range.prototype.getClientRects = function (this: Range) {
          const y = this.startContainer === nextLine ? 410 : 380;
          return [rectAt(y)] as unknown as DOMRectList;
        };
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => range });

        expect(() =>
          handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } })),
        ).not.toThrow();
        // The word lands three lines (3 x 20px at 1.5x) below the top (500).
        expect(mockView.renderer.containerPosition).toBe(1000 + 920 - 500 - 90);
      });

      it('holds still there when the view changes size', async () => {
        await setupAndCaptureHighlightHandler();
        const getCurrentPlaybackCfi = () => 'epubcfi(/6/4!/4/2)';
        Object.assign(ttsControllerInstances[0]!, { followsWords: true, getCurrentPlaybackCfi });
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: acrossColumns });

        await act(async () => resizeObservers.forEach((callback) => callback()));

        expect(mockView.renderer.containerPosition).toBe(1000);
      });

      // Furigana ends where the line it is drawn over starts: the sentence
      // below it goes down the page, not up.
      it('follows a sentence that starts under furigana and runs past the bottom', async () => {
        const handler = await setupAndCaptureHighlightHandler();
        Object.assign(ttsControllerInstances[0]!, { followsWords: true });
        mockView.resolveCFI.mockReturnValue({
          index: 0,
          anchor: () => {
            const range = textAt(370, 90);
            range.getClientRects = () =>
              [textAt(380, 20), textAt(370, 10), textAt(440, 20)].map((line) =>
                line.getBoundingClientRect(),
              ) as unknown as DOMRectList;
            return range;
          },
        });

        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        // Its top, the furigana's, is at 350 + 370 x 1.5 = 905.
        expect(mockView.renderer.containerPosition).toBe(1000 + 905 - 500 - 90);
      });

      // Without words to follow, the view shows as much of the sentence as fits.
      it('places a sentence read without words by all of its lines', async () => {
        const handler = await setupAndCaptureHighlightHandler();
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: acrossColumns });

        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        // Its top is at 350 + 40 x 1.5 = 410, three lines (90px) below the top.
        expect(mockView.renderer.containerPosition).toBe(1000 + 410 - 500 - 90);
      });

      // The page overlap is a band the out-of-view check counts as hidden, as
      // it does the header band.
      it('lands below the page overlap when that is taller than three lines', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        mockViewSettings.scrollingOverlap = 120;
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(440, 20) });

        handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

        expect(mockView.renderer.containerPosition).toBe(1000 + 1010 - 500 - 120);
      });

      // foliate names the page under the middle of the view as the one shown.
      // Scrolled past it, the voice's page reads as left behind: Read Aloud
      // offers "Back to Read Aloud" and stops following.
      it('keeps the page being read under the middle of the view', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        // On the page at 950: 350 + 950 x 1.5 = 1775. The page ends at 350 + 1500.
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(950, 20) });

        handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

        const top = 500 + mockView.renderer.containerPosition - 1000;
        expect(top + 476 / 2).toBeLessThan(1850);
        // The word is on screen, with three lines (90px) or more above it.
        expect(1775 - top).toBeGreaterThanOrEqual(90);
        expect(1775 + 30 - top).toBeLessThanOrEqual(476);
      });

      it('holds still while the spoken word is on screen', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        // On the page at 300: 500 - 150 + 450 = 800, inside 500 to 976.
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(300, 20) });

        handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

        expect(mockView.renderer.containerPosition).toBe(1000);
        expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
      });

      // Scrolled a little further by the reader, the next page is under the
      // middle of the view while the page being read is still on screen.
      describe('while the next page is under the middle of the view', () => {
        beforeEach(() => {
          const nextPage = document.implementation.createHTMLDocument('');
          mockView.renderer.getContents = () => [
            { index: 0, doc: document as unknown as Document },
            { index: 1, doc: nextPage },
          ];
          mockView.renderer.primaryIndex = 1;
        });

        it('leaves the view where it is for a sentence on screen', async () => {
          const handler = await setupAndCaptureHighlightHandler();
          mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(300, 20) });

          await act(async () => {
            handler(
              new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }),
            );
          });

          expect(mockView.goTo).not.toHaveBeenCalled();
          expect(mockView.renderer.containerPosition).toBe(1000);
        });

        it('follows a spoken word that reaches the bottom', async () => {
          const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
          mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(440, 20) });

          handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

          expect(mockView.renderer.containerPosition).toBe(1000 + 1010 - 500 - 90);
        });

        // The voice moving on to the next page turns the view to its top.
        it('turns to the page the voice moves on to', async () => {
          mockView.renderer.primaryIndex = 0;
          const handler = await setupAndCaptureHighlightHandler();
          mockView.resolveCFI.mockReturnValue({ index: 1, anchor: () => textAt(300, 20) });

          await act(async () => {
            handler(
              new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/6!/4/2)' } }),
            );
          });

          expect(mockView.goTo).toHaveBeenCalledWith('epubcfi(/6/6!/4/2)');
        });
      });

      // The scrolled strip loads pages screens ahead, so the page the voice
      // reads on into is usually laid out already.
      describe('reading on into the next page', () => {
        // Pages 1500px long, one after another, in a view 476px high.
        const PAGE = 1500;
        const VIEW = 476;
        const { renderer } = mockView;

        const pageDoc = (index: number) =>
          ({
            getSelection: () => null,
            defaultView: {
              frameElement: {
                offsetHeight: PAGE,
                getBoundingClientRect: () => ({
                  y: 50 + index * PAGE - renderer.containerPosition,
                  height: PAGE,
                }),
              },
            },
          }) as unknown as Document;

        beforeEach(() => {
          vi.useFakeTimers({
            toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
          });
          Object.defineProperties(renderer, {
            start: { get: () => renderer.containerPosition, configurable: true },
            end: { get: () => renderer.containerPosition + VIEW, configurable: true },
            viewSize: { value: 3 * PAGE, configurable: true },
          });
          renderer.containerPosition = 1000;
          renderer.hasAttribute = vi.fn((name: string) => name === 'animated');
          renderer.getContents = () => [0, 1, 2].map((index) => ({ index, doc: pageDoc(index) }));
          mockView.book.sections = [{ id: 0 }, { id: 1 }, { id: 2 }];
        });

        afterEach(() => {
          // Let a glide still under way finish: the renderer is shared.
          vi.advanceTimersByTime(1000);
          vi.useRealTimers();
          vi.restoreAllMocks();
          Object.defineProperties(renderer, {
            start: { value: 0, writable: true, configurable: true },
            end: { value: 0, writable: true, configurable: true },
          });
          Reflect.deleteProperty(renderer, 'viewSize');
          renderer.hasAttribute = vi.fn().mockReturnValue(false);
          mockView.book.sections = [{ id: 0 }];
        });

        const readOnTo = async (index: number) => {
          const onSectionChange = vi.mocked(TTSController).mock.calls.at(-1)![4] as (
            index: number,
          ) => Promise<void>;
          await act(async () => {
            await onSectionChange(index);
          });
        };
        // `top`: how far down its page the text is.
        const speakOn = async (handler: (e: Event) => void, index: number, top: number) => {
          const range = textAt(top, 20);
          Object.defineProperty(range, 'startContainer', {
            value: { nodeType: Node.TEXT_NODE, parentElement: para, ownerDocument: pageDoc(index) },
          });
          mockView.resolveCFI.mockReturnValue({ index, anchor: () => range });
          await act(async () => {
            handler(
              new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/6!/4/2)' } }),
            );
          });
        };
        const expectNoJump = () => {
          expect(renderer.goTo).not.toHaveBeenCalled();
          expect(mockView.goTo).not.toHaveBeenCalled();
        };

        it("glides to the page's top", async () => {
          await setupAndCaptureHighlightHandler();
          await readOnTo(1);

          expect(renderer.containerPosition).toBe(1000);
          vi.advanceTimersByTime(100);
          expect(renderer.containerPosition).toBeGreaterThan(1000);
          expect(renderer.containerPosition).toBeLessThan(PAGE);
          vi.advanceTimersByTime(300);
          expect(renderer.containerPosition).toBe(PAGE);
          expectNoJump();
        });

        // A page that opens with a figure, say: the jump shows it too.
        it("stays at the page's top for text on screen there", async () => {
          const handler = await setupAndCaptureHighlightHandler();
          await readOnTo(1);
          vi.advanceTimersByTime(50);
          await speakOn(handler, 1, 300);
          vi.advanceTimersByTime(400);

          expect(renderer.containerPosition).toBe(PAGE);
          expectNoJump();
        });

        it('heads for the first words when they are out of view there', async () => {
          const handler = await setupAndCaptureHighlightHandler();
          await readOnTo(1);
          vi.advanceTimersByTime(50);
          await speakOn(handler, 1, 900);
          vi.advanceTimersByTime(400);

          // Three lines (3 x 20px) above the words.
          expect(renderer.containerPosition).toBe(PAGE + 900 - 60);
          expectNoJump();
        });

        // foliate names the page only once the view has stood still for a
        // moment: the renderer still names the page before as shown.
        it('follows within the page before it is named as shown', async () => {
          const handler = await setupAndCaptureHighlightHandler();
          await readOnTo(1);
          vi.advanceTimersByTime(400);
          await speakOn(handler, 1, 900);
          vi.advanceTimersByTime(400);

          expect(renderer.containerPosition).toBe(PAGE + 900 - 60);
          expectNoJump();
        });

        // A page with nothing to read, or a word or two.
        it('glides on to the page after one it is still gliding to', async () => {
          await setupAndCaptureHighlightHandler();
          await readOnTo(1);
          vi.advanceTimersByTime(50);
          await readOnTo(2);
          vi.advanceTimersByTime(400);

          expect(renderer.containerPosition).toBe(2 * PAGE);
          expectNoJump();
        });

        it('jumps when the voice steps back a page during a glide', async () => {
          await setupAndCaptureHighlightHandler();
          renderer.primaryIndex = 1;
          await readOnTo(2);
          vi.advanceTimersByTime(50);
          await readOnTo(0);

          expect(renderer.goTo).toHaveBeenCalled();
        });

        // Aimed past the end of the book, the view would stop short at speed.
        it('eases into the end of the book when the last page is short', async () => {
          Object.defineProperty(renderer, 'viewSize', { value: PAGE + 300 });
          await setupAndCaptureHighlightHandler();
          await readOnTo(1);
          vi.advanceTimersByTime(400);

          expect(renderer.containerPosition).toBe(PAGE + 300 - VIEW);
        });

        // The layout changed right after the glide, as on a rotation.
        it('turns back to the page once the view is moved off it', async () => {
          const handler = await setupAndCaptureHighlightHandler();
          await readOnTo(1);
          vi.advanceTimersByTime(400);
          renderer.containerPosition = 700;
          await speakOn(handler, 1, 300);

          expect(mockView.goTo).toHaveBeenCalledWith('epubcfi(/6/6!/4/2)');
        });

        it.each([
          ['Paging Animation is off', () => renderer.hasAttribute.mockReturnValue(false)],
          [
            "the page isn't loaded",
            () => {
              renderer.getContents = () => [{ index: 0, doc: pageDoc(0) }];
            },
          ],
          ['the window is hidden', () => vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)],
          // Stepping back lands at the end of the page before, not at its top.
          [
            'the voice steps back a page',
            () => {
              renderer.primaryIndex = 2;
            },
          ],
        ] as const)('jumps when %s', async (_, arrange) => {
          await setupAndCaptureHighlightHandler();
          arrange();
          await readOnTo(1);

          expect(renderer.goTo).toHaveBeenCalled();
          expect(renderer.containerPosition).toBe(1000);
        });
      });
    });

    // With Paging Animation on, the follow glides to the text instead of
    // jumping.
    describe('with Paging Animation on', () => {
      beforeEach(() => {
        vi.useFakeTimers({
          toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
        });
        mockView.renderer.hasAttribute = vi.fn((name: string) => name === 'animated');
      });

      afterEach(() => {
        // Let a glide still under way finish: the renderer is shared.
        vi.advanceTimersByTime(1000);
        vi.useRealTimers();
        vi.restoreAllMocks();
        mockView.renderer.hasAttribute = vi.fn().mockReturnValue(false);
      });

      // Three lines below the top, for a word that reaches the bottom at 966.
      const landing = 1000 + 966 - 500 - 60;
      const speakWordAt = (handler: (e: Event) => void, y: number, cfi = 'epubcfi(/6/4!/4/2)') => {
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(y, 20) });
        handler(new CustomEvent('tts-highlight-word', { detail: { cfi } }));
      };

      it('glides a spoken word that reaches the bottom to three lines below the top', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        speakWordAt(handler, 966);

        expect(mockView.renderer.containerPosition).toBe(1000);
        vi.advanceTimersByTime(100);
        expect(mockView.renderer.containerPosition).toBeGreaterThan(1000);
        expect(mockView.renderer.containerPosition).toBeLessThan(landing);
        vi.advanceTimersByTime(300);
        expect(mockView.renderer.containerPosition).toBe(landing);
      });

      // Other work on the page holds up two frames of a glide under way, about
      // 100 ms each.
      it('picks up where it paused when its frames run late', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        vi.useFakeTimers({
          toFake: [
            'requestAnimationFrame',
            'cancelAnimationFrame',
            'performance',
            'setTimeout',
            'clearTimeout',
          ],
        });
        const raf = window.requestAnimationFrame;
        let frames = 0;
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
          const late = (skip: number): number =>
            raf((now) => (skip ? late(skip - 1) : callback(now)));
          return late(++frames === 4 || frames === 5 ? 6 : 0);
        });
        speakWordAt(handler, 966);
        vi.advanceTimersByTime(130);

        expect(mockView.renderer.containerPosition - 1000).toBeLessThan((landing - 1000) / 3);
        vi.advanceTimersByTime(220);
        expect(mockView.renderer.containerPosition).toBeLessThan(landing);
        vi.advanceTimersByTime(200);
        expect(mockView.renderer.containerPosition).toBe(landing);
      });

      // A sentence's start holds up the page for its first frames: a glide
      // setting off meanwhile would jump, hold and jump again.
      it.each([
        ['sets off once a frame comes on time', 3, 230, 600],
        ['sets off in the end when every frame runs late', Infinity, 230, 2000],
      ])('%s', async (_name, lateUntil, stillAt, landedAfter) => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        const raf = window.requestAnimationFrame;
        let frames = 0;
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
          const late = (skip: number): number =>
            raf((now) => (skip ? late(skip - 1) : callback(now)));
          return late(++frames > 1 && frames <= lateUntil ? 6 : 0);
        });
        speakWordAt(handler, 966);
        vi.advanceTimersByTime(stillAt);

        expect(mockView.renderer.containerPosition).toBe(1000);
        vi.advanceTimersByTime(landedAfter);
        expect(mockView.renderer.containerPosition).toBe(landing);
      });

      // The frame it sets off on can come late too: the first move would leap a
      // quarter of the way.
      it('sets off with a short first move', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        const raf = window.requestAnimationFrame;
        let frames = 0;
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) =>
          ++frames === 2 ? raf(() => raf(callback)) : raf(callback),
        );
        speakWordAt(handler, 966);
        vi.advanceTimersByTime(48);

        expect(mockView.renderer.containerPosition).toBeGreaterThan(1000);
        expect(mockView.renderer.containerPosition - 1000).toBeLessThan((landing - 1000) / 7);
      });

      // The glide's frames scroll the view for 250 ms, under a finger that
      // rests on the page too: none of that is the reader scrolling, and the
      // last frame's scroll event arrives after the glide has ended (#8310).
      it('keeps following through its own glide under a resting finger', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word', <ApiHarness />);
        window.dispatchEvent(
          new MessageEvent('message', { data: { type: 'iframe-touchstart', bookKey: 'book-1' } }),
        );
        speakWordAt(handler, 966);
        await act(async () => {
          vi.advanceTimersByTime(150);
          rendererEvents.dispatchEvent(new Event('scroll'));
          vi.advanceTimersByTime(300);
          rendererEvents.dispatchEvent(new Event('scroll'));
        });

        expect(mockView.renderer.containerPosition).toBe(landing);
        expect(hookApi!.showBackToCurrentTTSLocation).toBe(false);
      });

      it('leaves the view to the reader after a one-pixel scroll', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        speakWordAt(handler, 966);
        vi.advanceTimersByTime(100);
        const scrolledTo = mockView.renderer.containerPosition + 1;
        mockView.renderer.containerPosition = scrolledTo;
        vi.advanceTimersByTime(300);

        expect(mockView.renderer.containerPosition).toBe(scrolledTo);
      });

      it('holds the view still once the reader selects text during the glide', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        speakWordAt(handler, 966);
        vi.advanceTimersByTime(100);
        const selectedAt = mockView.renderer.containerPosition;
        const text = document.body.appendChild(document.createElement('p'));
        text.textContent = 'chosen words';
        try {
          document.getSelection()!.selectAllChildren(text);
          vi.advanceTimersByTime(300);

          expect(mockView.renderer.containerPosition).toBe(selectedAt);
        } finally {
          document.getSelection()!.removeAllRanges();
          text.remove();
        }
      });

      // A hidden WebView pauses animation frames while Read Aloud plays on: the
      // view, and the reading position saved from it, must keep up.
      it('jumps while the page is hidden', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        speakWordAt(handler, 966);

        expect(mockView.renderer.containerPosition).toBe(landing);
      });

      // A CarPlay-only WebView can report visible without running frames.
      it('lands when the glide would have, without animation frames', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        vi.useFakeTimers({
          toFake: [
            'requestAnimationFrame',
            'cancelAnimationFrame',
            'performance',
            'setTimeout',
            'clearTimeout',
          ],
        });
        vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
        speakWordAt(handler, 966);
        vi.advanceTimersByTime(1000);

        expect(mockView.renderer.containerPosition).toBe(landing);
      });

      // The screen locks mid-glide: frames stop, and the reading position is
      // saved from where the view is.
      it('lands when the page is hidden mid-glide', async () => {
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        vi.useFakeTimers({
          toFake: [
            'requestAnimationFrame',
            'cancelAnimationFrame',
            'performance',
            'setTimeout',
            'clearTimeout',
          ],
        });
        speakWordAt(handler, 966);
        vi.advanceTimersByTime(100);
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
        vi.advanceTimersByTime(1000);

        expect(mockView.renderer.containerPosition).toBe(landing);
      });

      // Text the view shows mid-glide is judged where the glide leaves the view,
      // as the jump did: scrubbed back to text the glide would scroll past, the
      // view follows it there.
      it('follows text the glide would scroll out of view', async () => {
        const { renderer } = mockView;
        // The visible part moves with the scroll, as in the renderers.
        Object.defineProperties(renderer, {
          start: { get: () => renderer.containerPosition - 500, configurable: true },
          end: { get: () => renderer.containerPosition - 24, configurable: true },
        });
        try {
          const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
          speakWordAt(handler, 966);
          vi.advanceTimersByTime(100);
          // On screen now, above the top where the glide ends (906).
          expect(renderer.start).toBeLessThan(800);
          speakWordAt(handler, 800, 'epubcfi(/6/4!/4/4)');
          vi.advanceTimersByTime(400);

          expect(renderer.start).toBeLessThanOrEqual(800);
          expect(renderer.end).toBeGreaterThanOrEqual(820);
        } finally {
          Reflect.deleteProperty(renderer, 'start');
          Reflect.deleteProperty(renderer, 'end');
        }
      });

      // Scroll positions stop at 0. A follow aimed above the top glides to 0,
      // and a word on screen there is left where it is.
      it('leaves text alone that is on screen where a glide stops at the top', async () => {
        const { renderer } = mockView;
        let position = 100;
        Object.defineProperties(renderer, {
          containerPosition: {
            get: () => position,
            set: (value: number) => {
              position = Math.max(0, value);
            },
            configurable: true,
          },
          start: { get: () => position, configurable: true },
          end: { get: () => position + 476, configurable: true },
        });
        try {
          const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
          // Above the top (100): aimed 3 lines above it, at -40.
          speakWordAt(handler, 20);
          vi.advanceTimersByTime(100);
          // On screen now and at 0, where the glide stops.
          speakWordAt(handler, 430, 'epubcfi(/6/4!/4/4)');
          vi.advanceTimersByTime(400);

          expect(renderer.containerPosition).toBe(0);
        } finally {
          Reflect.deleteProperty(renderer, 'containerPosition');
          Reflect.deleteProperty(renderer, 'start');
          Reflect.deleteProperty(renderer, 'end');
        }
      });

      // The renderers report where the view is once scrolling settles. One that
      // lands while the view glides to the voice sees the voice still off screen.
      it('keeps "Back to Read Aloud" hidden while the view glides to the voice', async () => {
        mockViewSettings.ttsLocation = 'epubcfi(/6/4!/4/2)';
        const BannerHarness = () => {
          const tts = useTTSControl({ bookKey: 'book-1' });
          return <div data-testid='banner'>{String(tts.showBackToCurrentTTSLocation)}</div>;
        };
        const view = render(<BannerHarness />);
        try {
          await act(async () => {
            const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
            for (let i = 0; i < 10; i++) await Promise.resolve();
            while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
            await p;
          });
          await act(async () => {
            for (let i = 0; i < 5; i++) await Promise.resolve();
          });
          const controller = ttsControllerInstances[0] as {
            addEventListener: { mock: { calls: [string, (e: Event) => void][] } };
          };
          const handler = controller.addEventListener.mock.calls.find(
            ([name]) => name === 'tts-highlight-word',
          )![1];
          speakWordAt(handler, 966);
          vi.advanceTimersByTime(16);
          // Past the grace period after a section change.
          vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);

          await act(async () => {
            mockProgress = {
              ...mockProgress,
              location: { start: { cfi: 'a' }, end: { cfi: 'b' } },
            };
            view.rerender(<BannerHarness />);
            for (let i = 0; i < 5; i++) await Promise.resolve();
          });

          expect(screen.getByTestId('banner').textContent).toBe('false');
        } finally {
          mockViewSettings.ttsLocation = null;
        }
      });

      it('jumps when the system asks for reduced motion', async () => {
        vi.spyOn(window, 'matchMedia').mockImplementation(
          (query: string) => ({ matches: query.includes('reduce') }) as MediaQueryList,
        );
        const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
        speakWordAt(handler, 966);

        expect(mockView.renderer.containerPosition).toBe(landing);
      });

      // Read Aloud moving the view lands before the screen shows it, together
      // with the follow to the first words there. A glide would start from the
      // new page's top: the view would drop to it and glide back up.
      describe('right after Read Aloud moves the view', () => {
        const followsAfter = async (
          eventName: 'tts-highlight-mark' | 'tts-highlight-word',
          move: (handler: (e: Event) => void) => Promise<void>,
          ui?: ReactElement,
        ) => {
          const handler = await setupAndCaptureHighlightHandler(eventName, ui);
          await move(handler);
          const speak = async (cfi: string) => {
            mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => textAt(966, 20) });
            await act(async () => {
              handler(new CustomEvent(eventName, { detail: { cfi } }));
            });
          };
          await speak('epubcfi(/6/4!/4/2)');
          const first = mockView.renderer.containerPosition;
          // The view stays put in this mock: the next follow is due at once.
          await speak('epubcfi(/6/4!/4/4)');
          const next = mockView.renderer.containerPosition;
          vi.advanceTimersByTime(100);
          return { first, next, nextLater: mockView.renderer.containerPosition };
        };

        const toNextSection = async () => {
          const onSectionChange = vi.mocked(TTSController).mock.calls.at(-1)![4] as (
            index: number,
          ) => Promise<void>;
          await act(async () => {
            await onSectionChange(0);
          });
        };

        it.each([
          'tts-highlight-mark',
          'tts-highlight-word',
        ] as const)('jumps to the first words of the section the voice moves on to (%s)', async (eventName) => {
          const { first, next, nextLater } = await followsAfter(eventName, toNextSection);

          expect(first).toBe(landing);
          // The follow after that glides again.
          expect(next).toBe(landing);
          expect(nextLater).toBeGreaterThan(landing);
        });

        it('jumps after turning to a section the voice reached first', async () => {
          const { first } = await followsAfter('tts-highlight-mark', async (handler) => {
            mockView.resolveCFI.mockReturnValue({ index: 1, anchor: () => textAt(300, 20) });
            await act(async () => {
              handler(
                new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/6!/4/2)' } }),
              );
            });
            expect(mockView.goTo).toHaveBeenCalledWith('epubcfi(/6/6!/4/2)');
          });

          expect(first).toBe(landing);
        });

        it('jumps after "Back to Read Aloud"', async () => {
          let back = () => {};
          const BackHarness = () => {
            back = useTTSControl({ bookKey: 'book-1' }).handleBackToCurrentTTSLocation;
            return null;
          };
          mockViewSettings.ttsLocation = 'epubcfi(/6/4!/4/2)';
          const { first } = await followsAfter(
            'tts-highlight-word',
            async () => {
              act(() => back());
              expect(mockView.renderer.goTo).toHaveBeenCalled();
            },
            <BackHarness />,
          );

          expect(first).toBe(landing);
        });

        it('judges text where the view is when Read Aloud moves it mid-glide', async () => {
          const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
          speakWordAt(handler, 966);
          vi.advanceTimersByTime(100);
          // The move lands before the glide's next frame.
          mockView.renderer.goTo.mockImplementationOnce(() => {
            mockView.renderer.containerPosition = 3000;
          });
          await toNextSection();
          // On screen where the view is now (500 to 976).
          speakWordAt(handler, 600, 'epubcfi(/6/4!/4/4)');

          expect(mockView.renderer.containerPosition).toBe(3000);
        });
      });
    });
  });

  // Following the voice focuses the spoken text inside the book's iframe and
  // turns the page, which takes the caret (and an IME composition) out of a
  // note being typed and closes its popup (#6837). While a host text area has
  // focus the view holds still; the saved location still advances.
  describe('while a note is being typed (#6837)', () => {
    let editor: HTMLTextAreaElement;

    beforeEach(() => {
      editor = document.createElement('textarea');
      editor.setAttribute('data-note-editor', '');
      document.body.appendChild(editor);
      editor.focus();
    });

    afterEach(() => {
      editor.remove();
    });

    it('does not scroll to the next sentence but still saves its location', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
      expect(mockViewSettings.ttsLocation).toBe('epubcfi(/6/4!/4/2)');
      expect(document.activeElement).toBe(editor);
    });

    it('does not navigate to a sentence in the next section', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockView.resolveCFI.mockReturnValue({ index: 1, anchor: () => new Range() });

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/8!/4/2)' } }));
      });

      expect(mockView.goTo).not.toHaveBeenCalled();
    });

    it('does not follow a word off the page', async () => {
      const handler = await setupAndCaptureHighlightHandler('tts-highlight-word');
      const wordRange = {
        compareBoundaryPoints: vi.fn().mockReturnValueOnce(1).mockReturnValueOnce(0),
      } as unknown as Range;
      mockProgress.range = {} as Range;
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => wordRange });

      handler(new CustomEvent('tts-highlight-word', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));

      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    });

    it('does not turn the page for a sentence that started before typing', async () => {
      editor.blur();
      vi.useFakeTimers();
      try {
        const handler = await setupAndCaptureHighlightHandler();
        const controller = ttsControllerInstances[0] as unknown as {
          getSentenceProgress: ReturnType<typeof vi.fn>;
          state: string;
        };
        controller.state = 'playing';
        vi.mocked(pageBreakFraction).mockReturnValue(0.75);
        mockView.renderer.end = 528;
        mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });
        controller.getSentenceProgress.mockReturnValue(0);

        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        editor.focus();
        controller.getSentenceProgress.mockReturnValue(0.8);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(400);
        });
        expect(mockView.renderer.next).not.toHaveBeenCalled();
      } finally {
        mockView.renderer.end = 0;
        mockView.renderer.next = vi.fn();
        vi.useRealTimers();
      }
    });

    it('does not move the view to the next section the voice starts', async () => {
      await setupAndCaptureHighlightHandler();
      const onSectionChange = vi.mocked(TTSController).mock.calls.at(-1)![4] as (
        index: number,
      ) => Promise<void>;
      mockView.renderer.goTo.mockClear();

      await act(async () => {
        await onSectionChange(0);
      });
      expect(mockView.renderer.goTo).not.toHaveBeenCalled();

      editor.blur();
      await act(async () => {
        await onSectionChange(0);
      });
      expect(mockView.renderer.goTo).toHaveBeenCalledTimes(1);
    });

    it('keeps following while a text field that is not a note editor has focus', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });
      const templateField = document.createElement('textarea');
      document.body.appendChild(templateField);
      templateField.focus();

      try {
        await act(async () => {
          handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
        });

        expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledTimes(1);
      } finally {
        templateField.remove();
      }
    });

    it('follows again once the note editor loses focus', async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });
      editor.blur();

      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });

      expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledTimes(1);
    });
  });

  // The hold is for editors a page turn takes away: the note popup closes on
  // relocation. The Notebook stays open beside the page, and the book no
  // longer takes the caret from a text field, so the page keeps up with the
  // voice while it is typed in (#7663).
  describe('which note editors hold the view (#7663)', () => {
    const followMark = async () => {
      const handler = await setupAndCaptureHighlightHandler();
      mockView.resolveCFI.mockReturnValue({ index: 0, anchor: () => new Range() });
      await act(async () => {
        handler(new CustomEvent('tts-highlight-mark', { detail: { cfi: 'epubcfi(/6/4!/4/2)' } }));
      });
    };

    it('turns the page with the voice while the Notebook is typed in', async () => {
      useNotebookDocumentStore.getState().hydrate('book', '', null);
      render(
        <NotebookEditor
          bookKey='book-1'
          handleOpenAnnotations={vi.fn()}
          excerpts={[]}
          onDeleteExcerpt={vi.fn()}
        />,
      );
      const notebook = await screen.findByRole('textbox', { name: 'Notebook' });
      notebook.focus();
      expect(document.activeElement).toBe(notebook);

      await followMark();

      expect(mockView.renderer.scrollToAnchor).toHaveBeenCalledTimes(1);
    });

    it('holds the view while the note popup is typed in', async () => {
      render(<AnnotationNoteEditor value='' onSave={vi.fn()} onCancel={vi.fn()} />);
      expect(document.activeElement?.localName).toBe('textarea');

      await followMark();

      expect(mockView.renderer.scrollToAnchor).not.toHaveBeenCalled();
    });
  });
});

describe('useTTSControl background session lifecycle', () => {
  type ControllerMock = {
    shutdown: ReturnType<typeof vi.fn>;
    detachView: ReturnType<typeof vi.fn>;
    attachView: ReturnType<typeof vi.fn>;
    terminated: boolean;
    state: string;
  };

  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockSessionManager.claim.mockClear();
    mockSessionManager.detach.mockClear();
    mockSessionManager.release.mockClear();
    mockSessionManager.adopt.mockClear();
    mockSessionManager.stopActive.mockClear();
    mockSessionManager.stopController.mockClear();
    mockSessionManager.addEventListener.mockClear();
    mockSessionManager.removeEventListener.mockClear();
    mockSessionManager.getSessionByHash.mockReturnValue(null);
    mockSessionManager.getActiveSession.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
  });

  const startSession = async () => {
    render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    return ttsControllerInstances[0] as ControllerMock;
  };

  it('claims the session at controller birth', async () => {
    await startSession();
    expect(mockSessionManager.claim).toHaveBeenCalledWith(
      'book-1',
      ttsControllerInstances[0],
      expect.objectContaining({ bookKey: 'book-1', title: 'T', nameBookWithAuthor: true }),
    );
  });

  it('unmount while the session lives transfers ownership (detach, no shutdown)', async () => {
    const controller = await startSession();
    controller.state = 'playing';
    controller.terminated = false;
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-1',
      controller,
    });
    cleanup(); // unmounts the hook
    expect(mockSessionManager.detach).toHaveBeenCalledWith('book');
    expect(controller.shutdown).not.toHaveBeenCalled();
  });

  it('unmount after termination delegates the joinable controller teardown', async () => {
    const controller = await startSession();
    controller.terminated = true;
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-1',
      controller,
    });
    cleanup();
    expect(mockSessionManager.stopController).toHaveBeenCalledWith('book', controller, 'user');
  });

  it('tts-close-book detaches a live session; tts-stop stays a hard stop', async () => {
    const controller = await startSession();
    controller.terminated = false;
    await act(async () => {
      await eventDispatcher.dispatch('tts-close-book', { bookKey: 'book-1' });
    });
    expect(mockSessionManager.detach).toHaveBeenCalledWith('book');
    expect(controller.shutdown).not.toHaveBeenCalled();

    await act(async () => {
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(mockSessionManager.stopController).toHaveBeenCalledWith('book', controller, 'user');
  });

  it('ignores a stopped event for the controller another reader replaced', async () => {
    const controller = await startSession();
    const listener = mockSessionManager.addEventListener.mock.calls.find(
      ([event]) => event === 'session-changed',
    )?.[1] as ((event: Event) => void) | undefined;
    expect(listener).toBeDefined();

    act(() => {
      listener!(
        new CustomEvent('session-changed', {
          detail: {
            reason: 'stopped',
            session: { bookHash: 'other', bookKey: 'other-r1', controller: {} },
          },
        }),
      );
    });
    await act(async () => {
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
    });

    expect(mockSessionManager.stopController).toHaveBeenCalledWith('book', controller, 'user');
  });

  it('mounting a book stops an active session of a different, unmounted book', async () => {
    mockSessionManager.getActiveSession.mockReturnValue({
      bookHash: 'otherhash',
      bookKey: 'otherhash-r9',
      controller: {},
    });
    render(<Harness />);
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(mockSessionManager.stopActive).toHaveBeenCalledWith('replaced');
  });

  const makeLiveController = () => ({
    kind: 'tts',
    state: 'playing',
    terminated: false,
    isViewAttached: false,
    shutdown: vi.fn(),
    detachView: vi.fn(),
    attachView: vi.fn().mockResolvedValue(undefined),
    getSpeakingLang: vi.fn().mockReturnValue('en'),
    getCurrentHighlightCfi: vi.fn().mockReturnValue(null),
    getCurrentPlaybackCfi: vi.fn().mockReturnValue(null),
    getSectionIndex: vi.fn().mockReturnValue(0),
    isSoundingSentenceOnScreen: vi.fn().mockReturnValue(false),
    getSpokenSentence: vi.fn().mockReturnValue(null),
    updateHighlightOptions: vi.fn(),
    setHighlightGranularity: vi.fn(),
    setHideTextAhead: vi.fn(),
    setSkipInlineAnnotations: vi.fn(),
    setSkipEmbeddedTranslation: vi.fn(),
    setCustomTTSServices: vi.fn(),
    drawLoopRange: vi.fn(),
    getVoiceId: vi.fn().mockReturnValue(''),
    setTargetLang: vi.fn(),
    setLang: vi.fn(),
    setRate: vi.fn(),
    pause: vi.fn().mockResolvedValue(true),
    resume: vi.fn().mockResolvedValue(true),
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    forward: vi.fn().mockResolvedValue(undefined),
    backward: vi.fn().mockResolvedValue(undefined),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    redispatchPosition: vi.fn(),
    usesAudioTransport: vi.fn().mockReturnValue(false),
    stepsByPage: vi.fn().mockReturnValue(false),
    supportsLyrics: vi.fn().mockReturnValue(true),
    supportsNarrationTimeSkip: vi.fn().mockReturnValue(false),
    isBuffering: vi.fn().mockReturnValue(false),
  });

  it('adopts a live session for the same book without constructing a controller', async () => {
    const liveController = makeLiveController();
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-old',
      controller: liveController,
    });
    render(<Harness />);
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(ttsControllerInstances).toHaveLength(0); // no new controller
    expect(mockSessionManager.adopt).toHaveBeenCalledWith(
      'book-1',
      expect.objectContaining({ bookKey: 'book-1', nameBookWithAuthor: true }),
    );
    expect(liveController.attachView).toHaveBeenCalledWith(
      mockView,
      expect.objectContaining({ bookKey: 'book-1' }),
    );
    expect(liveController.setSkipInlineAnnotations).toHaveBeenCalledWith(false);
    expectRolesOf(liveController.attachView.mock.calls.at(-1)![1]);
  });

  // #7787: the engine resolves its voice on the first utterance, after the
  // clients report ready, and nothing announces it.
  it('picks up the voice the engine resolves once reading starts', async () => {
    vi.useFakeTimers();
    try {
      const liveController = makeLiveController();
      mockSessionManager.getSessionByHash.mockReturnValue({
        bookHash: 'book',
        bookKey: 'book-old',
        controller: liveController,
      });
      render(<ApiHarness />);
      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });
      expect(hookApi!.voiceId).toBe('');
      liveController.getVoiceId.mockReturnValue('en-US-AvaNeural');
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      expect(hookApi!.voiceId).toBe('en-US-AvaNeural');
    } finally {
      vi.useRealTimers();
    }
  });

  // A sheet opened as a new session starts must not take the last session's
  // voice before the next poll (#7787).
  it('clears the voice when a new session starts', async () => {
    const liveController = makeLiveController();
    liveController.getVoiceId.mockReturnValue('en-US-AvaNeural');
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-old',
      controller: liveController,
    });
    render(<ApiHarness />);
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(hookApi!.voiceId).toBe('en-US-AvaNeural');
    let speaking: Promise<unknown> | undefined;
    await act(async () => {
      speaking = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    // The new clients are still initializing.
    expect(pendingInitResolvers.length).toBeGreaterThan(0);
    expect(hookApi!.voiceId).toBe('');
    await act(async () => {
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await speaking;
    });
  });

  // Back from another route the reader remounts under the same book key; the
  // store still holds the previous, detached view until the new one opens.
  // Attaching to that one would draw every highlight off screen.
  it('waits for the view on screen instead of adopting into a detached one', async () => {
    const liveController = makeLiveController();
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-1',
      controller: liveController,
    });
    mockView.isConnected = false;
    try {
      render(<Harness />);
      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });
      expect(liveController.attachView).not.toHaveBeenCalled();

      mockView.isConnected = true;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(liveController.attachView).toHaveBeenCalledWith(
        mockView,
        expect.objectContaining({ bookKey: 'book-1' }),
      );
      expectRolesOf(liveController.attachView.mock.calls.at(-1)![1]);
    } finally {
      mockView.isConnected = true;
    }
  });

  // A PDF page's text comes with the drawn page. Attached before that, Read
  // Aloud reads a document of its own, and its marks fit nothing on the page.
  // Measuring a trimmed page holds the drawing back for longer (#4021).
  it('waits for the page of a PDF to be drawn before adopting', async () => {
    const liveController = makeLiveController();
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-1',
      controller: liveController,
    });
    const book = mockBookData.book as { format?: string };
    book.format = 'PDF';
    viewState.inited = false;
    try {
      const { rerender } = render(<Harness />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(liveController.attachView).not.toHaveBeenCalled();

      viewState.inited = true;
      rerender(<Harness />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(liveController.attachView).toHaveBeenCalledTimes(1);
    } finally {
      delete book.format;
      viewState.inited = true;
    }
  });

  // The sleep timer, or Stop on the lock screen, can end the session while the
  // book opens: a player for it would play nothing.
  it('leaves a session alone that ended while the book was opening', async () => {
    const liveController = makeLiveController();
    mockSessionManager.adopt.mockClear();
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-1',
      controller: liveController,
    });
    mockView.isConnected = false;
    try {
      render(<Harness />);
      mockSessionManager.getSessionByHash.mockReturnValue(null);
      mockView.isConnected = true;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(mockSessionManager.adopt).not.toHaveBeenCalled();
      expect(liveController.attachView).not.toHaveBeenCalled();
    } finally {
      mockView.isConnected = true;
    }
  });

  // Trim White Margins opens a PDF in a new view under a reader that stays
  // mounted, so nothing else tells Read Aloud to move over (#4021).
  it('follows the book into a new view once its page is drawn', async () => {
    const liveController = makeLiveController() as ReturnType<typeof makeLiveController> & {
      view?: unknown;
    };
    liveController.attachView.mockImplementation(async (view: unknown) => {
      liveController.view = view;
    });
    mockSessionManager.getSessionByHash.mockReturnValue({
      bookHash: 'book',
      bookKey: 'book-1',
      controller: liveController,
    });
    const settle = () =>
      act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });
    const newViewEvents = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const newView = { ...mockView, ...newViewEvents };
    try {
      const { rerender } = render(<Harness />);
      await settle();
      expect(liveController.attachView).toHaveBeenCalledTimes(1);

      Object.assign(viewState, { inited: false, view: newView });
      rerender(<Harness />);
      await settle();
      expect(liveController.attachView).toHaveBeenCalledTimes(1);

      viewState.inited = true;
      rerender(<Harness />);
      await settle();
      expect(liveController.attachView).toHaveBeenCalledTimes(2);
      expect(liveController.attachView).toHaveBeenLastCalledWith(
        newView,
        expect.objectContaining({ bookKey: 'book-1' }),
      );
      expect(newViewEvents.addEventListener).toHaveBeenCalledWith(
        'create-overlay',
        expect.any(Function),
      );
    } finally {
      Object.assign(viewState, { inited: true, view: null });
    }
  });
});

describe('useTTSControl gap control (handleSetSentenceGap / handleSupportsGapControl)', () => {
  let hookResult: ReturnType<typeof useTTSControl> | null = null;

  const CaptureHarness = () => {
    hookResult = useTTSControl({ bookKey: 'book-1' });
    return null;
  };

  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    hookResult = null;
    mockSessionManager.claim.mockClear();
    mockSessionManager.getSessionByHash.mockReturnValue(null);
    mockSessionManager.getActiveSession.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
  });

  const startSession = async () => {
    render(<CaptureHarness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    return ttsControllerInstances[0] as {
      setSentenceGap: ReturnType<typeof vi.fn>;
      supportsGapControl: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      state: string;
    };
  };

  // Both the player sheet's speed ruler and the RSVP overlay's `tts-set-rate`
  // land here, so deriving the pauses at this one funnel is what keeps them
  // from going stale against the rate they were scaled for (#5750).
  it('a rate change re-derives and persists both pauses', async () => {
    const controller = (await startSession()) as unknown as {
      setSentenceGap: ReturnType<typeof vi.fn>;
      setParagraphGap: ReturnType<typeof vi.fn>;
    };

    await act(async () => {
      hookResult!.handleSetRate(2);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

    expect(controller.setSentenceGap).toHaveBeenCalledWith(0.1);
    expect(controller.setParagraphGap).toHaveBeenCalledWith(0.2);
    expect(mockViewSettings.ttsSentenceGap).toBe(0.1);
    expect(mockViewSettings.ttsParagraphGap).toBe(0.2);
    expect(mockSettings.globalViewSettings.ttsSentenceGap).toBe(0.1);
    expect(mockSettings.globalViewSettings.ttsParagraphGap).toBe(0.2);
    expect(mockSaveSettings).toHaveBeenCalled();
  });

  // The RSVP overlay can set the rate before Read Aloud has ever started, and
  // it persists ttsRate either way. Skipping the derivation when there is no
  // controller yet would leave the stored pauses scaled for the old rate, to be
  // picked up by the next session — the exact staleness this funnel removes.
  it('derives the pauses even with no session running', async () => {
    mockViewSettings.ttsSentenceGap = 0.15;
    mockViewSettings.ttsParagraphGap = 0.3;
    render(<CaptureHarness />);

    await act(async () => {
      hookResult!.handleSetRate(1.5);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

    expect(mockViewSettings.ttsSentenceGap).toBe(0.12);
    expect(mockViewSettings.ttsParagraphGap).toBe(0.24);
  });

  it('the tts-set-rate bus re-derives the pauses too', async () => {
    const controller = (await startSession()) as unknown as {
      setSentenceGap: ReturnType<typeof vi.fn>;
      setParagraphGap: ReturnType<typeof vi.fn>;
    };

    await act(async () => {
      await eventDispatcher.dispatch('tts-set-rate', { bookKey: 'book-1', rate: 1.5 });
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

    expect(mockViewSettings.ttsRate).toBe(1.5);
    expect(controller.setSentenceGap).toHaveBeenCalledWith(0.12);
    expect(controller.setParagraphGap).toHaveBeenCalledWith(0.24);
  });
});

describe('useTTSControl quota toast', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockSessionManager.claim.mockClear();
    mockSessionManager.getSessionByHash.mockReturnValue(null);
    mockSessionManager.getActiveSession.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
  });

  const startSession = async () => {
    render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  };

  it('shows a toast when the premium TTS quota is exceeded', async () => {
    await startSession();
    const controller = ttsControllerInstances[0] as {
      addEventListener: ReturnType<typeof vi.fn>;
    };
    const call = controller.addEventListener.mock.calls.find(
      (args: unknown[]) => args[0] === 'tts-quota-exceeded',
    );
    expect(call).toBeDefined();
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    (call![1] as () => void)();
    expect(dispatchSpy).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
    dispatchSpy.mockRestore();
  });
});

describe('useTTSControl overlay recording', () => {
  const audiobook = {
    version: 1 as const,
    files: [{ id: 'f0', name: 'book.m4b', path: 'book-1/audiobook/book.m4b', duration: 60 }],
    chapters: [{ id: 'f0:0', fileId: 'f0', label: 'Ch 1', start: 0, end: 60 }],
    mappings: [],
    createdAt: 100,
  };

  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockLoadOverlayRecording.mockClear();
    mockSessionManager.claim.mockClear();
    mockSessionManager.getSessionByHash.mockReturnValue(null);
    mockSessionManager.getActiveSession.mockReturnValue(null);
    (mockBookData as { config?: unknown }).config = { audiobook };
  });

  afterEach(() => {
    delete (mockBookData as { config?: unknown }).config;
    cleanup();
  });

  // An audio-stripped ebook paired with its audiobook reads it with highlights.
  it('looks for the recording in the audiobook paired with the book', async () => {
    render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    const controller = ttsControllerInstances[0] as {
      loadOverlayRecording: (askServer: boolean) => Promise<unknown>;
    };
    await controller.loadOverlayRecording(false);

    expect(mockLoadOverlayRecording).toHaveBeenCalledWith(
      expect.anything(),
      mockBookData.book,
      mockView.book,
      audiobook,
      false,
    );
  });
});

describe('useTTSControl narration that cannot be used (#9711)', () => {
  interface NarrationToast {
    message: string;
    type: string;
    action?: { label: string; onClick: () => void };
  }
  interface FakeController {
    narrationProblem: string | null;
    isViewAttached: boolean;
    retryNarration: ReturnType<typeof vi.fn>;
    setVoice: ReturnType<typeof vi.fn>;
    speak: ReturnType<typeof vi.fn>;
  }
  let toasts: NarrationToast[];
  const onToast = (event: CustomEvent) => {
    toasts.push(event.detail as NarrationToast);
  };

  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockSessionManager.getSessionByHash.mockReturnValue(null);
    mockSessionManager.getActiveSession.mockReturnValue(null);
    toasts = [];
    eventDispatcher.on('toast', onToast);
  });

  afterEach(() => {
    eventDispatcher.off('toast', onToast);
    narrationState.problem = null;
    narrationState.active = false;
    delete (mockBookData as { config?: unknown }).config;
    cleanup();
  });

  const start = async () => {
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    return ttsControllerInstances.at(-1) as FakeController;
  };
  const stop = () =>
    act(async () => {
      await eventDispatcher.dispatch('tts-stop', { bookKey: 'book-1' });
    });
  const pressRetry = () =>
    act(async () => {
      toasts.at(-1)!.action!.onClick();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

  it('starts with another voice and says why', async () => {
    narrationState.problem = 'bookorbit-sign-in';
    render(<Harness />);
    const controller = await start();

    expect(controller.speak).toHaveBeenCalled();
    expect(toasts).toEqual([
      {
        type: 'warning',
        message:
          'Narration unavailable, reading with another voice\nCould not sign in to BookOrbit for audiobooks',
      },
    ]);
  });

  it('offers a retry when BookOrbit cannot be reached', async () => {
    narrationState.problem = 'bookorbit-unreachable';
    render(<Harness />);
    await start();
    expect(toasts).toMatchObject([
      {
        type: 'warning',
        message:
          'Narration unavailable, reading with another voice\nUnable to connect to {{server}}',
        action: { label: 'Retry' },
      },
    ]);
  });

  it('says nothing for a book with nothing wrong', async () => {
    render(<Harness />);
    await start();
    expect(toasts).toEqual([]);
  });

  it('says that the audiobook plays without highlights when its chapters are mapped', async () => {
    narrationState.problem = 'not-loaded';
    narrationState.active = true;
    render(<Harness />);
    await start();
    // The chapters are what plays now, so there is no voice to switch from.
    expect(toasts).toEqual([
      { type: 'warning', message: 'Playing the audiobook without text highlighting' },
    ]);
  });

  // The device's own player plays the chapters of a format the web view can't.
  it('does not call the format unplayable while the audiobook plays', async () => {
    narrationState.problem = 'codec';
    narrationState.active = true;
    render(<Harness />);
    await start();
    expect(toasts[0]!.message).toBe('Playing the audiobook without text highlighting');
  });

  it('switches to the narration when a retry finds it, and says so again when it does not', async () => {
    narrationState.problem = 'abs-unreachable';
    render(<Harness />);
    const controller = await start();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.action?.label).toBe('Retry');

    await pressRetry();
    expect(controller.setVoice).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(2);

    controller.retryNarration.mockImplementation(async () => {
      controller.narrationProblem = null;
      return true;
    });
    await pressRetry();
    expect(controller.setVoice).toHaveBeenCalledWith('media-overlay', 'en');
    expect(toasts).toHaveLength(2);
  });

  it('drops a retry once Read Aloud was stopped or the book closed', async () => {
    narrationState.problem = 'abs-unreachable';
    render(<Harness />);
    const closed = await start();
    closed.retryNarration.mockResolvedValue(true);
    closed.isViewAttached = false;
    await pressRetry();
    expect(closed.setVoice).not.toHaveBeenCalled();

    closed.isViewAttached = true;
    await stop();
    await pressRetry();
    expect(closed.setVoice).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
  });

  it('says that a retry found the audiobook, but without highlights', async () => {
    // Its own audiobook: the reason is said once for each.
    (mockBookData as { config?: unknown }).config = { audiobook: { createdAt: 9734 } };
    narrationState.problem = 'abs-unreachable';
    render(<Harness />);
    const controller = await start();
    controller.retryNarration.mockImplementation(async () => {
      controller.narrationProblem = 'other-length';
      return true;
    });
    await pressRetry();
    expect(controller.setVoice).toHaveBeenCalledOnce();
    expect(toasts.at(-1)).toEqual({
      type: 'warning',
      message:
        "Playing the audiobook without text highlighting\nThe audiobook's length doesn't match this book's narration",
    });
  });

  it('keeps a voice picked while the retry was looking', async () => {
    narrationState.problem = 'abs-unreachable';
    render(<ApiHarness />);
    const controller = await start();
    let answer = (_found: boolean) => {};
    controller.retryNarration.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await pressRetry();
    await act(async () => {
      await hookApi!.handleSetVoice('en-US-AvaNeural', 'en');
    });
    await act(async () => {
      answer(true);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(controller.setVoice.mock.calls).toEqual([['en-US-AvaNeural', 'en']]);
  });

  // Voice changes run at most once every 3 s: a second pick waits its turn.
  it('keeps a voice picked during the retry that is still waiting its turn', async () => {
    throttling.real = true;
    try {
      narrationState.problem = 'abs-unreachable';
      render(<ApiHarness />);
      const controller = await start();
      let answer = (_found: boolean) => {};
      controller.retryNarration.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      vi.useFakeTimers();
      await act(async () => {
        hookApi!.handleSetVoice('en-US-AriaNeural', 'en');
      });
      await pressRetry();
      await act(async () => {
        hookApi!.handleSetVoice('en-US-AvaNeural', 'en');
        answer(true);
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(controller.setVoice.mock.calls).toEqual([
        ['en-US-AriaNeural', 'en'],
        ['en-US-AvaNeural', 'en'],
      ]);
    } finally {
      vi.useRealTimers();
      throttling.real = false;
    }
  });

  // No retry can fix these, and the reader may well leave the book as it is.
  it('says once that the audiobook does not fit the book, and again for another audiobook', async () => {
    narrationState.problem = 'other-length';
    render(<Harness />);
    await start();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.action).toBeUndefined();
    await stop();
    await start();
    expect(toasts).toHaveLength(1);

    await stop();
    (mockBookData as { config?: unknown }).config = { audiobook: { createdAt: 2 } };
    await start();
    expect(toasts).toHaveLength(2);
  });
});

describe('useTTSControl hide text ahead (#8715)', () => {
  beforeEach(() => {
    ttsControllerInstances.length = 0;
    pendingInitResolvers.length = 0;
    mockSessionManager.getSessionByHash.mockReturnValue(null);
    mockSessionManager.getActiveSession.mockReturnValue(null);
    (mockViewSettings as { ttsHideTextAhead?: boolean }).ttsHideTextAhead = true;
  });

  afterEach(() => {
    delete (mockViewSettings as { ttsHideTextAhead?: boolean }).ttsHideTextAhead;
    cleanup();
  });

  it('forwards ttsHideTextAhead and mask options to TTSController on speak', async () => {
    render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    const controller = ttsControllerInstances[0] as { setHideTextAhead: ReturnType<typeof vi.fn> };
    expect(controller.setHideTextAhead).toHaveBeenCalledWith(true, expect.any(Object));
  });

  // A PDF page's filters follow the mode, even where both modes share a background.
  it('redraws the mask when the theme switches between light and dark', async () => {
    const { rerender } = render(<Harness />);
    await act(async () => {
      const p = eventDispatcher.dispatch('tts-speak', { bookKey: 'book-1' });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      while (pendingInitResolvers.length > 0) pendingInitResolvers.shift()!();
      await p;
    });
    const controller = ttsControllerInstances[0] as { setHideTextAhead: ReturnType<typeof vi.fn> };
    controller.setHideTextAhead.mockClear();
    theme.isDarkMode = true;
    try {
      rerender(<Harness />);
      expect(controller.setHideTextAhead).toHaveBeenCalledWith(true, expect.any(Object));
    } finally {
      theme.isDarkMode = false;
    }
  });
});
