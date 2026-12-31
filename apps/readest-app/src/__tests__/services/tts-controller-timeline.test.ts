import { beforeEach, describe, expect, Mock, test, vi } from 'vitest';
import { clearGlosses } from '@/app/reader/utils/wordlensRuby';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import { getMeasuredDuration, recordMeasuredDuration } from '@/services/tts/ttsDuration';
import { parseSSMLMarks } from '@/utils/ssml';
import { FoliateView } from '@/types/view';
import type { SectionMark } from '@/services/tts/providers/cache';

// --- Heavy clients replaced with light fakes (same pattern as the main
// controller suite); foliate tts.js provides a REAL-shaped getSentences fake
// that yields ranges from a jsdom document.

const makeMockClient = (name: string): TTSClient => ({
  name,
  initialized: true,
  init: vi.fn().mockResolvedValue(true),
  shutdown: vi.fn().mockResolvedValue(undefined),
  speak: vi.fn().mockImplementation(async function* (): AsyncIterable<TTSMessageEvent> {
    yield { code: 'end', message: 'done' };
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
  getGranularities: vi.fn().mockReturnValue(['sentence']),
  getCapabilities: vi.fn().mockReturnValue({
    wordBoundaries: true,
    mediaClock: true,
    gapControl: true,
    liveRateChange: false,
  }),
  getVoiceId: vi.fn().mockReturnValue('timeline-ctrl-voice'),
  getSpeakingLang: vi.fn().mockReturnValue('en'),
  getChunkPosition: vi.fn().mockReturnValue(0.5),
});

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('web-speech'), {
      // Faithful to the real client: the OS renders the audio, so there is no
      // media clock — which is what gates the timeline and the scrubber.
      getCapabilities: vi.fn().mockReturnValue({
        wordBoundaries: false,
        mediaClock: false,
        gapControl: false,
        liveRateChange: false,
      }),
    });
  }),
}));

vi.mock('@/services/tts/EdgeTTSClient', () => ({
  // constants.ts imports this named const from the same module; the mock
  // factory replaces the whole module, so it must re-export it too.
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('edge-tts'));
  }),
}));

vi.mock('@/services/tts/NativeTTSClient', () => ({
  NativeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('native'));
  }),
}));

vi.mock('@/services/tts/TTSUtils', () => ({
  TTSUtils: {
    getPreferredClient: vi.fn().mockReturnValue('edge-tts'),
    setPreferredClient: vi.fn(),
    setPreferredVoice: vi.fn(),
    getPreferredVoice: vi.fn().mockReturnValue(null),
  },
}));

vi.mock('foliate-js/overlayer.js', () => ({
  Overlayer: { highlight: 'highlightFn' },
}));

// Sentences of the fake section; ends avoid foliate's short-word
// abbreviation merge so counts stay predictable.
const S0 = 'The opening sentence of the chapter reads aloud smoothly.';
const S1 = 'A following sentence continues the passage without pause.';
const S2 = 'The final sentence wraps the paragraph completely together.';

let sectionDoc: Document;
let sentenceRanges: Range[] = [];

const buildSectionDoc = () => {
  const parser = new DOMParser();
  sectionDoc = parser.parseFromString(
    `<!DOCTYPE html><html lang="en"><body><p id="p">${S0} ${S1} ${S2}</p></body></html>`,
    'text/html',
  );
  const textNode = sectionDoc.getElementById('p')!.firstChild!;
  const full = textNode.textContent!;
  sentenceRanges = [S0, S1, S2].map((s) => {
    const start = full.indexOf(s);
    const range = sectionDoc.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + s.length);
    return range;
  });
};

