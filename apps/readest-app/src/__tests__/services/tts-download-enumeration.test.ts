import { beforeEach, describe, expect, Mock, test, vi } from 'vitest';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import { FoliateView } from '@/types/view';

// A chapter download pairs each mark of the SSML it synthesizes with a
// sentence of the section. Real foliate tts.js and SSML parsing here: the
// shapes that matter (a sentence split into several marks, a mark the Read
// Aloud text setting removes) only come out of them.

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
  getVoiceId: vi.fn().mockReturnValue('download-voice'),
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

vi.mock('foliate-js/overlayer.js', () => ({
  Overlayer: { highlight: 'highlightFn' },
}));

const parse = (body: string) =>
  new DOMParser().parseFromString(
    `<!DOCTYPE html><html lang="en"><body>${body}</body></html>`,
    'text/html',
  );

// `page` is the section as the view shows it, when that differs from the book.
const makeView = (body: string, page = body) => {
  const contents = { doc: parse(page), index: 0, overlayer: { add: vi.fn(), remove: vi.fn() } };
  return {
    // A download reads a fresh copy of the section, as the real one does.
    book: { sections: [{ createDocument: vi.fn(async () => parse(body)) }] },
    renderer: { getContents: () => [contents], primaryIndex: 0 },
    language: { isCJK: false, canonical: 'en' },
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
    tts: null,
  } as unknown as FoliateView;
};

