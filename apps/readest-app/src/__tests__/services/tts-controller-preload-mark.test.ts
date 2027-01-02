import * as CFI from 'foliate-js/epubcfi.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import { parseSSMLMarks } from '@/utils/ssml';
import { FoliateView } from '@/types/view';

// The look-ahead that preloads upcoming paragraphs steps the live foliate TTS
// forward and back. It must leave the sentence being read where it was, or the
// next "next sentence" tap starts from no sentence and skips the rest of the
// block (#6850). Runs the real foliate TTS so its reading position is real.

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
    wordBoundaries: false,
    mediaClock: false,
    gapControl: false,
    liveRateChange: false,
  }),
  getVoiceId: vi.fn().mockReturnValue('preload-voice'),
  getSpeakingLang: vi.fn().mockReturnValue('en'),
});

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('web-speech'));
  }),
}));
vi.mock('@/services/tts/EdgeTTSClient', () => ({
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
vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: 'highlightFn' } }));

interface LiveTTS {
  start(): string | undefined;
  getLastRange(): Range | undefined;
}
const ttsInstances: LiveTTS[] = [];
vi.mock('foliate-js/tts.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('foliate-js/tts.js')>();
  class RecordingTTS extends actual.TTS {
    constructor(...args: ConstructorParameters<typeof actual.TTS>) {
      super(...args);
      ttsInstances.push(this as unknown as LiveTTS);
    }
  }
  return { ...actual, TTS: RecordingTTS };
});

const makeView = (bodyHTML: string): FoliateView => {
  const doc = document.implementation.createHTMLDocument('t');
  doc.documentElement.lang = 'en';
  doc.body.innerHTML = bodyHTML;
  return {
    book: { sections: [{ createDocument: vi.fn().mockResolvedValue(doc) }] },
    renderer: {
      getContents: () => [{ doc, index: 0, overlayer: { add: vi.fn(), remove: vi.fn() } }],
      primaryIndex: 0,
    },
    language: { isCJK: false },
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => new Range() }),
    tts: null,
  } as unknown as FoliateView;
};

const startOn = async (bodyHTML: string) => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  ttsInstances.length = 0;
  const controller = new TTSController(null, makeView(bodyHTML));
  await controller.init();
  await controller.initViewTTS(0);
  const tts = ttsInstances.at(-1)!;
  tts.start();
  // Reading has reached the second sentence of the first block.
  controller.dispatchSpeakMark({ offset: 0, name: '1', text: 'Two.', language: 'en' });
  expect(tts.getLastRange()?.toString().trim()).toBe('Two.');
  return { controller, tts };
};

describe('TTSController look-ahead keeps the sentence being read (#6850)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // The reporter's book: each chapter is one <div> of <br>-separated text, so
  // the whole chapter is a single block and the next block is the next chapter.
  test('next sentence after a preload stays in a one-block chapter', async () => {
    const { controller, tts } = await startOn(
      '<div><h3>Chapter</h3>One. Two. Three.<br/><br/>　　Four.</div>',
    );

    await controller.preloadNextSSML();
    await controller.forward(true);

    expect(tts.getLastRange()?.toString().trim()).toBe('Three.');
  });

  test('next sentence after a preload does not skip the rest of the paragraph', async () => {
    const { controller, tts } = await startOn('<p>One. Two. Three.</p><p>Four. Five.</p>');

    await controller.preloadNextSSML();
    await controller.forward(true);

    expect(tts.getLastRange()?.toString().trim()).toBe('Three.');
  });

  // A windowed engine looks ahead by duration, across many paragraphs.
  test('next sentence after a long windowed look-ahead stays in the paragraph', async () => {
    const paragraphs = Array.from({ length: 8 }, (_, i) => `<p>P${i}a. P${i}b.</p>`).join('');
    const { controller, tts } = await startOn(`<p>One. Two. Three.</p>${paragraphs}`);
    vi.mocked(controller.ttsClient.getCapabilities).mockReturnValue({
      wordBoundaries: false,
      mediaClock: false,
      gapControl: false,
      liveRateChange: false,
      windowedPrefetch: true,
    });

    await controller.preloadNextSSML();
    await controller.forward(true);

    expect(tts.getLastRange()?.toString().trim()).toBe('Three.');
  });

  test('previous sentence after a preload stays in the paragraph', async () => {
    const { controller, tts } = await startOn('<p>One. Two. Three.</p><p>Four. Five.</p>');

    await controller.preloadNextSSML();
    await controller.backward(true);

    expect(tts.getLastRange()?.toString().trim()).toBe('One.');
  });
});