vi.mock('foliate-js/tts.js', () => ({
  TTS: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, {
      start: vi.fn().mockReturnValue('<speak>hello</speak>'),
      resume: vi.fn().mockReturnValue('<speak>hello</speak>'),
      // End-of-section after one paragraph so auto-advance terminates instead
      // of looping the controller forever in tests.
      next: vi.fn().mockReturnValue(undefined),
      prev: vi.fn().mockReturnValue(undefined),
      from: vi.fn().mockReturnValue('<speak>from</speak>'),
      setMark: vi.fn().mockImplementation(() => sentenceRanges[0]!.cloneRange()),
      getLastRange: vi.fn().mockImplementation(() => sentenceRanges[0]!.cloneRange()),
      doc: null,
    });
  }),
  getSentences: vi.fn().mockImplementation(function* () {
    for (let i = 0; i < sentenceRanges.length; i++) {
      yield { blockIndex: 0, markName: String(i), range: sentenceRanges[i]! };
    }
  }),
}));

vi.mock('foliate-js/text-walker.js', () => ({ textWalker: vi.fn() }));

vi.mock('@/utils/ssml', () => ({
  filterSSMLWithLang: vi.fn((ssml: string) => ssml),
  parseSSMLMarks: vi.fn(() => ({
    plainText: 'hello',
    marks: [{ offset: 0, name: '0', text: 'hello', language: 'en' }],
  })),
}));

vi.mock('@/utils/node', () => ({ createRejectFilter: vi.fn(() => () => 1) }));
vi.mock('@/utils/lang', () => ({
  isValidLang: vi.fn(() => true),
  isCJKLang: vi.fn(() => false),
}));

const makeView = () => {
  const contents = {
    doc: sectionDoc,
    index: 0,
    overlayer: { add: vi.fn(), remove: vi.fn() },
  };
  return {
    book: { sections: [{ createDocument: vi.fn().mockResolvedValue(sectionDoc) }] },
    renderer: { getContents: () => [contents], primaryIndex: 0 },
    language: { isCJK: false },
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
    getCFIProgress: vi.fn().mockResolvedValue({
      fraction: 0.05,
      section: { current: 4, total: 12 },
      location: { current: 2, next: 3, total: 30 },
      time: { section: 60, total: 900 },
    }),
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => sentenceRanges[0] }),
    tts: null,
  } as unknown as FoliateView;
};

