// @vitest-environment happy-dom
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { TTSController } from '@/services/tts/TTSController';
import type { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import type { TTSGranularity } from '@/services/tts/types';
import type { FoliateView } from '@/types/view';
import { AHEAD_MASK_KEY } from '@/utils/aheadMask';

const mockState = vi.hoisted(() => ({
  speakEvents: [] as TTSMessageEvent[],
  highlightFn: null as ((range: Range) => void) | null,
  activeRange: null as Range | null,
}));

function createMockClient(name: string): TTSClient {
  return {
    name,
    initialized: false,
    init: vi.fn().mockResolvedValue(true),
    shutdown: vi.fn().mockResolvedValue(undefined),
    speak: vi.fn().mockImplementation(async function* (): AsyncGenerator<TTSMessageEvent> {
      for (const ev of mockState.speakEvents) {
        yield ev;
      }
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
    getCapabilities: vi.fn().mockReturnValue({
      wordBoundaries: false,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
    }),
    getVoiceId: vi.fn().mockReturnValue('voice-1'),
    getSpeakingLang: vi.fn().mockReturnValue('en'),
  };
}

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, createMockClient('web'));
  }),
}));

vi.mock('@/services/tts/EdgeTTSClient', () => ({
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, createMockClient('edge'), {
      setSentenceGap: vi.fn(),
      setParagraphGap: vi.fn(),
    });
  }),
}));

vi.mock('@/services/tts/NativeTTSClient', () => ({
  NativeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, createMockClient('native'));
  }),
}));

vi.mock('foliate-js/overlayer.js', () => ({
  Overlayer: {
    highlight: vi.fn(),
  },
}));

vi.mock('foliate-js/tts.js', () => ({
  TTS: vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    _doc: Document,
    _walker: unknown,
    _nodeFilter: unknown,
    highlight: (range: Range) => void,
  ) {
    mockState.highlightFn = highlight;
    Object.assign(this, {
      start: vi.fn().mockReturnValue('<speak><mark name="0"/>Read</speak>'),
      resume: vi.fn().mockReturnValue('<speak><mark name="0"/>Read</speak>'),
      next: vi.fn().mockReturnValue(undefined),
      prev: vi.fn().mockReturnValue(undefined),
      from: vi.fn().mockReturnValue('<speak><mark name="0"/>Read</speak>'),
      setMark: vi.fn(() => {
        if (mockState.activeRange) highlight(mockState.activeRange);
        return mockState.activeRange;
      }),
      getLastRange: vi.fn(() => mockState.activeRange),
      doc: null,
    });
  }),
}));

vi.mock('@/utils/ssml', () => ({
  filterSSMLWithLang: vi.fn((ssml: string) => ssml),
  parseSSMLMarks: vi.fn(() => ({
    plainText: 'Read',
    marks: [{ offset: 0, name: '0', text: 'Read', language: 'en' }],
  })),
  truncateSSMLAfterMark: vi.fn((ssml: string) => ssml),
}));

vi.mock('@/utils/lang', () => ({
  isValidLang: vi.fn(() => true),
  isCJKLang: vi.fn(() => false),
}));