test('reopening before the next paragraph is marked reads on instead of restarting (#9298)', async () => {
  const html = '<p>One. Two.</p><p>Three.</p><p>Four.</p>';
  const { controller } = await startOn(html);
  const preparing = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  controller.preprocessCallback = async (ssml) => {
    preparing.resolve();
    await proceed.promise;
    return ssml;
  };

  // The text has moved to Three, but its first mark has not reached the voice.
  controller.state = 'playing';
  await controller.forward(false, true);
  await preparing.promise;
  controller.detachView();
  const reopened = makeView(html);
  reopened.getCFI = (_index, range) => CFI.fromRange(range!);
  reopened.resolveCFI = (cfi) => ({ index: 0, anchor: (doc) => CFI.toRange(doc, CFI.parse(cfi))! });
  await controller.attachView(reopened, { bookKey: 'reopened' });

  const spoken: string[] = [];
  vi.mocked(controller.ttsClient.speak).mockImplementation(
    async function* (ssml, _signal, preload) {
      if (preload) return;
      spoken.push(parseSSMLMarks(ssml).plainText);
      if (spoken.length === 1) yield { code: 'end' };
    },
  );
  proceed.resolve();
  await vi.waitFor(() => expect(spoken).toHaveLength(2));
  expect(spoken).toEqual(['Three.', 'Four.']);
});

describe('reopening before the text moved to is marked reads on from it (#9298)', () => {
  const chapters = [
    '<p>One.</p><p>Two.</p><p>Three.</p>',
    '<p>Four.</p><p>Five.</p><p>***</p><p>Six.</p><p>Seven.</p>',
  ];

  const makeBookView = (shown: number): FoliateView => {
    const docs = chapters.map((html) => {
      const doc = document.implementation.createHTMLDocument('t');
      doc.documentElement.lang = 'en';
      doc.body.innerHTML = html;
      return doc;
    });
    const view = makeView('');
    const overlayer = { add: vi.fn(), remove: vi.fn() };
    Object.assign(view.book, { sections: docs.map((doc) => ({ createDocument: () => doc })) });
    Object.assign(view.renderer, {
      primaryIndex: shown,
      getContents: () => [{ doc: docs[shown], index: shown, overlayer }],
    });
    view.getCFI = (_index, range) => CFI.fromRange(range!);
    view.resolveCFI = (cfi) => ({
      index: shown,
      anchor: (doc) => CFI.toRange(doc, CFI.parse(cfi))!,
    });
    return view;
  };

  const rangeOfTwo = (controller: TTSController) => {
    const doc = controller.view.renderer.getContents()[0]!.doc!;
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelectorAll('p')[1]!);
    return range;
  };

  const speakTo = (controller: TTSController) => {
    const spoken: string[] = [];
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (ssml, _signal, preload) {
        if (preload) return;
        spoken.push(parseSSMLMarks(ssml).plainText);
        if (spoken.length === 1) yield { code: 'end' };
      },
    );
    return spoken;
  };

  const cases = [
    {
      name: 'stepping back into the previous chapter',
      from: 1,
      to: 0,
      move: async (controller: TTSController) => {
        controller.view.tts!.start();
        controller.state = 'playing';
        await controller.backward();
      },
      reads: ['Three.', 'Four.'],
    },
    {
      name: 'starting at the page',
      from: 0,
      to: 0,
      move: (controller: TTSController) =>
        controller.speak(controller.startFromRange(rangeOfTwo(controller))!),
      reads: ['Two.', 'Three.'],
    },
    {
      name: 'catching up with audio played in the background',
      from: 0,
      to: 0,
      move: async (controller: TTSController) => {
        controller.view.tts!.start();
        controller.state = 'playing';
        controller.ttsClient.getPlaybackCatchUp = vi
          .fn()
          .mockResolvedValueOnce(rangeOfTwo(controller))
          .mockResolvedValue(null);
        await controller.forward(false, true);
      },
      // The text caught up with is prepared after the one it replaces.
      heldPreparation: 2,
      reads: ['Two.', 'Three.'],
    },
    {
      name: 'passing a scene break',
      from: 1,
      to: 1,
      move: async (controller: TTSController) => {
        controller.view.tts!.start();
        controller.view.tts!.next();
        controller.state = 'playing';
        await controller.forward(false, true);
      },
      reads: ['Six.', 'Seven.'],
    },
  ];

  test.each(cases)('$name', async ({ from, to, move, heldPreparation = 1, reads }) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const controller = new TTSController(null, makeBookView(from));
    await controller.init();
    await controller.initViewTTS(from);
    const preparing = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    let preparations = 0;
    controller.preprocessCallback = async (ssml) => {
      if (++preparations === heldPreparation) {
        preparing.resolve();
        await proceed.promise;
      }
      return ssml;
    };
    await move(controller);
    await preparing.promise;
    // The page follows the voice by this position: text not started on isn't it.
    expect(controller.getCurrentPlaybackCfi()).toBeNull();
    // Twice: the first reopened view has no mark to carry over either.
    for (let i = 0; i < 2; i++) {
      controller.detachView();
      await controller.attachView(makeBookView(to), { bookKey: 'reopened' });
      expect(controller.getCurrentPlaybackCfi()).toBeNull();
    }

    const spoken = speakTo(controller);
    proceed.resolve();
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    expect(spoken).toEqual(reads);
  });

  test('a chapter not read from yet still starts at its first paragraph', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const controller = new TTSController(null, makeBookView(1));
    await controller.init();
    await controller.initViewTTS(1);
    controller.detachView();
    await controller.attachView(makeBookView(1), { bookKey: 'reopened' });
    const spoken = speakTo(controller);
    controller.state = 'playing';
    await controller.forward(false, true);
    await vi.waitFor(() => expect(spoken).toHaveLength(2));
    expect(spoken).toEqual(['Four.', 'Five.']);
  });
});