describe('TTSController section timeline', () => {
  let controller: TTSController;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    buildSectionDoc();
    controller = new TTSController(null, makeView());
    await controller.init();
    await controller.initViewTTS(0);
  });

  test('ensureTimeline builds lazily for the edge client and caches per section', async () => {
    const timeline = await controller.ensureTimeline();
    expect(timeline).not.toBeNull();
    expect(timeline!.length).toBe(3);
    expect(await controller.ensureTimeline()).toBe(timeline);
  });

  test('getPlaybackInfo composes sentence position with the chunk clock', async () => {
    recordMeasuredDuration('timeline-ctrl-voice', S0, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S1, 6);
    await controller.ensureTimeline();
    // getLastRange resolves to sentence 0; client chunk position is 0.5s.
    const info = controller.getPlaybackInfo();
    expect(info).not.toBeNull();
    expect(info!.position).toBeCloseTo(0.5, 5);
    expect(info!.duration).toBeGreaterThan(10);
    expect(info!.measuredFraction).toBeGreaterThan(0);
  });

  test('getPlaybackInfo follows a voice the client resolved after the timeline was built', async () => {
    // A client whose voices load asynchronously reports no voice until its
    // first sentence plays; durations are recorded under the resolved one.
    vi.mocked(controller.ttsClient.getVoiceId).mockReturnValue('');
    await controller.ensureTimeline();
    recordMeasuredDuration('late-voice', S0, 4);
    recordMeasuredDuration('late-voice', S1, 6);
    vi.mocked(controller.ttsClient.getVoiceId).mockReturnValue('late-voice');
    expect(controller.getPlaybackInfo()!.measuredFraction).toBeGreaterThan(0);
  });

  test('getPlaybackInfo is null before the timeline is built (reserved-slot state)', () => {
    expect(controller.getPlaybackInfo()).toBeNull();
  });

  test('auto-advance starts from the live recording range after a stall', async () => {
    const tts = controller.view.tts!;
    const missed = '<speak><mark name="0"/>Missed paragraph.</speak>';
    const audible = '<speak><mark name="2"/>Audible paragraph.</speak>';
    vi.mocked(tts.next).mockReturnValueOnce(missed);
    vi.mocked(tts.from).mockReturnValueOnce(audible);
    const liveRange = sentenceRanges[2]!;
    controller.ttsClient.getPlaybackCatchUp = vi.fn().mockResolvedValue(liveRange);
    controller.state = 'playing';

    await controller.forward(false, true);

    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(audible, expect.any(AbortSignal)),
    );
    expect(tts.from).toHaveBeenCalledWith(liveRange);
    expect(controller.ttsClient.getPlaybackCatchUp).toHaveBeenCalledWith(
      missed,
      expect.any(AbortSignal),
    );
    expect(controller.ttsClient.speak).not.toHaveBeenCalledWith(missed, expect.any(AbortSignal));
  });

  test('pausing during recording catch-up waits for an explicit resume', async () => {
    const tts = controller.view.tts!;
    const missed = '<speak><mark name="0"/>Missed paragraph.</speak>';
    const audible = '<speak><mark name="2"/>Audible paragraph.</speak>';
    vi.mocked(tts.next).mockReturnValueOnce(missed);
    vi.mocked(tts.from).mockReturnValueOnce(audible);
    let finishCatchUp!: (range: Range) => void;
    controller.ttsClient.getPlaybackCatchUp = vi.fn(
      () =>
        new Promise<Range>((resolve) => {
          finishCatchUp = resolve;
        }),
    );
    controller.state = 'playing';
    await controller.forward(false, true);
    await vi.waitFor(() => expect(controller.ttsClient.getPlaybackCatchUp).toHaveBeenCalled());

    await controller.pause();
    finishCatchUp(sentenceRanges[2]!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state).toBe('paused');
    expect(controller.ttsClient.speak).not.toHaveBeenCalled();

    await controller.resume();
    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(audible, expect.any(AbortSignal)),
    );
  });

  test('getPlaybackInfo is null for clients without a media clock', async () => {
    await controller.setVoice('', 'en'); // empty voice id: falls through to web client
    controller.ttsClient = controller.ttsWebClient;
    expect(await controller.ensureTimeline()).toBeNull();
    expect(controller.getPlaybackInfo()).toBeNull();
  });

  test('seekToTime snaps to the sentence and speaks from its range while playing', async () => {
    recordMeasuredDuration('timeline-ctrl-voice', S0, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S1, 6);
    await controller.ensureTimeline();
    controller.state = 'playing';
    await controller.seekToTime(5); // inside sentence 1
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).toHaveBeenCalledTimes(1);
    const arg = tts.from.mock.calls[0]![0] as Range;
    expect(arg.toString()).toBe(S1);
  });

  test('seekToTime while paused stays paused and still navigates', async () => {
    await controller.ensureTimeline();
    controller.state = 'paused';
    await controller.seekToTime(0);
    expect(controller.state).toBe('forward-paused');
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).toHaveBeenCalled();
  });

  test('seekToTime past the end clamps to the last sentence', async () => {
    await controller.ensureTimeline();
    controller.state = 'playing';
    await controller.seekToTime(9999);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    const arg = tts.from.mock.calls[0]![0] as Range;
    expect(arg.toString()).toBe(S2);
  });

  test('setRate rescales the timeline', async () => {
    recordMeasuredDuration('timeline-ctrl-voice', S0, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S1, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S2, 4);
    const timeline = await controller.ensureTimeline();
    const before = timeline!.getDuration();
    await controller.setRate(2);
    expect(timeline!.getDuration()).toBeCloseTo(before / 2, 5);
  });

  test('shutdown drops the timeline', async () => {
    await controller.ensureTimeline();
    await controller.shutdown();
    expect(controller.getPlaybackInfo()).toBeNull();
  });
});

