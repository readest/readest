import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { paragraphKey, type Speech } from '@/services/tts/roleVoices';
import type { TTSRoles } from '@/services/tts/types';
import type { TTSCacheStore } from '@/services/tts/providers/cache';
import type { SpeechProvider, SpeechSynthesisRequest } from '@/services/tts/providers/types';
import type { AppService } from '@/types/system';
import type { FoliateView } from '@/types/view';
import { FakeAudioContext } from './tts-fake-audio';

// Characters' voices from the book's text to what an engine is asked for: real
// foliate marks, SSML parsing, controller and buffered engine. Only the speech
// service and the audio output are fakes.

vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => false,
}));
vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: vi.fn() } }));
// Where the next part of a long chapter starts, when a test has one.
const chunk = vi.hoisted(() => ({ next: null as ((doc: Document) => Range) | null }));
vi.mock('foliate-js/section-chunks.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  adjacentChunkAnchor: (_doc: Document, direction: number) => (direction > 0 ? chunk.next : null),
}));

const VOICES = [
  { id: 'reader', name: 'Reader', lang: 'en-US' },
  { id: 'tom', name: 'Tom', lang: 'en-US' },
  { id: 'locked', name: 'Locked', lang: 'en-US', disabled: true },
  { id: 'jean', name: 'Jean', lang: 'fr-FR' },
  { id: 'lucia', name: 'Lucía', lang: 'es-ES' },
  { id: 'pablo', name: 'Pablo', lang: 'es-ES' },
  { id: 'anna', name: 'Anna', lang: 'en-US' },
];
const ticks = (seconds: number) => seconds * 10_000_000;

let requests: SpeechSynthesisRequest[] = [];
const provider: SpeechProvider = {
  id: 'mem',
  label: 'Mem',
  init: async () => true,
  getAllVoices: async () => VOICES,
  // One second of audio a sentence, its words evenly spread.
  synthesize: async (req) => {
    requests.push(req);
    const words = req.text.match(/[\p{L}’]+/gu) ?? [];
    return {
      audio: new ArrayBuffer(24000),
      boundaries: words.map((text, i) => ({
        offset: ticks(i / words.length),
        duration: ticks(1 / words.length),
        text,
      })),
    };
  },
};

const parse = (body: string) =>
  new DOMParser().parseFromString(
    `<!DOCTYPE html><html lang="en"><body>${body}</body></html>`,
    'text/html',
  );

const roles = (voice = 'tom'): TTSRoles => ({
  enabled: true,
  characters: [
    { id: 't', name: 'Tom', aliases: [], voices: { en: voice } },
    { id: 'a', name: 'Anna', aliases: [], voices: {} },
  ],
});

const flush = async (times = 20) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
};

const setUp = async (body: string, getRoles?: () => TTSRoles | undefined) => {
  const { TTSController } = await import('@/services/tts/TTSController');
  const { BufferedTTSClient } = await import('@/services/tts/BufferedTTSClient');
  const contents = { doc: parse(body), index: 0, overlayer: { add: vi.fn(), remove: vi.fn() } };
  const view = {
    book: { sections: [{ createDocument: vi.fn(async () => parse(body)) }] },
    renderer: { getContents: () => [contents], primaryIndex: 0 },
    language: { isCJK: false, canonical: 'en' },
    getCFI: vi.fn((_index: number, range: Range) => range.toString()),
    resolveCFI: vi.fn(() => ({ anchor: () => null })),
    tts: null,
  } as unknown as FoliateView;
  const controller = new TTSController(null, view);
  const client = new BufferedTTSClient(provider, controller);
  await client.init();
  controller.ttsClient = client;
  controller.ttsLang = 'en';
  controller.getRoles = getRoles;
  await controller.initViewTTS(0);
  const { TTSUtils } = await import('@/services/tts/TTSUtils');
  TTSUtils.setPreferredVoice(client.name, 'en', 'reader');
  return { controller, client };
};

const asked = () => requests.map(({ voice, text }) => [voice, text.trim()]);

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  requests = [];
  FakeAudioContext.instances = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => vi.unstubAllGlobals());

const TEXT = '<p>“Go home,” said Tom. It was late.</p><p>Nobody moved.</p>';