describe('while the speakers still play the end of the last utterance', () => {
  const UNHEARD_MS = 300;
  const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const readOn = async (html: string) => {
    const { controller, tts } = await startOn(html);
    vi.useFakeTimers();
    controller.ttsClient.getUnheardMs = () => UNHEARD_MS;
    controller.state = 'playing';
    const marked: string[] = [];
    controller.addEventListener('tts-speak-mark', (e) => {
      marked.push((e as CustomEvent<{ text: string }>).detail.text.trim());
    });
    return { controller, tts, marked };
  };

  afterEach(() => vi.useRealTimers());

  test('the highlight waits for it, and the next paragraph does not', async () => {
    const { controller, tts, marked } = await readOn('<p>One. Two.</p><p>Three. Four.</p>');
    const spoken: string[] = [];
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (ssml, signal, preload) {
        if (preload) return;
        spoken.push(parseSSMLMarks(ssml).plainText);
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
      },
    );
    void controller.forward(false, true);
    await wait(UNHEARD_MS - 10);
    expect(spoken).toEqual(['Three. Four.']);
    expect(marked).toEqual([]);
    // Or the next sentence would be looked for from none, and be a paragraph on.
    expect(tts.getLastRange()?.toString().trim()).toBe('Three.');
    await wait(10);
    expect(marked).toEqual(['Three.']);
    await controller.stop();
  });

  test('its words are not looked for in the next section', async () => {
    const { controller } = await readOn('<p>One. Two.</p>');
    const { sections } = controller.view.book;
    sections!.push({
      ...sections![0]!,
      createDocument: makeView('<p>Three.</p>').book.sections![0]!.createDocument,
    });
    const words = vi.fn();
    controller.addEventListener('tts-highlight-word', words);
    controller.prepareSpeakWords(['Two.']);
    controller.dispatchSpeakWord(0);
    expect(words).toHaveBeenCalledTimes(1);
    void controller.forward(false, true);
    await wait();
    controller.dispatchSpeakWord(0);
    expect(words).toHaveBeenCalledTimes(1);
    await controller.stop();
  });

  test('sentence by sentence parks on the next one only then', async () => {
    const { controller, tts } = await readOn('<p>One. Two. Three.</p>');
    controller.pauseAfterSentence = true;
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (_ssml, _signal, preload) {
        if (!preload) yield { code: 'end' };
      },
    );
    void controller.speak((tts as unknown as { resume(): string }).resume());
    await wait(UNHEARD_MS - 10);
    expect(tts.getLastRange()?.toString().trim()).toBe('Two.');
    await wait(10);
    expect(tts.getLastRange()?.toString().trim()).toBe('Three.');
    expect(controller.state).toBe('forward-paused');
  });
});