// Lyric view (#5755): the player draws the section's sentences as scrollable
// lines only when the engine aligns audio to them. Everything below reads the
// SAME timeline the scrubber uses, addressed by ordinal instead of by seconds.
describe('TTSController lyrics', () => {
  let controller: TTSController;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    buildSectionDoc();
    controller = new TTSController(null, makeView());
    await controller.init();
    await controller.initViewTTS(0);
  });

  test('supportsLyrics requires both a media clock and real text timing', async () => {
    expect(controller.supportsLyrics()).toBe(true);

    // A chapter-only audiobook pairing: exact audio clock, no sentence
    // alignment — the plain cover player, not lyrics.
    (controller.ttsClient.getCapabilities as ReturnType<typeof vi.fn>).mockReturnValue({
      wordBoundaries: false,
      mediaClock: true,
      gapControl: false,
      liveRateChange: true,
      textHighlight: false,
    });
    expect(controller.supportsLyrics()).toBe(false);

    // A direct-speak engine has no clock to seek with at all.
    controller.ttsClient = controller.ttsWebClient;
    expect(controller.supportsLyrics()).toBe(false);
    expect(await controller.getLyrics()).toBeNull();
  });

  test('getLyrics returns one normalized line per timeline sentence', async () => {
    const lyrics = await controller.getLyrics();
    expect(lyrics).not.toBeNull();
    expect(lyrics!.sectionIndex).toBe(0);
    expect(lyrics!.lines).toEqual([S0, S1, S2]);
  });

  const gloss = (sentence: Range, text: string, hint: string) => {
    const at = sentence.startContainer as Text;
    const word = sentence.cloneRange();
    word.setStart(at, at.data.indexOf(text));
    word.setEnd(at, at.data.indexOf(text) + text.length);
    const ruby = at.ownerDocument.createElement('ruby');
    ruby.className = 'wl-gloss';
    word.surroundContents(ruby);
    ruby.insertAdjacentHTML('beforeend', `<rt cfi-inert="">${hint}</rt>`);
  };

  test('a Word Lens gloss stands in parentheses after its word', async () => {
    gloss(sentenceRanges[0]!, 'opening', 'first');
    const { lines } = (await controller.getLyrics())!;
    expect(lines).toEqual([S0.replace('opening', 'opening (first)'), S1, S2]);
  });

  test('a skipped reading stays out of the line, a gloss in kana stays in', async () => {
    const [sentence] = sentenceRanges;
    (sentence!.startContainer as Text).insertData(S0.length - 1, ' 憂鬱（ゆううつ）と辞書');
    gloss(sentence!, '辞書', 'じしょ');
    gloss(sentence!, 'opening', '開幕（かいまく）');
    controller.setSkipInlineAnnotations(true);
    const { lines } = (await controller.getLyrics())!;
    expect(lines[0]).toBe(
      `${S0.slice(0, -1)} 憂鬱と辞書 (じしょ).`.replace('opening', 'opening (開幕（かいまく）)'),
    );
  });

  test('a line stays whole when Word Lens is switched off', async () => {
    gloss(sentenceRanges[0]!, 'The', 'that');
    await controller.ensureTimeline();
    clearGlosses(sentenceRanges[0]!.startContainer.ownerDocument!);
    const { lines } = (await controller.getLyrics())!;
    expect(lines).toEqual([S0.replace('The', 'The (that)'), S1, S2]);
  });

  // As the voice gets them: foliate-js decides where a line break is a space.
  test.each([
    ['in the morning<br>light fell.', 'in the morning light fell.'],
    ['in the morning <br>light fell.', 'in the morning light fell.'],
    ['a well-<br>known tale.', 'a well-known tale.'],
    ['我們走<br>路回家。', '我們走路回家。'],
  ])('a line break in "%s" reads as it is spoken', async (html, line) => {
    const p = sentenceRanges[0]!.startContainer.parentElement!;
    p.innerHTML = html;
    sentenceRanges[0]!.selectNodeContents(p);
    const { lines } = (await controller.getLyrics())!;
    expect(lines[0]).toBe(line);
  });

  test('a sentence with a line break in it takes the duration of its audio', async () => {
    const p = sentenceRanges[0]!.startContainer.parentElement!;
    p.innerHTML = 'in the evening<br>rain fell.';
    sentenceRanges = [sentenceRanges[0]!];
    sentenceRanges[0]!.selectNodeContents(p);
    recordMeasuredDuration('timeline-ctrl-voice', 'in the evening rain fell.', 4);
    await controller.ensureTimeline();
    expect(controller.getPlaybackInfo()!.measuredFraction).toBe(1);
  });

  test('a reading after a line break is left out like any other', async () => {
    const p = sentenceRanges[0]!.startContainer.parentElement!;
    p.innerHTML = '憂鬱<br>（ゆううつ）な朝。';
    sentenceRanges[0]!.selectNodeContents(p);
    controller.setSkipInlineAnnotations(true);
    const { lines } = (await controller.getLyrics())!;
    expect(lines[0]).toBe('憂鬱な朝。');
  });

  // Books draw rare characters with them, in a font of their own.
  test('a private-use character of the book stays as it is', async () => {
    (sentenceRanges[0]!.startContainer as Text).insertData(S0.length - 1, ' \uE000\uE001');
    const { lines } = (await controller.getLyrics())!;
    expect(lines[0]).toBe(`${S0.slice(0, -1)} \uE000\uE001.`);
  });

  test('getCurrentLyricIndex falls back to the last spoken range', async () => {
    expect(controller.getCurrentLyricIndex()).toBe(-1); // no timeline yet
    await controller.ensureTimeline();
    expect(controller.getCurrentLyricIndex()).toBe(0);
  });

  test('seekToLyric speaks from that line, even from a parked session', async () => {
    await controller.ensureTimeline();
    controller.state = 'paused';
    await controller.seekToLyric(2);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).toHaveBeenCalledTimes(1);
    expect((tts.from.mock.calls[0]![0] as Range).toString()).toBe(S2);
    // The play button means "read from here": it never leaves the session parked.
    await vi.waitFor(() => expect(controller.state).toBe('playing'));
  });

  test('seekToLyric ignores an ordinal the section does not have', async () => {
    await controller.ensureTimeline();
    await controller.seekToLyric(99);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).not.toHaveBeenCalled();
  });

  test('isBuffering covers a wait of over a second between handing over an utterance and hearing it', async () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    await controller.ensureTimeline();
    expect(controller.isBuffering()).toBe(false);

    // A client that accepts the utterance and stays silent — synthesis in
    // flight, or a recording still loading.
    let release: (() => void) | null = null;
    const audible = new Promise<void>((resolve) => {
      release = resolve;
    });
    (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mockImplementation(async function* (
      _ssml: string,
      _signal: AbortSignal,
      preload?: boolean,
    ) {
      if (preload) return;
      await audible;
      yield { code: 'boundary', message: 'first chunk', mark: '0' };
    });

    const speak = controller.ttsClient.speak as ReturnType<typeof vi.fn>;
    await controller.seekToLyric(1);
    await vi.waitFor(() => expect(speak.mock.calls.some((call) => !call[2])).toBe(true));
    // A system voice takes up to ~0.6 s to start any utterance: that is not
    // buffering, and flashed the ring at paragraph starts (#8037).
    now = 999;
    expect(controller.isBuffering()).toBe(false);
    now = 1000;
    expect(controller.isBuffering()).toBe(true);

    release!();
    await vi.waitFor(() => expect(controller.isBuffering()).toBe(false));
    clock.mockRestore();
  });

  test('isBuffering stays false while the session is not playing', async () => {
    await controller.ensureTimeline();
    controller.state = 'playing';
    await controller.pause();
    expect(controller.isBuffering()).toBe(false);
  });

  test('a line paused while it loads waits for Play', async () => {
    await controller.ensureTimeline();
    let finishLoading!: () => void;
    const loading = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    const speak = controller.ttsClient.speak as ReturnType<typeof vi.fn>;
    speak.mockImplementation(async function* (
      _ssml: string,
      _signal: AbortSignal,
      preload?: boolean,
    ) {
      if (preload) return await loading;
      yield { code: 'end', message: 'done' };
    });
    const spoken = () => speak.mock.calls.filter((call) => !call[2]).length;

    await controller.seekToLyric(1);
    await vi.waitFor(() => expect(speak).toHaveBeenCalled());
    // The client has nothing playing to pause yet.
    await controller.pause();
    finishLoading();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spoken()).toBe(0);
    expect(controller.state).toBe('paused');

    await controller.resume();
    await vi.waitFor(() => expect(spoken()).toBe(1));
  });

  test('getLyricPage resolves the line to the page number the footer shows', async () => {
    await controller.ensureTimeline();
    const view = controller.view as unknown as {
      getCFIProgress: ReturnType<typeof vi.fn>;
      book: { rendition?: { layout?: string } };
    };
    expect(await controller.getLyricPage(1)).toEqual({ current: 2, next: 3, total: 30 });
    expect(view.getCFIProgress).toHaveBeenCalledWith('epubcfi(/6/2!/4/2)');

    // Fixed-layout books number pages by section, matching FooterBar.
    view.book.rendition = { layout: 'pre-paginated' };
    expect(await controller.getLyricPage(1)).toEqual({ current: 4, total: 12 });
  });

  test('getLyricPage is null before the timeline exists and for unknown lines', async () => {
    expect(await controller.getLyricPage(0)).toBeNull();
    await controller.ensureTimeline();
    expect(await controller.getLyricPage(99)).toBeNull();
  });

  test('the seek preview covers a ruby word its sentence starts in', async () => {
    // Read Aloud speaks a kana reading, so a sentence that opens on a word
    // with furigana starts inside its <rt>, which the overlayer never paints.
    sectionDoc = new DOMParser().parseFromString(
      '<!DOCTYPE html><html lang="ja"><body><p><ruby>彼<rt>かれ</rt></ruby>は走った。</p></body></html>',
      'text/html',
    );
    const p = sectionDoc.querySelector('p')!;
    const range = sectionDoc.createRange();
    range.setStart(p.querySelector('rt')!.firstChild!, 0);
    range.setEnd(p.lastChild!, (p.lastChild as Text).length);
    sentenceRanges = [range];
    const view = makeView();
    // Round-trip the range through the CFI, so the overlay gets what was resolved.
    let resolved: Range | undefined;
    view.getCFI = vi.fn((_index: number, r?: Range) => {
      resolved = r;
      return 'cfi';
    });
    view.resolveCFI = vi.fn(() => ({ index: 0, anchor: () => resolved! }));
    controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();

    controller.previewSeekTime(0);

    const { overlayer } = view.renderer.getContents()[0] as { overlayer: { add: Mock } };
    const [key, previewed] = overlayer.add.mock.calls.at(-1)!;
    expect(key).toBe('tts-seek-preview');
    expect(String(previewed)).toBe('彼かれは走った。');
  });

  test('the seek preview runs along the columns of vertical text', async () => {
    Object.defineProperty(sectionDoc, 'defaultView', {
      value: { getComputedStyle: () => ({ writingMode: 'vertical-rl' }) },
    });
    const view = makeView();
    controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();

    controller.previewSeekTime(0);

    const { overlayer } = view.renderer.getContents()[0] as { overlayer: { add: Mock } };
    const [key, , , options] = overlayer.add.mock.calls.at(-1)!;
    expect(key).toBe('tts-seek-preview');
    expect(options).toMatchObject({ vertical: true, writingMode: 'vertical-rl' });
  });
});