describe('TTSController hide-text-ahead', () => {
  let overlayer: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
  let view: FoliateView;
  let controller: TTSController;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockState.speakEvents = [];
    mockState.highlightFn = null;

    document.body.innerHTML = '';
    document.body.removeAttribute('style');
    const text = document.createTextNode('Read Unread');
    document.body.append(text);
    const activeRange = document.createRange();
    activeRange.setStart(text, 0);
    activeRange.setEnd(text, 4);
    mockState.activeRange = activeRange;

    overlayer = { add: vi.fn(), remove: vi.fn() };
    view = {
      book: {
        sections: [
          { id: 's0', linear: 'yes', createDocument: vi.fn().mockResolvedValue(document) },
        ],
        rendition: { layout: 'reflowable' },
      },
      renderer: {
        primaryIndex: 0,
        getContents: vi.fn().mockReturnValue([{ doc: document, index: 0, overlayer }]),
        scrollToAnchor: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      language: { isCJK: false, canonical: 'en' },
      lastLocation: { range: undefined },
      getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
      resolveCFI: vi.fn().mockReturnValue({ anchor: () => activeRange }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as FoliateView;

    controller = new TTSController(null, view, false);
    await controller.init();
  });

  test('applies ahead mask before highlight when enabled, updates on color change, and clears when disabled', async () => {
    controller.setHideTextAhead(true, '#102030');
    expect(controller.hideTextAhead).toBe(true);
    expect(controller.aheadMaskColor).toBe('#102030');

    // Initialize TTS instance via start(), which registers the highlighter callback
    await controller.initViewTTS();
    expect(mockState.highlightFn).toBeTypeOf('function');

    // Triggering the highlighter should add AHEAD_MASK_KEY before tts-highlight
    mockState.highlightFn!(mockState.activeRange!);
    const addKeys = overlayer.add.mock.calls.map((c) => c[0]);
    expect(addKeys).toEqual([AHEAD_MASK_KEY, 'tts-highlight']);
    expect((overlayer.add.mock.calls[0]![1] as Range).toString()).toBe(' Unread');
    expect(overlayer.add.mock.calls[0]![3]).toEqual({
      color: '#102030',
      getExtraRects: expect.any(Function),
    });

    // Calling setHideTextAhead with identical values is a no-op
    overlayer.add.mockClear();
    controller.setHideTextAhead(true, '#102030', false);
    expect(overlayer.add).not.toHaveBeenCalled();

    // Changing mask color while active re-applies highlight + mask with new color
    overlayer.add.mockClear();
    controller.setHideTextAhead(true, '#abcdef');
    const updatedAhead = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(updatedAhead).toBeTruthy();
    expect(updatedAhead![3]).toEqual({
      color: '#abcdef',
      getExtraRects: expect.any(Function),
    });

    // Disabling hideTextAhead clears the active ahead mask immediately
    overlayer.remove.mockClear();
    controller.setHideTextAhead(false);
    expect(overlayer.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);

    // Calling shutdown() when mask is already cleared does not redundantly remove AHEAD_MASK_KEY
    overlayer.remove.mockClear();
    await controller.shutdown();
    expect(overlayer.remove).not.toHaveBeenCalledWith(AHEAD_MASK_KEY);
  });

  test('preserves ahead mask on stop(false) (pause/suspend) and clears it on shutdown()', async () => {
    controller.setHideTextAhead(true, '#222222');
    await controller.initViewTTS();
    mockState.highlightFn!(mockState.activeRange!);
    expect(overlayer.add).toHaveBeenCalledWith(
      AHEAD_MASK_KEY,
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ color: '#222222' }),
    );

    // Pausing / stop(false) keeps the ahead mask visible
    overlayer.remove.mockClear();
    await controller.stop(false);
    expect(overlayer.remove).not.toHaveBeenCalledWith(AHEAD_MASK_KEY);

    // Shutting down the owning controller clears the ahead mask
    await controller.shutdown();
    expect(overlayer.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);
  });

  test('applies ahead mask on sentence mark even when sentenceTint is false (E-ink)', async () => {
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: true,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
    });
    controller.setHighlightGranularity('word');
    controller.sentenceTint = false;
    controller.setHideTextAhead(true, '#fafafa');
    await controller.initViewTTS();
    overlayer.add.mockClear();

    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Read', language: 'en' });
    const maskCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(maskCall).toBeTruthy();
    expect(maskCall![3]).toEqual({
      color: '#fafafa',
      getExtraRects: expect.any(Function),
    });
    expect(overlayer.add.mock.calls.some((c) => c[0] === 'tts-sentence')).toBe(false);
  });

  test('uses white mask on unstyled PDFs when unstyledPdf is true', async () => {
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    document.body.append(textLayer);

    controller.setHideTextAhead(true, '#112233', true);
    await controller.initViewTTS();
    overlayer.add.mockClear();
    mockState.highlightFn!(mockState.activeRange!);

    const maskCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(maskCall).toBeTruthy();
    expect(maskCall![3]).toEqual({
      color: '#ffffff',
      getExtraRects: expect.any(Function),
    });
  });

  test('supports word-level ahead mask without #drawSentenceTint overwrite, unstyledPdf-only toggle, forceReapply, and unattached guard', async () => {
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: true,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
    });
    controller.setHighlightGranularity('word');
    controller.setHideTextAhead(true, '#fafafa');
    await controller.initViewTTS();

    // Word boundary event on a multi-word sentence triggers dispatchSpeakWord -> #wordHighlightActive = true
    const fullText = document.body.firstChild as Text;
    const wordRange = document.createRange();
    wordRange.setStart(fullText, 0);
    wordRange.setEnd(fullText, 4); // "Read"
    const sentenceRange = document.createRange();
    sentenceRange.setStart(fullText, 0);
    sentenceRange.setEnd(fullText, 11); // "Read Unread"
    mockState.activeRange = sentenceRange;
    vi.spyOn(view, 'resolveCFI').mockImplementation(
      (cfi: string) =>
        ({
          anchor: () => (cfi.includes('word') ? wordRange : sentenceRange),
        }) as unknown as ReturnType<FoliateView['resolveCFI']>,
    );
    vi.spyOn(view, 'getCFI').mockImplementation((_idx: number, r?: Range) =>
      r && r.toString() === 'Read' ? 'word-cfi' : 'sentence-cfi',
    );

    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Read Unread', language: 'en' });
    controller.prepareSpeakWords(['Read', 'Unread']);
    overlayer.add.mockClear();
    controller.dispatchSpeakWord(0);
    const wordMaskCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(wordMaskCall).toBeTruthy();
    expect((wordMaskCall![1] as Range).toString()).toBe(' Unread');

    // reapplyCurrentHighlight() must keep word-level mask without #drawSentenceTint overwriting it
    overlayer.add.mockClear();
    controller.reapplyCurrentHighlight();
    const maskCalls = overlayer.add.mock.calls.filter((c) => c[0] === AHEAD_MASK_KEY);
    expect(maskCalls).toHaveLength(1);
    expect((maskCalls[0]![1] as Range).toString()).toBe(' Unread');

    // Toggling only unstyledPdf re-applies
    overlayer.add.mockClear();
    controller.setHideTextAhead(true, '#fafafa', true);
    expect(overlayer.add.mock.calls.some((c) => c[0] === AHEAD_MASK_KEY)).toBe(true);

    // forceReapply=true re-applies even with identical args
    overlayer.add.mockClear();
    controller.setHideTextAhead(true, '#fafafa', true, true);
    expect(overlayer.add.mock.calls.some((c) => c[0] === AHEAD_MASK_KEY)).toBe(true);

    // Calling setHideTextAhead after detach (#attached === false) does not throw or touch overlayer
    controller.detachView();
    overlayer.add.mockClear();
    overlayer.remove.mockClear();
    controller.setHideTextAhead(true, '#111111', false, true);
    controller.setHideTextAhead(false);
    expect(overlayer.add).not.toHaveBeenCalled();
    expect(overlayer.remove).not.toHaveBeenCalled();
  });

  test('uses #000000 mask on inverted dark PDFs and preserves word-level mask while playing', async () => {
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    document.body.append(textLayer);

    controller.setHideTextAhead(true, '#222222', false, false, true);
    await controller.initViewTTS();
    overlayer.add.mockClear();
    mockState.highlightFn!(mockState.activeRange!);
    const pdfCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(pdfCall).toBeTruthy();
    expect(pdfCall![3].color).toBe('#000000');

    // Playing state with wordBoundaries preserves word-level mask on reapplyCurrentHighlight()
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: true,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
    });
    controller.setHighlightGranularity('word');
    const fullText = document.body.firstChild as Text;
    fullText.data = 'Read Unread Tail';
    const wordRange = document.createRange();
    wordRange.setStart(fullText, 0);
    wordRange.setEnd(fullText, 4);
    const sentenceRange = document.createRange();
    sentenceRange.setStart(fullText, 0);
    sentenceRange.setEnd(fullText, 11);
    mockState.activeRange = sentenceRange;
    vi.spyOn(view, 'resolveCFI').mockImplementation(
      (cfi: string) =>
        ({
          anchor: () => (cfi.includes('word') ? wordRange : sentenceRange),
        }) as unknown as ReturnType<FoliateView['resolveCFI']>,
    );
    vi.spyOn(view, 'getCFI').mockImplementation((_idx: number, r?: Range) =>
      r && r.toString() === 'Read' ? 'word-cfi' : 'sentence-cfi',
    );
    controller.state = 'playing';
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Read Unread', language: 'en' });
    controller.prepareSpeakWords(['Read', 'Unread']);

    overlayer.add.mockClear();
    controller.reapplyCurrentHighlight();
    const preWordMasks = overlayer.add.mock.calls.filter((c) => c[0] === AHEAD_MASK_KEY);
    expect(preWordMasks).toHaveLength(1);
    expect((preWordMasks[0]![1] as Range).toString()).toBe(' Tail');

    controller.dispatchSpeakWord(0);

    overlayer.add.mockClear();
    controller.reapplyCurrentHighlight();
    const playingMasks = overlayer.add.mock.calls.filter((c) => c[0] === AHEAD_MASK_KEY);
    expect(playingMasks).toHaveLength(1);
    expect((playingMasks[0]![1] as Range).toString()).toBe(' Unread Tail');
  });

  test('uses overlay-blended mask color when overlayDarkPdf is true and reapplies on pdfStyleChanged', async () => {
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    textLayer.setAttribute('data-main-rotation', '0');
    document.body.append(textLayer);
    document.body.style.backgroundColor = 'rgb(30, 30, 30)';

    controller.setHideTextAhead(true, '#1e1e1e', false, false, false, true);
    await controller.initViewTTS();
    overlayer.add.mockClear();
    mockState.highlightFn!(mockState.activeRange!);
    const overlayCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(overlayCall).toBeTruthy();
    expect(overlayCall![3].color).toBe('#3c3c3c');

    overlayer.add.mockClear();
    controller.setHideTextAhead(true, '#1e1e1e', false, false, true, false);
    const invertedCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(invertedCall).toBeTruthy();
    expect(invertedCall![3].color).toBe('#000000');
    document.body.style.backgroundColor = '';
  });

  test('attachView resets stale word-level range so reapplyCurrentHighlight does not reuse it', async () => {
    controller.setHideTextAhead(true, '#ffffff', false);
    await controller.initViewTTS();
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: true,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
    });
    controller.setHighlightGranularity('word');
    const fullText = document.body.firstChild as Text;
    const sentenceRange = document.createRange();
    sentenceRange.setStart(fullText, 0);
    sentenceRange.setEnd(fullText, fullText.data.length);
    mockState.activeRange = sentenceRange;
    const wordRange = document.createRange();
    wordRange.setStart(fullText, 0);
    wordRange.setEnd(fullText, 4);
    vi.spyOn(view, 'resolveCFI').mockReturnValue({
      anchor: () => wordRange,
    } as unknown as ReturnType<FoliateView['resolveCFI']>);
    vi.spyOn(view, 'getCFI').mockReturnValue('word-cfi');

    controller.state = 'playing';
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Read Unread', language: 'en' });
    controller.prepareSpeakWords(['Read', 'Unread']);
    controller.dispatchSpeakWord(0);

    const { Window } = await import('happy-dom');
    const newDoc = new Window().document as unknown as Document;
    newDoc.body.textContent = 'Fresh section';
    const newText = newDoc.body.firstChild as Text;
    const newSentenceRange = newDoc.createRange();
    newSentenceRange.setStart(newText, 0);
    newSentenceRange.setEnd(newText, 5);
    const newOverlayer = { add: vi.fn(), remove: vi.fn() };
    const newGetCFI = vi.fn().mockReturnValue('new-cfi');
    const newView = {
      ...view,
      getCFI: newGetCFI,
      resolveCFI: vi.fn().mockReturnValue({
        anchor: (targetDoc?: Document) => {
          if (targetDoc === newDoc) {
            mockState.activeRange = newSentenceRange;
            return newSentenceRange;
          }
          return wordRange;
        },
      }),
      renderer: {
        getContents: () => [{ index: 0, doc: newDoc, overlayer: newOverlayer }],
      },
      tts: null,
    } as unknown as FoliateView;

    await controller.attachView(newView, {
      bookKey: 'test-book',
    });

    expect(
      newGetCFI.mock.calls.some(
        (c) => c[1] !== sentenceRange && (c[1] as Range).startContainer === fullText,
      ),
    ).toBe(false);
    const newAheadCall = newOverlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(newAheadCall).toBeTruthy();
    expect((newAheadCall![1] as Range).startContainer).toBe(newText);
  });

  test('mid-sentence setHighlightGranularity transitions keep highlight and ahead mask synchronized', async () => {
    controller.setHideTextAhead(true, '#ffffff', false);
    await controller.initViewTTS();
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: true,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
    });
    controller.setHighlightGranularity('word');
    const fullText = document.body.firstChild as Text;
    const sentenceRange = document.createRange();
    sentenceRange.setStart(fullText, 0);
    sentenceRange.setEnd(fullText, 4);
    mockState.activeRange = sentenceRange;
    vi.spyOn(view, 'resolveCFI').mockReturnValue({
      anchor: () => sentenceRange,
    } as unknown as ReturnType<FoliateView['resolveCFI']>);
    vi.spyOn(view, 'getCFI').mockReturnValue('sentence-cfi');

    controller.state = 'playing';
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Read', language: 'en' });
    controller.prepareSpeakWords(['Re', 'ad']);
    controller.dispatchSpeakWord(0);

    // Switching word -> sentence mid-sentence resets word state and draws full sentence highlight
    overlayer.add.mockClear();
    controller.setHighlightGranularity('sentence');
    const sentenceCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(sentenceCall).toBeTruthy();
    expect((sentenceCall![1] as Range).startOffset).toBe(4);

    // Further word boundary events are ignored in sentence mode
    overlayer.add.mockClear();
    controller.dispatchSpeakWord(1);
    expect(overlayer.add).not.toHaveBeenCalled();

    // Switching sentence -> word mid-sentence reapplies sentence tint & ahead mask
    overlayer.add.mockClear();
    controller.setHighlightGranularity('word');
    expect(overlayer.add.mock.calls.some((c) => c[0] === AHEAD_MASK_KEY)).toBe(true);
  });

  test('word-mode dispatchSpeakMark collapses ahead-mask anchor to sentence start before first word boundary', async () => {
    controller.setHideTextAhead(true, '#ffffff', false);
    await controller.initViewTTS();
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: true,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
    });
    controller.setHighlightGranularity('word');
    const fullText = document.body.firstChild as Text;
    const sentenceRange = document.createRange();
    sentenceRange.setStart(fullText, 0);
    sentenceRange.setEnd(fullText, fullText.data.length);
    mockState.activeRange = sentenceRange;
    vi.spyOn(view, 'resolveCFI').mockReturnValue({
      anchor: () => sentenceRange,
    } as unknown as ReturnType<FoliateView['resolveCFI']>);
    vi.spyOn(view, 'getCFI').mockReturnValue('sentence-cfi');

    controller.state = 'playing';
    overlayer.add.mockClear();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Read Unread', language: 'en' });

    const aheadCall = overlayer.add.mock.calls.find((c) => c[0] === AHEAD_MASK_KEY);
    expect(aheadCall).toBeTruthy();
    expect((aheadCall![1] as Range).startOffset).toBe(0);
  });

  test('shutdown clears ahead mask before stop resolves and blocks late highlight redraws', async () => {
    controller.setHideTextAhead(true, '#ffffff', false);
    await controller.initViewTTS();
    mockState.highlightFn!(mockState.activeRange!);
    expect(overlayer.add.mock.calls.some((c) => c[0] === AHEAD_MASK_KEY)).toBe(true);

    let resolveStop!: () => void;
    vi.spyOn(controller, 'stop').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = resolve;
        }),
    );

    overlayer.remove.mockClear();
    overlayer.add.mockClear();
    const shutdownPromise = controller.shutdown();

    // Cleared synchronously before stop() resolves
    expect(overlayer.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);

    // Late highlight callbacks during/after shutdown must not re-apply the mask
    mockState.highlightFn!(mockState.activeRange!);
    controller.reapplyCurrentHighlight();
    expect(overlayer.add).not.toHaveBeenCalled();

    resolveStop();
    await shutdownPromise;
  });

  test('shutdown does not clear replacement view.tts installed while stop() is pending', async () => {
    controller.setHideTextAhead(true, '#ffffff', false);
    await controller.initViewTTS();
    mockState.highlightFn!(mockState.activeRange!);
    expect(overlayer.add.mock.calls.some((c) => c[0] === AHEAD_MASK_KEY)).toBe(true);

    let resolveStop!: () => void;
    vi.spyOn(controller, 'stop').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = resolve;
        }),
    );

    overlayer.remove.mockClear();
    const shutdownPromise = controller.shutdown();

    // Cleared synchronously before stop() resolves
    expect(overlayer.remove).toHaveBeenCalledWith(AHEAD_MASK_KEY);

    // Install a replacement TTS session on the shared view while stop() is pending
    const replacement = {} as FoliateView['tts'];
    view.tts = replacement;

    resolveStop();
    await shutdownPromise;

    expect(view.tts).toBe(replacement);
  });
});