describe('reading characters in their own voices', () => {
  test('a quote is spoken in its character’s voice, the rest in the reading voice', async () => {
    const { controller, client } = await setUp(TEXT, () => roles());
    void controller.start();
    await flush();
    expect(asked().slice(0, 3)).toEqual([
      ['tom', '“Go home,”'],
      ['reader', 'said Tom.'],
      ['reader', 'It was late.'],
    ]);
    await controller.stop();
    expect(client.getVoiceId()).toBe('reader');
  });

  test('a sentence in two voices is as long as its parts, once they are there', async () => {
    const { controller } = await setUp(TEXT, () => roles());
    void controller.start();
    await flush();
    const timeline = (await controller.ensureTimeline())!;
    const { getMeasuredDuration } = await import('@/services/tts/ttsDuration');
    const parts = [
      getMeasuredDuration('tom', 'Go home'),
      getMeasuredDuration('reader', 'said Tom'),
    ];
    expect(timeline.positionAt(1)).toBeCloseTo(parts[0]! + parts[1]!);
    // The player's buffer bar goes on past it.
    expect(timeline.getBufferedFraction(0)).toBe(1);
    await controller.stop();
  });

  test('a sentence all in a character’s voice is as long as in that voice', async () => {
    const { controller } = await setUp('<p>Tom: “Go home.”</p><p>Tom: “Run! Now!”</p>', () =>
      roles(),
    );
    void controller.start();
    await flush();
    expect(asked()).toContainEqual(['tom', 'Now!”']);
    const timeline = (await controller.ensureTimeline())!;
    expect(timeline.getMeasuredFraction()).toBe(1);
    await controller.stop();
  });

  test('preparing the next paragraphs leaves the reading where it is', async () => {
    const quotes = '<p>Tom sat. “Go home.” He left.</p><p>It rained. “Yes,” said Tom.</p>';
    const { controller } = await setUp(quotes, () => roles());
    const tts = controller.view.tts!;
    tts.start();
    controller.dispatchSpeakMark({ offset: 0, name: '1', text: '“Go home.”', language: 'en' });
    await controller.preloadNextSSML();
    expect(asked()).toContainEqual(['tom', '“Yes,”']);
    expect(tts.getLastRange()!.toString().trim()).toBe('“Go home.”');
    expect(tts.nextMark()).toContain('He left.');
  });

  test('also when the next part of the chapter starts partway through a paragraph', async () => {
    const { controller } = await setUp('<p>Tom sat. It rained. It blew. He left.</p>', () =>
      roles(),
    );
    const tts = controller.view.tts!;
    tts.start();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Tom sat.', language: 'en' });
    chunk.next = (doc) => {
      const range = doc.createRange();
      const text = doc.querySelector('p')!.firstChild!;
      range.setStart(text, 'Tom sat. It rained. '.length);
      range.setEnd(text, 'Tom sat. It rained. It blew.'.length);
      return range;
    };
    await controller.preloadNextSSML();
    chunk.next = null;
    expect(asked()).toContainEqual(['reader', 'It blew.']);
    expect(tts.getLastRange()!.toString().trim()).toBe('Tom sat.');
  });

  // The player names it, and picking a voice starts from it.
  test('the reading voice stays the session’s when a quote comes last', async () => {
    const { controller, client } = await setUp('<p>Tom sat down. “Go home.”</p>', () => roles());
    void controller.start();
    await flush();
    expect(asked().at(-1)).toEqual(['tom', '“Go home.”']);
    expect(client.getVoiceId()).toBe('reader');
    await controller.stop();
  });

  test.each([
    ['switched off', () => ({ ...roles(), enabled: false })],
    ['a voice of another engine', () => roles('someone')],
    ['a voice the plan lacks', () => roles('locked')],
    ['a voice of another language', () => roles('jean')],
  ])('%s: the reading voice speaks it all', async (_case, getRoles) => {
    const { controller } = await setUp(TEXT, getRoles);
    void controller.start();
    await flush();
    expect(new Set(requests.map(({ voice }) => voice))).toEqual(new Set(['reader']));
    await controller.stop();
  });

  test('starting partway through a paragraph keeps the speaker', async () => {
    const body = '<p>“Tom is here. Go home,” said Tom.</p><p>Nobody moved.</p>';
    const { controller } = await setUp(body, () => roles());
    const tts = controller.view.tts!;
    tts.start();
    tts.setMark('1');
    // Next or Previous can come while the text is still being prepared.
    let reading = '';
    controller.preprocessCallback = async (ssml) => {
      reading ||= tts.getLastRange()?.toString() ?? '-';
      return ssml;
    };
    void controller.start();
    await flush();
    expect(asked().slice(0, 2)).toEqual([
      ['tom', 'Go home,”'],
      ['reader', 'said Tom.'],
    ]);
    expect(reading).toBe('Go home,” said Tom.');
    await controller.stop();
  });

  test('the only paragraph, and the last, know what came before too', async () => {
    for (const body of ['<p>“Oh. Go,” said Tom.</p>', '<p>One.</p><p>“Oh. Go,” said Tom.</p>']) {
      requests = [];
      const { controller } = await setUp(body, () => roles());
      const tts = controller.view.tts!;
      tts.start();
      if (body.includes('One')) tts.next();
      tts.setMark('1');
      void controller.start();
      await flush();
      expect(asked()[0]).toEqual(['tom', 'Go,”']);
      await controller.stop();
    }
  });

  test('closing the book while listening keeps the voices', async () => {
    let settings: TTSRoles | undefined = roles();
    const { controller } = await setUp(
      '<p>It was late.</p><p>“Go home,” said Tom.</p>',
      () => settings,
    );
    void controller.start();
    await flush();
    // The reader's stores are emptied as it closes.
    settings = undefined;
    controller.detachView();
    requests = [];
    void controller.forward();
    await flush();
    expect(asked()[0]).toEqual(['tom', '“Go home,”']);
    await controller.stop();
  });

  test('and a voice picked just before it closes', async () => {
    let settings = roles();
    const { controller } = await setUp(
      '<p>It was late.</p><p>“Go home,” said Tom.</p>',
      () => settings,
    );
    void controller.start();
    await flush();
    settings = roles('anna');
    controller.detachView();
    requests = [];
    void controller.forward();
    await flush();
    expect(asked()[0]).toEqual(['anna', '“Go home,”']);
    await controller.stop();
  });

  test('a voice whose id has the marks the text is cleaned of', async () => {
    VOICES.push({ id: 'my*voice...–2', name: 'Mine', lang: 'en-US' });
    const { controller } = await setUp('<p>“Go home,” said Tom.</p>', () => roles('my*voice...–2'));
    void controller.start();
    await flush();
    VOICES.pop();
    expect(asked()[0]).toEqual(['my*voice...–2', '“Go home,”']);
    await controller.stop();
  });

  test('the lengths of stored lines are looked up in the characters’ voices too', async () => {
    const { controller, client } = await setUp(TEXT, () => roles());
    const getSectionDurations = vi.fn(async () => new Map<number, number>());
    const { CachingProvider } = await import('@/services/tts/providers/cache');
    const store = { getSectionDurations } as unknown as TTSCacheStore;
    Object.assign(client, { provider: new CachingProvider(provider, store) });
    await controller.ensureTimeline();
    await flush();
    expect(getSectionDurations).toHaveBeenCalledWith(0, expect.any(String), 'tom');
  });

  test('a translation read on its own has the voices too', async () => {
    const translated = '<font lang="es">—Vete a casa —dijo Tom. Era tarde.</font>';
    const { controller } = await setUp(`<p>“Go home,” said Tom.${translated}</p>`, () => ({
      enabled: true,
      characters: [{ id: 't', name: 'Tom', aliases: [], voices: { en: 'tom', es: 'pablo' } }],
    }));
    const { TTSUtils } = await import('@/services/tts/TTSUtils');
    TTSUtils.setPreferredVoice(controller.ttsClient.name, 'es', 'lucia');
    controller.setTargetLang('es');
    void controller.start();
    await flush();
    expect(asked().slice(0, 3)).toEqual([
      ['pablo', 'Vete a casa'],
      ['lucia', ',dijo Tom.'],
      ['lucia', 'Era tarde.'],
    ]);
    await controller.stop();
  });

  test('and starting partway through it', async () => {
    const translated = '<font lang="es">—Es tarde. Vete a casa —dijo Tom.</font>';
    const { controller } = await setUp(`<p>“Go home,” said Tom.${translated}</p>`, () => ({
      enabled: true,
      characters: [{ id: 't', name: 'Tom', aliases: [], voices: { es: 'pablo' } }],
    }));
    controller.setTargetLang('es');
    const tts = controller.view.tts!;
    tts.start();
    tts.setMark('1');
    void controller.start();
    await flush();
    expect(asked()[0]).toEqual(['pablo', 'Vete a casa']);
    await controller.stop();
  });

  // What is read, and so the audio already stored for it, must not change.
  test.each([
    '<p>One. <font lang="fr">* * *</font> <font lang="fr">·</font></p>',
    '<p>One · two… <font lang="fr">Bonjour — oui.</font> * <font lang="fr">* * *</font></p>',
    '<p><em>Yes</em> — no.<br/>Then <font lang="fr">oui</font> * and · so on...</p>',
  ])('without characters %s is read as before', async (body) => {
    const { filterSSMLWithLang } = await import('@/utils/ssml');
    for (const target of ['', 'en', 'fr']) {
      const { controller } = await setUp(body);
      controller.setTargetLang(target);
      let read = '';
      controller.preprocessCallback = async (ssml) => {
        read ||= ssml;
        return ssml;
      };
      const written = controller.view.tts!.start()!;
      void controller.start();
      await flush();
      await controller.stop();
      const cleaned = written
        .replace(/<emphasis[^>]*>([^<]+)<\/emphasis>/g, '$1')
        .replace(/[–—]/g, ',')
        .replace('<break/>', ' ')
        .replace(/\.{3,}/g, '   ')
        .replace(/……/g, '  ')
        .replace(/\*/g, ' ')
        .replace(/·/g, ' ');
      expect(read).toBe(target ? filterSSMLWithLang(cleaned, target) : cleaned);
    }
  });

  test('a download asks for the voices listening does', async () => {
    const { controller } = await setUp(TEXT, () => roles());
    const warmed: unknown[] = [];
    Object.assign(controller.ttsEdgeClient, {
      initialized: true,
      canDownload: () => true,
      registerSectionManifest: vi.fn(),
      compactCache: vi.fn(),
      cachedSentences: undefined,
      prefetchSentences: undefined,
      warmSentence: async (_s: number, _o: number, parts: { voice?: string; text: string }[]) => {
        warmed.push(parts.map(({ voice, text }) => [voice, text.trim()]));
        return true;
      },
    });
    controller.ttsClient = controller.ttsEdgeClient;
    await controller.getTTSDownloader()!.download([0]);
    expect(warmed).toEqual([
      [
        ['tom', '“Go home,”'],
        [undefined, 'said Tom.'],
      ],
      [[undefined, 'It was late.']],
      [[undefined, 'Nobody moved.']],
    ]);
  });
});