// Web novels break scenes with a "****" paragraph. Foliate enumerates it as a
// sentence, but nothing speaks it, so it never gets audio. A chapter download
// leaves it out of the section manifest; listening must agree, or playing a
// downloaded chapter swaps the manifest and the chapter reads as partly
// downloaded again.
describe('TTSController section manifest with a scene break', () => {
  const SEPARATOR = '****';
  const VOICE = 'manifest-voice';
  let controller: TTSController;
  let registered: Mock;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sectionDoc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html lang="en"><body><p>${S0} ${S1}</p><p>${SEPARATOR}</p><p>${S2}</p></body></html>`,
      'text/html',
    );
    const paragraphs = sectionDoc.querySelectorAll('p');
    const rangeOf = (p: Element, text: string) => {
      const node = p.firstChild!;
      const start = node.textContent!.indexOf(text);
      const range = sectionDoc.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      return range;
    };
    sentenceRanges = [
      rangeOf(paragraphs[0]!, S0),
      rangeOf(paragraphs[0]!, S1),
      rangeOf(paragraphs[1]!, SEPARATOR),
      rangeOf(paragraphs[2]!, S2),
    ];
    controller = new TTSController(null, makeView());
    await controller.init();
    await controller.initViewTTS(0);
    registered = vi.fn();
    Object.assign(controller.ttsEdgeClient, {
      registerSectionManifest: registered,
      canDownload: () => true,
      warmSentence: vi.fn().mockResolvedValue(true),
      compactCache: vi.fn().mockResolvedValue(undefined),
    });
    vi.mocked(controller.ttsEdgeClient.getVoiceId).mockReturnValue(VOICE);
  });

  test('listening registers the manifest a chapter download registers', async () => {
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
    await controller.ensureTimeline();
    const listened = registered.mock.calls.at(-1)![1];

    // Marks keep their sentence's name; the scene break's has no speech.
    vi.mocked(parseSSMLMarks).mockReturnValueOnce({
      plainText: '',
      marks: [S0, S1, S2].map((text, i) => ({
        offset: 0,
        name: ['0', '1', '3'][i]!,
        text,
        language: 'en',
      })),
    });
    await controller.getTTSDownloader()!.download([0]);
    const downloaded = registered.mock.calls.at(-1)![1];

    expect(downloaded).toEqual([
      { label: '0:0', text: S0 },
      { label: '0:1', text: S1 },
      { label: '0:3', text: S2 },
    ]);
    expect(listened).toEqual(downloaded);
  });

  test('a sentence with a Word Lens gloss registers the text a download has', async () => {
    // Only the view holds glosses: a download's copy of the section has none.
    const viewDoc = new DOMParser().parseFromString(
      '<!DOCTYPE html><html lang="en"><body><p>The <ruby class="wl-gloss">opening<rt>first</rt></ruby> line.</p></body></html>',
      'text/html',
    );
    const p = viewDoc.querySelector('p')!;
    const range = viewDoc.createRange();
    range.setStart(p.firstChild!, 0);
    range.setEnd(p.lastChild!, p.lastChild!.textContent!.length);
    sentenceRanges = [range];

    await controller.ensureTimeline();

    expect(registered.mock.calls.at(-1)![1]).toEqual([{ label: '0:0', text: 'The opening line.' }]);
  });

  test('cached durations are read once the manifest is registered', async () => {
    // Until then the cache still lists the section's previous sentences.
    let registerDone!: () => void;
    registered.mockReturnValue(new Promise<void>((resolve) => (registerDone = resolve)));
    const getSectionDurations = vi.fn().mockResolvedValue(new Map());
    Object.assign(controller.ttsEdgeClient, { getSectionDurations });

    await controller.ensureTimeline();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getSectionDurations).not.toHaveBeenCalled();

    registerDone();
    await vi.waitFor(() => expect(getSectionDurations).toHaveBeenCalled());
  });

  test('a sentence after the scene break records at its manifest ordinal', async () => {
    await controller.ensureTimeline();
    const manifest: SectionMark[] = registered.mock.calls.at(-1)![1];
    vi.mocked(controller.view.tts!.setMark).mockReturnValue(sentenceRanges[3]!.cloneRange());

    const located = controller.dispatchSpeakMark({
      offset: 0,
      name: '3',
      text: S2,
      language: 'en',
    });

    expect(manifest[located!.ordinal]?.label).toBe('0:3');
  });

  test('cached durations land on the sentences they were recorded for', async () => {
    // Ordinal 2 of the manifest is S2, the sentence after the scene break.
    Object.assign(controller.ttsEdgeClient, {
      getSectionDurations: vi.fn().mockResolvedValue(new Map([[2, 7]])),
    });
    await controller.ensureTimeline();

    await vi.waitFor(() => expect(getMeasuredDuration(VOICE, S2)).toBe(7));
    expect(getMeasuredDuration(VOICE, SEPARATOR)).toBeUndefined();
  });
});
