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

const makeView = (body: string) => {
  const contents = { doc: parse(body), index: 0, overlayer: { add: vi.fn(), remove: vi.fn() } };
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

  const setUp = async (body: string, targetLang = '') => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const controller = new TTSController(null, makeView(body));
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

  test('a sentence that starts in italics leaves every later sentence its own audio', async () => {
    const controller = await setUp(
      '<p><em>Yes</em>, she said. It rained.</p><p>The storm passed by noon.</p>',
    );
    await controller.ensureTimeline();
    const listened = registered.mock.calls.at(-1)![1];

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
    await controller.ensureTimeline();
    const listened = registered.mock.calls.at(-1)![1];

    await controller.getTTSDownloader()!.download([0]);

    expect(labelsOf(listened)).toEqual(['0:0', '2:0']);
    expect(registered.mock.calls.at(-1)![1]).toEqual(listened);
  });
});