describe('while the voice service cannot be reached', () => {
  // Reads "One." on, as the buffered client does, and returns every place shown.
  const readFrom = async (
    html: string,
    answers: Record<string, 'heard' | 'late' | 'refused' | 'refusing' | 'error'>,
    nextChapter?: string,
  ) => {
    const { controller, tts } = await startOn(html);
    controller.view.getCFI = (_index, range) => range!.toString().trim();
    const shown: string[] = [];
    if (nextChapter) controller.view.book.sections!.push(makeView(nextChapter).book.sections![0]!);
    controller.onSectionChange = async () => {
      shown.push('next chapter');
    };
    controller.addEventListener('tts-highlight-mark', (e) => {
      shown.push((e as CustomEvent<{ cfi: string }>).detail.cfi);
    });
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (ssml, signal, preload) {
        if (preload) return;
        const { marks } = parseSSMLMarks(ssml);
        // One that is heard late is fetched, but still waits for its turn.
        const isLate = (mark: { text: string }) => answers[mark.text.trim()] === 'late';
        for (const mark of [...marks.filter((m) => !isLate(m)), ...marks.filter(isLate)]) {
          const answer = answers[mark.text.trim()];
          if (answer === 'heard' || answer === 'late') {
            controller.dispatchSpeakMark(mark);
            yield { code: 'boundary', mark: mark.name };
          } else if (answer === 'error') {
            yield { code: 'error', message: 'offline' };
            return;
          } else if (answer === 'refused') {
            yield { code: 'end', mark: mark.name };
          } else if (answer === 'refusing') {
            // The one that ends a run of refused sentences.
            yield { code: 'error', message: 'HTTP 400', skipped: true };
            return;
          } else {
            yield { code: 'end', mark: mark.name, skipped: true };
          }
          if (signal.aborted) return;
        }
        yield { code: 'end' };
      },
    );
    const ended = new Promise((resolve) =>
      controller.addEventListener('tts-session-ended', resolve),
    );
    void controller.speak(tts.start()!);
    await ended;
    return shown;
  };

  test('stops at the first sentence that was not heard', async () => {
    const html = '<p>One. Two.</p><p>Three.</p><p>Four.</p><p>Five.</p><p>Six.</p>';
    const shown = await readFrom(html, { 'One.': 'heard', 'Two.': 'heard', 'Six.': 'error' });
    expect([...new Set(shown)]).toEqual(['One.', 'Two.', 'Three.']);
    expect(shown.at(-1)).toBe('Three.');
  });

  test('stays at the sentence heard last when the rest of its paragraph is not', async () => {
    const html = '<p>One. Two. Three.</p><p>Four.</p><p>Five.</p>';
    const shown = await readFrom(html, { 'One.': 'heard', 'Five.': 'error' });
    expect([...new Set(shown)]).toEqual(['One.']);
  });

  test('stays there also when one before the skipped ones is heard after them', async () => {
    const html = '<p>One. Two. Three.</p><p>Four.</p><p>Five.</p>';
    const answers = { 'One.': 'heard', 'Two.': 'late', 'Five.': 'error' } as const;
    const shown = await readFrom(html, answers);
    expect([...new Set(shown)]).toEqual(['One.', 'Two.']);
  });

  test('comes back from the next chapter', async () => {
    const answers = { 'One.': 'heard', 'Two.': 'heard', 'Six.': 'error' } as const;
    const next = '<p>Four.</p><p>Five.</p><p>Six.</p>';
    const shown = await readFrom('<p>One. Two.</p><p>Three.</p>', answers, next);
    expect(shown.slice(-3)).toEqual(['Three.', 'next chapter', 'Three.']);
  });

  test('comes back from the last chapter when the book ends there', async () => {
    const shown = await readFrom('<p>One. Two.</p>', { 'One.': 'heard' }, '<p>Three.</p>');
    expect(shown.slice(-3)).toEqual(['One.', 'next chapter', 'One.']);
  });

  test.each([
    ['the sentence heard last', { 'One.': 'heard', 'Two.': 'heard' }, 'Two.'],
    ['where Play started when none was heard', { 'One.': 'refused', 'Two.': 'refused' }, 'One.'],
  ] as const)('comes back from refused sentences to %s', async (_, first, place) => {
    const rest = { 'Three.': 'refused', 'Four.': 'refused', 'Five.': 'refusing' } as const;
    const next = '<p>Four.</p><p>Five.</p>';
    const shown = await readFrom('<p>One. Two.</p><p>Three.</p>', { ...first, ...rest }, next);
    expect(shown).toContain('Four.');
    expect(shown.at(-1)).toBe(place);
  });

  test('goes on from the next sentence that is heard', async () => {
    const html = '<p>One. Two.</p><p>Three.</p><p>Four.</p><p>Five.</p>';
    const shown = await readFrom(html, { 'One.': 'heard', 'Four.': 'heard', 'Five.': 'error' });
    expect([...new Set(shown)]).toEqual(['One.', 'Four.', 'Five.']);
  });

  test('Play after an error that came while paused ends the session', async () => {
    const { controller, tts } = await startOn('<p>One. Two.</p><p>Three.</p>');
    let fail = () => {};
    const failed = new Promise<void>((resolve) => (fail = resolve));
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (_ssml, _signal, preload) {
        if (preload) return;
        yield { code: 'boundary', mark: '0' };
        await failed;
        yield { code: 'error', message: 'HTTP 402' };
      },
    );
    const ended = vi.fn();
    controller.addEventListener('tts-session-ended', (e) => ended((e as CustomEvent).detail));
    void controller.speak(tts.start()!);
    await vi.waitFor(() => expect(controller.ttsClient.speak).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));
    await controller.pause();
    fail();
    await new Promise((resolve) => setTimeout(resolve));
    expect(ended).not.toHaveBeenCalled();
    await controller.resume();
    await vi.waitFor(() =>
      expect(ended).toHaveBeenCalledWith({ reason: 'error', message: 'HTTP 402' }),
    );
  });

  // A place is its chapter and its text.
  const placeByText = (view: FoliateView) => {
    view.getCFI = (index, range) => `${index}:${range!.toString().trim()}`;
    view.resolveCFI = (cfi) => {
      const [index, text] = cfi.split(':');
      const anchor = (doc: Document) => {
        const node = [...doc.querySelectorAll('p')]
          .map((p) => p.firstChild as Text)
          .find(({ data }) => data.includes(text!))!;
        const range = doc.createRange();
        range.setStart(node, node.data.indexOf(text!));
        range.setEnd(node, range.startOffset + text!.length);
        return range;
      };
      return { index: Number(index), anchor };
    };
  };

  test.each([
    ['the same chapter', '<p>One. Two.</p><p>Three.</p><p>Four.</p>', undefined],
    ['the next chapter', '<p>One. Two.</p><p>Three.</p>', '<p>Four.</p>'],
  ])('another voice picked in %s reads the skipped sentences', async (_, html, nextChapter) => {
    const { controller, tts } = await startOn(html);
    const { view } = controller;
    if (nextChapter) view.book.sections!.push(makeView(nextChapter).book.sections![0]!);
    placeByText(view);
    const asked: string[] = [];
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (ssml, signal, preload) {
        if (preload) return;
        const mark = parseSSMLMarks(ssml).marks[0]!;
        asked.push(mark.text.trim());
        if (asked.length === 1) {
          controller.dispatchSpeakMark(mark);
          yield { code: 'boundary', mark: mark.name };
        } else if (asked.length === 2) {
          yield { code: 'end', mark: mark.name, skipped: true };
        } else {
          await new Promise((resolve) => signal.addEventListener('abort', resolve));
        }
        yield { code: 'end' };
      },
    );
    void controller.speak(tts.start()!);
    await vi.waitFor(() => expect(asked).toEqual(['One.', 'Three.', 'Four.']));
    // As the voice list does.
    await controller.stop();
    void controller.start();
    await vi.waitFor(() => expect(asked).toHaveLength(4));
    expect(asked.at(-1)).toBe('Three.');
    await controller.stop();
  });

  test('Play after Next while paused reads the chapter Next went to', async () => {
    const { controller, tts } = await startOn('<p>One. Two.</p><p>Three.</p>');
    const { view } = controller;
    view.book.sections!.push(makeView('<p>Four.</p>').book.sections![0]!);
    placeByText(view);
    const asked: string[] = [];
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (ssml, signal, preload) {
        if (preload) return;
        const mark = parseSSMLMarks(ssml).marks[0]!;
        asked.push(mark.text.trim());
        if (asked.length > 1) {
          yield { code: 'end', mark: mark.name, skipped: true };
          await new Promise((resolve) => signal.addEventListener('abort', resolve));
        }
        yield { code: 'end' };
      },
    );
    void controller.speak(tts.start()!);
    await vi.waitFor(() => expect(asked).toEqual(['One.', 'Three.']));
    await controller.pause();
    await controller.forward();
    void controller.start();
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    expect(asked.at(-1)).toBe('Four.');
    await controller.stop();
  });

  test('Next then goes to the next sentence, not the next paragraph', async () => {
    const { controller, tts } = await startOn(
      '<p>One. Two.</p><p>Three. Four. Five.</p><p>Six.</p>',
    );
    let asked = 0;
    vi.mocked(controller.ttsClient.speak).mockImplementation(
      async function* (_ssml, signal, preload) {
        if (preload) return;
        asked++;
        yield { code: 'end', mark: '0', skipped: true };
        if (asked === 2) await new Promise((resolve) => signal.addEventListener('abort', resolve));
        yield { code: 'end' };
      },
    );
    void controller.speak(tts.start()!);
    await vi.waitFor(() => expect(asked).toBe(2));
    await controller.preloadNextSSML();
    await controller.forward(true);
    expect(tts.getLastRange()?.toString().trim()).toBe('Four.');
    await controller.stop();
  });
});