describe('TTSController chapter download', () => {
  let registered: Mock;
  let warmed: Mock;

  const setUp = async (body: string, targetLang = '', page = body) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const controller = new TTSController(null, makeView(body, page));
    await controller.init();
    await controller.initViewTTS(0);
    controller.setTargetLang(targetLang);
    registered = vi.fn();
    warmed = vi.fn().mockResolvedValue(true);
    Object.assign(controller.ttsEdgeClient, {
      registerSectionManifest: registered,
      canDownload: () => true,
      warmSentence: warmed,
      compactCache: vi.fn().mockResolvedValue(undefined),
    });
    return controller;
  };

  const labelsOf = (marks: { label: string }[]) => marks.map(({ label }) => label);
  // [ordinal, texts] of every sentence warmed, in order.
  const warmedSentences = () =>
    warmed.mock.calls.map(([, ordinal, parts]) => [
      ordinal,
      (parts as { text: string }[]).map(({ text }) => text.trim()),
    ]);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // What listening registers: in the background, once the timeline is built.
  const listen = async (controller: TTSController) => {
    await controller.ensureTimeline();
    await vi.waitFor(() => expect(registered).toHaveBeenCalled());
    return registered.mock.calls.at(-1)![1] as { label: string; text: string }[];
  };

  test('a sentence that starts in italics leaves every later sentence its own audio', async () => {
    const controller = await setUp(
      '<p><em>Yes</em>, she said. It rained.</p><p>The storm passed by noon.</p>',
    );
    const listened = await listen(controller);

    await controller.getTTSDownloader()!.download([0]);

    expect(registered.mock.calls.at(-1)![1]).toEqual(listened);
    expect(labelsOf(listened)).toEqual(['0:0', '0:1', '1:0']);
    // Playback speaks the italic word and the rest of its sentence apart, both
    // under the sentence's mark, and records the last.
    expect(warmedSentences()).toEqual([
      [0, ['Yes', ', she said.']],
      [1, ['It rained.']],
      [2, ['The storm passed by noon.']],
    ]);
  });

  test('a sentence the Read Aloud text leaves out takes no other sentence’s audio', async () => {
    const controller = await setUp(
      '<p><span lang="fr">Bonjour tout le monde.</span> Hello everyone. It rained.</p>',
      'en',
    );

    await controller.getTTSDownloader()!.download([0]);

    expect(labelsOf(registered.mock.calls.at(-1)![1])).toEqual(['0:1', '0:2']);
    expect(warmedSentences()).toEqual([
      [0, ['Hello everyone.']],
      [1, ['It rained.']],
    ]);
  });

  test('listening and a download both leave out a spaced scene break', async () => {
    const controller = await setUp('<p>Before the break.</p><p>* * *</p><p>After the break.</p>');
    const listened = await listen(controller);

    await controller.getTTSDownloader()!.download([0]);

    expect(labelsOf(listened)).toEqual(['0:0', '2:0']);
    expect(registered.mock.calls.at(-1)![1]).toEqual(listened);
  });

  // The list keeps a sentence's audio by this text, so it must be the text that
  // audio is made from.
  test('a sentence is listed with the space its line break is read as', async () => {
    const controller = await setUp(
      '<p>In the morning<br>light fell. A well-<br>known tale.</p><p>我們走<br>路回家。</p>',
    );
    const listened = await listen(controller);

    await controller.getTTSDownloader()!.download([0]);

    expect(registered.mock.calls.at(-1)![1]).toEqual(listened);
    expect(listened.map(({ text }) => text.trim())).toEqual([
      'In the morning light fell.',
      'A well-known tale.',
      '我們走路回家。',
    ]);
    expect(warmedSentences().map(([, texts]) => texts)).toEqual([
      ['In the morning light fell.'],
      ['A well-known tale.'],
      ['我們走路回家。'],
    ]);
  });

  // Translation adds its text to the page, after the source in the same
  // paragraph: a <font> in the target language. A download's copy of the
  // section has none of it. With no space between them, the last source
  // sentence runs on into the first translated one ("night.Bonjour.").
  const TRANSLATED = `<font class="translation-target translation-target-block" translation-element-mark="1" lang="fr">Bonjour. Il a plu toute la nuit.</font>`;
  const BOOK = '<p>Hello there. It rained all night.</p><p>The storm passed by noon.</p>';
  const PAGE = `<p>Hello there. It rained all night.${TRANSLATED}</p><p>The storm passed by noon.</p>`;
  const mark = (name: string, text: string) => ({ offset: 0, name, text, language: 'en' });

  test.each([
    ['Source and Translated', ''],
    ['Source Only', 'en'],
    ['Translated Only', 'fr'],
  ])('with Translation on (%s), listening registers what a download registers', async (_, lang) => {
    const controller = await setUp(BOOK, lang, PAGE);
    const listened = await listen(controller);

    await controller.getTTSDownloader()!.download([0]);

    expect(registered.mock.calls.at(-1)![1]).toEqual(listened);
    expect(listened).toEqual([
      { label: '0:0', text: 'Hello there. ' },
      { label: '0:1', text: 'It rained all night.' },
      { label: '1:0', text: 'The storm passed by noon.' },
    ]);
  });

  test('listening records a sentence only where the page reads as the book', async () => {
    const controller = await setUp(BOOK, '', PAGE);
    await listen(controller);
    const tts = controller.view.tts!;

    tts.start();
    expect(controller.dispatchSpeakMark(mark('0', 'Hello there.'))?.ordinal).toBe(0);
    // Its audio holds the translation's first sentence too.
    expect(controller.dispatchSpeakMark(mark('1', 'It rained all night.'))).toBeNull();
    expect(controller.dispatchSpeakMark(mark('2', 'Il a plu toute la nuit.'))).toBeNull();
    tts.next();
    expect(controller.dispatchSpeakMark(mark('0', 'The storm passed by noon.'))?.ordinal).toBe(2);
  });

  test('listening records nothing for a paragraph translated after the section was listed', async () => {
    const controller = await setUp(BOOK);
    expect(await listen(controller)).toHaveLength(3);
    const page = controller.view.renderer.getContents()[0]!.doc!;
    page.querySelector('p')!.insertAdjacentHTML('beforeend', TRANSLATED);
    const tts = controller.view.tts!;

    tts.start();
    expect(controller.dispatchSpeakMark(mark('0', 'Hello there.'))?.ordinal).toBe(0);
    expect(controller.dispatchSpeakMark(mark('1', 'It rained all night.'))).toBeNull();
    expect(controller.dispatchSpeakMark(mark('2', 'Il a plu toute la nuit.'))).toBeNull();
  });

  test('listening still records a sentence with a Word Lens gloss', async () => {
    // Only the view holds glosses: a download's copy of the section has none.
    const controller = await setUp(
      '<p>The opening line.</p>',
      '',
      '<p>The <ruby class="wl-gloss">opening<rt>first</rt></ruby> line.</p>',
    );
    const listened = await listen(controller);
    controller.view.tts!.start();

    expect(listened).toEqual([{ label: '0:0', text: 'The opening line.' }]);
    expect(controller.dispatchSpeakMark(mark('0', 'The opening line.'))?.ordinal).toBe(0);
  });

  test('listening leaves out a sentence the Read Aloud text leaves out', async () => {
    const controller = await setUp(
      '<p><span lang="fr">Bonjour tout le monde.</span> Hello everyone. It rained.</p>',
      'en',
    );
    const listened = await listen(controller);

    expect(labelsOf(listened)).toEqual(['0:1', '0:2']);
  });
});