// Who says what no name next to a quote tells, found earlier with AI.
describe('with speakers found for the book', () => {
  const BODY =
    '<p>“Is it raining?” said Anna.</p><p>“It is. Go <em>home</em> &amp; stay—now.” The door shut.</p>';
  const PARAGRAPH = '“It is. Go home & stay—now.” The door shut.';
  const speakersFile = (text: string, speakers: (string | null)[], section = 0) => ({
    exists: async (path: string) => path === 'hash/speakers.json',
    readFile: async () => JSON.stringify({ [section]: { [paragraphKey(text)]: speakers } }),
  });
  const setUpFound = async (file: object, body = BODY) => {
    const session = await setUp(body, () => roles());
    session.controller.appService = file as unknown as AppService;
    session.controller.bookKey = 'hash-view';
    return session;
  };

  test('the paragraphs are listed as they are looked up later', async () => {
    const { controller } = await setUpFound(speakersFile('', []));
    const [first, second] = await controller.listDialogue(0);
    expect(first!.speakers.map((speaker) => speaker?.name)).toEqual(['Anna']);
    expect(second!.text.trim()).toBe(PARAGRAPH);
    expect(second!.speakers).toEqual([undefined]);
  });

  test('the quote is read in that character’s voice', async () => {
    const { controller } = await setUpFound(speakersFile(PARAGRAPH, ['t']));
    void controller.start();
    await flush();
    void controller.forward();
    await flush();
    const voices = new Map(asked().map(([voice, text]) => [text, voice]));
    expect(voices.get('“Is it raining?”')).toBe('reader');
    expect(voices.get('“It is.')).toBe('tom');
    expect(voices.get('The door shut.')).toBe('reader');
    await controller.stop();
  });

  const namesOf = (speech: Speech[] = []) =>
    speech.map(({ speaker }) => speaker?.name ?? 'reading voice').join(', ');

  // In a paragraph once; a new one can be someone else's, so there again.
  test('the lyrics name who speaks', async () => {
    const more = '<p>“Go,” said Tom; “no,” said Anna.</p><p>Anna: “Yes.”</p><p>Anna: “No.”</p>';
    const { controller } = await setUpFound(speakersFile(PARAGRAPH, ['t']), BODY + more);
    const { lines, speakers } = (await controller.getLyrics())!;
    expect(lines.map((line, i) => [namesOf(speakers?.[i]), line])).toEqual([
      ['Anna', '“Is it raining?”'],
      ['', 'said Anna.'],
      ['Tom', '“It is.'],
      ['', 'Go home & stay—now.”'],
      ['', 'The door shut.'],
      ['Tom, Anna', '“Go,” said Tom; “no,” said Anna.'],
      ['Anna', 'Anna: “Yes.”'],
      ['Anna', 'Anna: “No.”'],
    ]);
    // Reading aloud goes on where it was.
    expect(controller.getCurrentLyricIndex()).toBe(-1);

    controller.getRoles = () => ({ ...roles(), enabled: false });
    expect((await controller.getLyrics())!.speakers).toBeUndefined();
  });

  // One pick for all of them: a paragraph is mostly one person's.
  test('a name stands for what they say in a row, also around narration', async () => {
    const text = '“One.” He sat. “Two.” Anna: “Three.” He left. “Four.” “Five.”';
    const { controller } = await setUpFound(
      {
        exists: async () => true,
        readFile: async () =>
          JSON.stringify({ picked: { 0: { [paragraphKey(text)]: ['t', 't', null, 't', ''] } } }),
      },
      `<p>${text}</p>`,
    );
    controller.bookKey = 'rows-view';
    const { lines, speakers } = (await controller.getLyrics())!;
    const shown = lines.flatMap((line, i) =>
      speakers![i]!.map((speech) => [line, namesOf([speech]), speech.quotes]),
    );
    expect(shown).toEqual([
      ['“One.”', 'Tom', [0, 1]],
      ['“Two.”', 'Tom', [0, 1]],
      ['Anna: “Three.”', 'Anna', [2]],
      ['“Four.”', 'Tom', [3]],
      ['“Five.”', 'reading voice', [4]],
    ]);
    expect(speakers!.flat().every(({ paragraph }) => paragraph === paragraphKey(text))).toBe(true);
  });

  test('a quote the AI looked at and couldn’t place can be given to someone too', async () => {
    const asked = '“One.” He sat. “Two.”';
    const { controller } = await setUpFound(
      speakersFile(asked, [null, null]),
      `<p>${asked}</p><p>“Not asked about yet.”</p>`,
    );
    const { lines, speakers } = (await controller.getLyrics())!;
    expect(lines.map((line, i) => [line, speakers![i]!.map(({ quotes }) => quotes)])).toEqual([
      ['“One.”', [[0, 1]]],
      ['He sat.', []],
      ['“Two.”', [[0, 1]]],
      ['“Not asked about yet.”', []],
    ]);
    expect(namesOf(speakers![0])).toBe('reading voice');
  });

  test('and in a translation read on its own', async () => {
    const said = '“Vete”, dijo él.';
    const { controller } = await setUpFound(
      speakersFile(said, ['t']),
      `<p>“Go,” he said. <font lang="es">${said}</font></p>`,
    );
    controller.setTargetLang('es');
    const { lines, speakers } = (await controller.getLyrics())!;
    expect(lines).toEqual(['“Go,” he said.', said]);
    expect(speakers!.map(namesOf)).toEqual(['', 'Tom']);
  });

  test('or in that of the one the reader picked instead', async () => {
    const file = {
      exists: async () => true,
      readFile: async () =>
        JSON.stringify({
          0: { [paragraphKey(PARAGRAPH)]: ['t'] },
          picked: {
            0: {
              [paragraphKey(PARAGRAPH)]: [''],
              [paragraphKey('“Is it raining?” said Anna.')]: ['t'],
            },
          },
        }),
    };
    const { controller } = await setUpFound(file);
    controller.bookKey = 'picked-view';
    void controller.start();
    await flush();
    void controller.forward();
    await flush();
    const voices = new Map(asked().map(([voice, text]) => [text, voice]));
    expect(voices.get('“Is it raining?”')).toBe('tom');
    expect(voices.get('“It is.')).toBe('reader');
    await controller.stop();
  });

  test('also in a chapter’s last paragraph, which the page can have a line break after', async () => {
    const { controller } = await setUpFound(speakersFile(PARAGRAPH, ['t']), `${BODY}\n`);
    void controller.start();
    await flush();
    void controller.forward();
    await flush();
    expect(new Map(asked().map(([voice, text]) => [text, voice])).get('“It is.')).toBe('tom');
    await controller.stop();
  });

  test('so is the start of the next chapter, prepared ahead', async () => {
    const next = BODY.slice(BODY.indexOf('</p>') + 4);
    const { controller } = await setUpFound(speakersFile(PARAGRAPH, ['t'], 1), '<p>It rained.</p>');
    controller.view.book.sections!.push({
      createDocument: async () => parse(next),
    } as unknown as NonNullable<FoliateView['book']['sections']>[number]);
    controller.view.tts!.start();
    await controller.preloadNextSSML();
    await flush();
    expect(asked().map(([voice]) => voice)).toEqual(['tom', 'tom', 'reader']);
  });

  test('a download reads another chapter with that chapter’s answers', async () => {
    const body = BODY.slice(BODY.indexOf('</p>') + 4);
    const { controller } = await setUpFound(speakersFile(PARAGRAPH, ['t'], 1), body);
    controller.view.book.sections!.push({
      createDocument: async () => parse(body),
    } as unknown as NonNullable<FoliateView['book']['sections']>[number]);
    const warmed = new Map<number, (string | undefined)[]>();
    Object.assign(controller.ttsEdgeClient, {
      initialized: true,
      canDownload: () => true,
      registerSectionManifest: vi.fn(),
      compactCache: vi.fn(),
      cachedSentences: undefined,
      prefetchSentences: undefined,
      warmSentence: async (section: number, _o: number, parts: { voice?: string }[]) => {
        warmed.set(section, [...(warmed.get(section) ?? []), ...parts.map(({ voice }) => voice)]);
        return true;
      },
    });
    controller.ttsClient = controller.ttsEdgeClient;
    await controller.getTTSDownloader()!.download([0, 1]);
    expect(new Set(warmed.get(0))).toEqual(new Set([undefined]));
    expect(new Set(warmed.get(1))).toEqual(new Set(['tom', undefined]));
  });

  test('starting partway through the paragraph too', async () => {
    const body = BODY.slice(BODY.indexOf('</p>') + 4);
    const { controller } = await setUpFound(speakersFile(PARAGRAPH, ['t']), body);
    controller.view.tts!.start();
    controller.view.tts!.setMark('1');
    void controller.start();
    await flush();
    expect(asked()[0]![0]).toBe('tom');
    expect(asked()[0]![1]).toMatch(/^Go home/);
    await controller.stop();
  });

  test.each([
    ['another section’s answer', speakersFile(PARAGRAPH, ['t'], 3)],
    ['a character since deleted', speakersFile(PARAGRAPH, ['gone'])],
    ['nobody', speakersFile(PARAGRAPH, [null])],
  ])('%s leaves it to the reading voice', async (_case, file) => {
    const { controller } = await setUpFound(file, BODY.slice(BODY.indexOf('</p>') + 4));
    void controller.start();
    await flush();
    expect(new Set(requests.map(({ voice }) => voice))).toEqual(new Set(['reader']));
    await controller.stop();
  });

  test('a name next to the quote wins', async () => {
    const { controller } = await setUpFound(
      speakersFile('“Go home,” said Tom.', ['a']),
      '<p>“Go home,” said Tom.</p>',
    );
    void controller.start();
    await flush();
    expect(asked()[0]).toEqual(['tom', '“Go home,”']);
    await controller.stop();
  });
});

describe('a sentence spoken in parts', () => {
  test('the clock goes on through it', async () => {
    const { controller, client } = await setUp(TEXT, () => roles());
    let part = '';
    controller.addEventListener('tts-speak-mark', (event) => {
      part = (event as CustomEvent).detail.text.trim();
    });
    void controller.start();
    await flush();
    const context = FakeAudioContext.instances.at(-1)!;
    const seen: [string, number][] = [];
    for (let at = 0; at < 3 && part !== 'It was late.'; at += 0.05) {
      await context.advanceTo(at);
      seen.push([part, client.getChunkPosition()!]);
    }
    const parts = new Set(seen.map(([text]) => text));
    expect(parts).toEqual(new Set(['“Go home,”', 'said Tom.', 'It was late.']));
    const positions = seen.slice(0, -1).map(([, position]) => position);
    expect(positions).toEqual([...positions].sort((x, y) => x - y));
    // The next sentence starts its own.
    await context.advanceTo(context.currentTime + 0.4);
    expect(client.getChunkPosition()).toBeLessThan(0.5);
    await controller.stop();
  });

  test('words of a later part light up where they are, not where they came first', async () => {
    const body = '<p>“Tom said go,” Tom said.</p>';
    const { controller } = await setUp(body, () => roles());
    controller.view.tts!.start();
    const lit: string[] = [];
    controller.addEventListener('tts-highlight-word', (event) => {
      lit.push((event as CustomEvent).detail.cfi);
    });
    const ranges: number[] = [];
    vi.mocked(controller.view.getCFI).mockImplementation((_index, range) => {
      ranges.push(range!.startOffset);
      return range!.toString();
    });
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: '“Tom said go,”', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said', 'go']);
    controller.dispatchSpeakWord(0);
    controller.dispatchSpeakMark({ offset: 14, name: '0', text: 'Tom said.', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said']);
    controller.dispatchSpeakWord(0);
    expect(lit).toEqual(['Tom', 'Tom']);
    expect(ranges.at(-1)).toBe('“Tom said go,” '.length);
  });

  test('nor when the book was reopened between the two', async () => {
    const body = '<p>“Tom said go,” Tom said.</p>';
    const { controller } = await setUp(body, () => roles());
    controller.view.tts!.start();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: '“Tom said go,”', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said', 'go']);

    const doc = parse(body);
    const ranges: Range[] = [];
    const reopened = {
      ...controller.view,
      renderer: {
        getContents: () => [{ doc, index: 0, overlayer: { add: vi.fn(), remove: vi.fn() } }],
        primaryIndex: 0,
      },
      getCFI: (_index: number, range: Range) => {
        ranges.push(range);
        return range.toString();
      },
      resolveCFI: () => ({
        anchor: () => {
          const range = doc.createRange();
          range.selectNodeContents(doc.querySelector('p')!);
          return range;
        },
      }),
      tts: null,
    } as unknown as FoliateView;
    await controller.attachView(reopened, { bookKey: 'book-1', getRoles: () => roles() });
    controller.dispatchSpeakMark({ offset: 14, name: '0', text: 'Tom said.', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said']);
    controller.dispatchSpeakWord(0);
    const lit = ranges.at(-1)!;
    expect([lit.toString(), lit.startOffset]).toEqual(['Tom', '“Tom said go,” '.length]);
    expect(lit.startContainer.ownerDocument).toBe(doc);
  });

  // A character's service can give no word times when the reading voice's does.
  test('nor when the earlier part had no word times', async () => {
    const { controller } = await setUp('<p>“Tom said go,” Tom said.</p>', () => roles());
    controller.view.tts!.start();
    const starts: number[] = [];
    vi.mocked(controller.view.getCFI).mockImplementation((_index, range) => {
      starts.push(range!.startOffset);
      return range!.toString();
    });
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: '“Tom said go,”', language: 'en' });
    controller.prepareSpeakWords([]);
    controller.dispatchSpeakMark({ offset: 14, name: '0', text: ' Tom said.', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said']);
    controller.dispatchSpeakWord(0);
    expect(starts.at(-1)).toBe('“Tom said go,” '.length);
  });

  test.each([
    ['none of the earlier part’s words were', ['nineteen', 'ninety']],
    ['its last words were not', ['go', 'nineteen', 'ninety']],
  ])('nor when %s found on the page', async (_what, words) => {
    const { controller } = await setUp('<p>“Go, Tom, 1990,” Tom said.</p>', () => roles());
    controller.view.tts!.start();
    const starts: number[] = [];
    vi.mocked(controller.view.getCFI).mockImplementation((_index, range) => {
      starts.push(range!.startOffset);
      return range!.toString();
    });
    controller.dispatchSpeakMark({
      offset: 0,
      name: '0',
      text: '“Go, Tom, 1990,”',
      language: 'en',
    });
    controller.prepareSpeakWords(words);
    controller.dispatchSpeakMark({ offset: 16, name: '0', text: ' Tom said.', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said']);
    controller.dispatchSpeakWord(0);
    expect(starts.at(-1)).toBe('“Go, Tom, 1990,” '.length);
  });

  test('nor when a part with word times came before that one', async () => {
    const { controller } = await setUp('<p>Tom said — “It is I,” I agreed.</p>', () => roles());
    controller.view.tts!.start();
    const starts: number[] = [];
    vi.mocked(controller.view.getCFI).mockImplementation((_index, range) => {
      starts.push(range!.startOffset);
      return range!.toString();
    });
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Tom said — ', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said']);
    controller.dispatchSpeakMark({ offset: 11, name: '0', text: '“It is I,”', language: 'en' });
    controller.prepareSpeakWords([]);
    controller.dispatchSpeakMark({ offset: 21, name: '0', text: ' I agreed.', language: 'en' });
    controller.prepareSpeakWords(['I', 'agreed']);
    controller.dispatchSpeakWord(0);
    expect(starts.at(-1)).toBe('Tom said — “It is I,” '.length);
  });

  test('nor when that part is spoken in other characters than it is written in', async () => {
    const { controller } = await setUp('<p>“Tom — go,” Tom said.</p>', () => roles());
    controller.view.tts!.start();
    const starts: number[] = [];
    vi.mocked(controller.view.getCFI).mockImplementation((_index, range) => {
      starts.push(range!.startOffset);
      return range!.toString();
    });
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: '“Tom , go,”', language: 'en' });
    controller.prepareSpeakWords([]);
    controller.dispatchSpeakMark({ offset: 11, name: '0', text: ' Tom said.', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said']);
    controller.dispatchSpeakWord(0);
    expect(starts.at(-1)).toBe('“Tom — go,” '.length);
  });

  test('nor when both came before', async () => {
    const { controller } = await setUp('<p>Tom said — “I—I,” I agreed.</p>', () => roles());
    controller.view.tts!.start();
    const starts: number[] = [];
    vi.mocked(controller.view.getCFI).mockImplementation((_index, range) => {
      starts.push(range!.startOffset);
      return range!.toString();
    });
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Tom said ,', language: 'en' });
    controller.prepareSpeakWords(['Tom', 'said']);
    controller.dispatchSpeakMark({ offset: 11, name: '0', text: '“I,I,”', language: 'en' });
    controller.prepareSpeakWords([]);
    controller.dispatchSpeakMark({ offset: 17, name: '0', text: ' I agreed.', language: 'en' });
    controller.prepareSpeakWords(['I', 'agreed']);
    controller.dispatchSpeakWord(0);
    expect(starts.at(-1)).toBe('Tom said — “I—I,” '.length);
  });

  // Its first sentence has the same mark as the last paragraph's, and can start
  // after something that isn't spoken.
  test('words of the next paragraph are looked for from its start', async () => {
    const { controller } = await setUp('<p>“Tom said go.”</p><p>* Tom said.</p>', () => roles());
    const lit: string[] = [];
    controller.addEventListener('tts-highlight-word', (event) => {
      lit.push((event as CustomEvent).detail.cfi);
    });
    const speak = (offset: number, text: string, words: string[]) => {
      controller.dispatchSpeakMark({ offset, name: '0', text, language: 'en' });
      controller.prepareSpeakWords(words);
      controller.dispatchSpeakWord(0);
    };
    controller.view.tts!.start();
    speak(0, '“Tom said go.”', ['Tom', 'said', 'go']);
    controller.view.tts!.next();
    speak(2, 'Tom said.', ['Tom', 'said']);
    expect(lit).toEqual(['Tom', 'Tom']);
  });
});
