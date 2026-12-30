// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const h = vi.hoisted(() => ({
  token: 'token' as string | null,
  // The session can't refresh, as offline: the shown account's token stays.
  sessionLost: false,
  // What getAccessToken waits for, as a session refresh would.
  sessionWait: Promise.resolve(),
  selfHosted: false,
  premium: true,
  onDevice: false,
  spoilerFree: true,
  targetLang: 'de',
  location: '',
  goTo: vi.fn(),
  generateChatText: vi.fn(),
  bookData: {} as Record<string, unknown>,
  appService: {} as Record<string, unknown>,
}));

vi.mock('@/utils/access', () => ({
  getAccessToken: async () => {
    await h.sessionWait;
    return h.sessionLost ? null : h.token;
  },
  getSignedInToken: () => h.token,
  isCustomTranslatorAllowed: (token: string | null) => !!token && h.premium,
  isSelfHosted: () => h.selfHosted,
}));
vi.mock('@/services/translators/custom/openaiCompatible', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/translators/custom/openaiCompatible')>()),
  generateChatText: h.generateChatText,
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  default: { getAppService: async () => h.appService },
}));
vi.mock('@/services/translators/custom/onDevice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/translators/custom/onDevice')>()),
  isOnDeviceLLMSupported: () => h.onDevice,
  prepareOnDevice: async () => ({ contextSize: 4096, languages: [] }),
}));
vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => ({ location: h.location }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: { getState: () => ({ getBookData: () => h.bookData }) },
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    subscribe: () => () => {},
    getState: () => ({
      viewStates: { 'other-1': {} },
      getViewSettings: () => ({
        translateTargetLang: h.targetLang,
        xraySpoilerFree: h.spoilerFree,
      }),
      getView: () => ({ goTo: h.goTo }),
    }),
  },
}));

import { HlcGenerator } from '@/libs/crdt';
import { createBookshelf, defaultBookshelves } from '@/services/bookshelves/definitions';
import { applyBookshelfDraft } from '@/services/bookshelves/state';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { xrayProvider } from '@/services/dictionaries/providers/xrayProvider';
import { readPassages, type XRayPassage } from '@/services/xray/bookText';
import { extractXRay, groundXRay } from '@/services/xray/extract';
import { estimateTokens } from '@/services/xray/tokens';
import { XRay } from '@/services/xray/snapshot';
import { cfiOfMention, countMentions, findMentions } from '@/services/xray/mentions';
import { getDisplayXRay } from '@/services/xray/shelves';
import { __resetXRayStoreForTests } from '@/services/xray/store';
import {
  __resetXRaySeriesForTests,
  clearBookXRay,
  countBookMentions,
  endQuoteVisit,
  getBookMentions,
  getBookXRay,
  openMention,
  openQuote,
  stopXRayUpdate,
  updateXRay,
  useXRayStore,
} from '@/services/xray/xrayService';
import type { XRayData } from '@/services/xray/types';
import { type BookDoc, DocumentLoader } from '@/libs/document';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { eventDispatcher } from '@/utils/event';

const BOOK = 'hash-1';
const mergeXRay = (batches: XRayData[]) => {
  const xray = new XRay();
  for (const batch of batches) xray.add(batch);
  return xray;
};
const CHAPTERS = [
  'Anna met Boris in Kazan. ',
  'Boris betrayed Anna at sea. ',
  'Anna forgave Boris. ',
];
const CJK_CHAPTERS = ['安娜在喀山遇見了鮑里斯。', '鮑里斯在海上背叛了安娜。', '安娜原諒了鮑里斯。'];

const createBook = (repeat = 60, chapters = CHAPTERS) => {
  const parsed: number[] = [];
  const sections = chapters.map((text, index) => ({
    createDocument: async () => {
      parsed.push(index);
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = `<p>${text.repeat(repeat)}</p>`;
      return doc;
    },
  }));
  return { bookDoc: { sections } as unknown as BookDoc, parsed };
};
const pageAt = (section: number, offset = 0) => `epubcfi(/6/${(section + 1) * 2}!/4/2/1:${offset})`;
const collect = async (bookDoc: BookDoc, position: number, location: string) => {
  const passages: XRayPassage[] = [];
  for await (const passage of readPassages(bookDoc, position, location)) passages.push(passage);
  return passages;
};

const entity = (name: string, quote: string, passage = 0, aliases: string[] = []) => ({
  name,
  type: 'character',
  aliases,
  description: `${name} description`,
  facts: [{ key: 'Home', value: 'Kazan' }],
  quotes: [{ passage, text: quote }],
});
const reply = (...entities: object[]) => JSON.stringify({ entities });

let db: NodeDatabaseService;
beforeEach(async () => {
  db = (await NodeDatabaseService.open(':memory:')) as NodeDatabaseService;
  await migrate(db, getMigrations('xray'));
  h.appService = { openDatabase: async () => db };
  h.token = 'token';
  h.sessionLost = false;
  h.sessionWait = Promise.resolve();
  h.selfHosted = false;
  h.premium = true;
  h.onDevice = false;
  h.spoilerFree = true;
  h.targetLang = 'de';
  h.generateChatText.mockReset();
  useCustomTranslatorStore.setState({
    loaded: true,
    translators: [{ id: 'llm', type: 'openai-compatible', name: 'LLM', addedAt: 1, updatedAt: 1 }],
  });
  useXRayStore.setState({ updates: {}, revision: 0 });
  __resetXRayStoreForTests();
});
afterEach(() => db.close());

describe('a book without text, such as a comic', () => {
  it('has no passages and no mentions', async () => {
    const sections = [{ load: async () => 'page.jpg' }, { load: async () => 'page.jpg' }];
    const bookDoc = { sections } as unknown as BookDoc;
    await expect(collect(bookDoc, -1, pageAt(1))).resolves.toEqual([]);
    await expect(findMentions(bookDoc, pageAt(1), ['Anna'], 2)).resolves.toEqual({
      count: 0,
      mentions: [],
    });
  });
});

describe('counting mentions', () => {
  it('reads on from the page, then back, until it has enough', async () => {
    // About 130,000 characters each.
    const names = ['Anna', 'Boris', 'Clara', 'Dmitri', 'Elena'];
    const long = createBook(
      1,
      names.map((name) => `${name} left. `.padEnd(130_000, 'and so on ')),
    );
    const people = names.map((name) => [name]);
    const readFrom = async (section: number) => {
      long.parsed.length = 0;
      return [await countMentions(long.bookDoc, pageAt(section), people), [...long.parsed]];
    };
    expect(await readFrom(1)).toEqual([
      [0, 1, 1, 1, 0],
      [1, 2, 3],
    ]);
    expect(await readFrom(4)).toEqual([
      [0, 0, 1, 1, 1],
      [4, 3, 2],
    ]);
  });

  it('stops within a chapter that is longer than enough', async () => {
    const whole = createBook(1, [`${'Anna left. '.padEnd(300_000, 'and so on ')} Boris stayed.`]);
    await expect(countMentions(whole.bookDoc, pageAt(0), [['Anna'], ['Boris']])).resolves.toEqual([
      1, 0,
    ]);
    // Where it stops, a part of a name is no name, and a whole one is.
    const cut = (names: string) =>
      countMentions(createBook(1, [`${'x '.repeat(149_999)}${names} left.`]).bookDoc, pageAt(0), [
        ['Bo'],
        ['Bor'],
      ]);
    await expect(cut('Boris')).resolves.toEqual([0, 0]);
    await expect(cut('Bor')).resolves.toEqual([0, 0]);
    await expect(cut('Bo')).resolves.toEqual([1, 0]);
  });

  it('counts by id, for the open book', async () => {
    h.bookData['bookDoc'] = createBook(60).bookDoc;
    h.location = pageAt(1);
    const cast = [
      { id: 'a', name: 'Anna', aliases: [] },
      { id: 'b', name: 'Borya', aliases: ['Boris'] },
      { id: 'c', name: 'Clara', aliases: [] },
    ];
    expect([...(await countBookMentions(BOOK, cast))]).toEqual([
      ['a', 180],
      ['b', 180],
      ['c', 0],
    ]);
  });
});

describe('front matter', () => {
  it('is left out of passages and mentions', async () => {
    const pages = [
      'Anna, a novel',
      'Contents: Anna dies',
      'About Anna',
      'Anna met Boris.',
      'Anna left.',
    ];
    const sections = pages.map((text, index) => ({
      id: `s${index}`,
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = `<p>${text}</p>`;
        return doc;
      },
    }));
    const landmarks = [
      { type: ['title-page'], href: 's0' },
      { type: ['bodymatter'], href: 's2' },
      { type: ['toc'], href: 's1' },
      { type: ['text'], href: 's3' },
    ];
    const resolveHref = (href: string) => ({ index: Number(href.slice(1)) });
    const bookDoc = { sections, landmarks, resolveHref } as unknown as BookDoc;
    const passages = await collect(bookDoc, -1, pageAt(4, 5));
    expect(passages.map(({ text }) => text)).toEqual(['About Anna ', 'Anna met Boris. ', 'Anna ']);
    const { count, mentions } = await findMentions(bookDoc, pageAt(4, 5), ['Anna'], 5);
    expect(count).toBe(3);
    expect(mentions[0]!.text).toBe('About Anna');
    await expect(
      countMentions(bookDoc, pageAt(4, 5), [['Anna'], ['Bo', 'Boris'], ['Ivan']]),
    ).resolves.toEqual([3, 1, 0]);
  });

  it('keeps a story that starts at the first section', async () => {
    const sections = ['Anna met Boris.', 'Anna left.'].map((text, index) => ({
      id: `s${index}`,
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = `<p>${text}</p>`;
        return doc;
      },
    }));
    const landmarks = [
      { type: ['bodymatter'], href: 's0' },
      { type: ['text'], href: 's1' },
    ];
    const resolveHref = (href: string) => ({ index: Number(href.slice(1)) });
    const bookDoc = { sections, landmarks, resolveHref } as unknown as BookDoc;
    const passages = await collect(bookDoc, -1, pageAt(1, 4));
    expect(passages.map(({ text }) => text)).toEqual(['Anna met Boris. ', 'Anna']);
  });

  const twoPages = () =>
    ['Anna, a novel. Anna met Boris.', 'Anna left.'].map((text, index) => ({
      id: `s${index}`,
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = `<p>${text}</p>`;
        return doc;
      },
    }));

  it('keeps a section where the story starts after its title page', async () => {
    // A book in one file, or a title page and the first chapter in one.
    const landmarks = [
      { type: ['title-page'], href: 's0' },
      { type: ['bodymatter'], href: 's0#start' },
    ];
    const resolveHref = (href: string) => ({ index: Number(href.slice(1, 2)) });
    const bookDoc = { sections: twoPages(), landmarks, resolveHref } as unknown as BookDoc;
    const passages = await collect(bookDoc, -1, pageAt(1, 4));
    expect(passages.map(({ text }) => text)).toEqual(['Anna, a novel. Anna met Boris. ', 'Anna']);
  });

  it('reads the book when a landmark cannot be resolved', async () => {
    const landmarks = [
      { type: ['title-page'], href: '%E0' },
      { type: ['bodymatter'], href: 's1' },
    ];
    // As foliate does, with decodeURI.
    const resolveHref = (href: string) => ({ index: Number(decodeURI(href).slice(1)) });
    const bookDoc = { sections: twoPages(), landmarks, resolveHref } as unknown as BookDoc;
    const passages = await collect(bookDoc, -1, pageAt(1, 4));
    expect(passages.map(({ text }) => text)).toEqual(['Anna']);
  });
});

describe('readPassages', () => {
  it('ends before the page being read and parses only the sections it needs', async () => {
    const { bookDoc, parsed } = createBook();
    const read = await collect(bookDoc, -1, pageAt(1, 1100));
    expect(read.some(({ text }) => text.includes('met Boris'))).toBe(true);
    expect(read.filter(({ text }) => text.includes('betrayed')).length).toBeGreaterThan(0);
    expect(read.at(-1)!.text.length).toBeLessThan(1000);
    expect(read.some(({ text }) => text.includes('forgave'))).toBe(false);

    parsed.length = 0;
    const next = await collect(bookDoc, read.at(-1)!.position, pageAt(2));
    expect(next.every(({ text }) => text.includes('betrayed'))).toBe(true);
    expect(parsed).not.toContain(0);
    // Nothing is read twice, and nothing is skipped.
    expect([...read, ...next].map(({ text }) => text).join('')).toBe(
      `${CHAPTERS[0]!.repeat(60)}${CHAPTERS[1]!.repeat(60)}`,
    );
  });
});

describe('estimateTokens', () => {
  it('counts about four characters a token, and a token for each CJK character', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    expect(estimateTokens('紅樓夢')).toBe(3);
    expect(estimateTokens('かなカナ한글')).toBe(6);
    // CJK punctuation counts as other characters.
    expect(estimateTokens('賈寶玉，Anna。')).toBe(3 + 6 / 4);
  });
});

describe('groundXRay', () => {
  const passages: XRayPassage[] = [
    { position: 0, text: 'Soon Anna met Boris.', cfiAt: (offset) => `cfi-${offset}` },
    { position: 1, text: 'Then Clara left.', cfiAt: (offset) => `next-${offset}` },
  ];

  it('keeps only items quoted from the passages sent', () => {
    const data = groundXRay(
      {
        entities: [
          entity('Anna', 'Anna met Boris.'),
          entity('Boris', 'Boris is the killer.'),
          { name: 'broken' },
        ],
        events: 'not a list',
      },
      passages,
    );
    expect(data.entities.map(({ name }) => name)).toEqual(['Anna']);
    expect(data.entities[0]!.quotes).toEqual([{ text: 'Anna met Boris.', cfi: 'cfi-5' }]);
    expect(data.events).toEqual([]);
  });

  it('keeps the gender of a character, where the reply gives one', () => {
    const { entities } = groundXRay(
      {
        entities: [
          { ...entity('Anna', 'Anna met Boris.'), gender: 'female' },
          { ...entity('Boris', 'Anna met Boris.'), gender: 'unknown' },
          { ...entity('Clara', 'Clara left.'), type: 'location', gender: 'female' },
        ],
      },
      passages,
    );
    expect(entities.map(({ gender }) => gender)).toEqual(['female', undefined, undefined]);
  });

  it('places a verbatim quote that the reply says is in another passage', () => {
    // Local models often number the passage wrong, then every item was lost.
    const data = groundXRay(
      { entities: [entity('Clara', 'Clara left.', 0), entity('Anna', 'Anna met Boris.', 7)] },
      passages,
    );
    expect(data.entities.map(({ quotes }) => quotes)).toEqual([
      [{ text: 'Clara left.', cfi: 'next-5' }],
      [{ text: 'Anna met Boris.', cfi: 'cfi-5' }],
    ]);
  });

  it('places a quote whose quotation marks and dashes the model restyled', () => {
    const book: XRayPassage[] = [
      {
        position: 0,
        text: '“Off with her head!” the Queen—shouting—said.',
        cfiAt: (at) => `${at}`,
      },
    ];
    const data = groundXRay(
      { entities: [entity('Queen', '"Off with her head!" the Queen-shouting-said...')] },
      book,
    );
    // As the book has it, with its opening quotation mark, to the end of the sentence.
    expect(data.entities[0]!.quotes).toEqual([
      { text: '“Off with her head!” the Queen—shouting—said.', cfi: '0' },
    ]);
  });

  // Shown in quotation marks of its own, it showed one too many: “Who are you?’ said…”
  it('keeps the quotation marks of the book where the reply quoted them', () => {
    const book: XRayPassage[] = [
      { position: 0, text: '‘Who are you?’ said the Caterpillar.', cfiAt: (at) => `${at}` },
    ];
    const data = groundXRay(
      {
        entities: [
          entity('Caterpillar', '"Who are you?" said the Caterpillar.'),
          entity('Alice', '"Who are you?"'),
          entity('Rabbit', 'Who are you?'),
        ],
      },
      book,
    );
    expect(data.entities.map(({ quotes }) => quotes[0]!.text)).toEqual([
      '‘Who are you?’ said the Caterpillar.',
      '‘Who are you?’',
      'Who are you?',
    ]);
  });

  it('places a quote whose ellipsis the model restyled', () => {
    const book: XRayPassage[] = [
      { position: 0, text: 'Wait… Anna said. And then... Boris.', cfiAt: (at) => `${at}` },
    ];
    const data = groundXRay(
      { entities: [entity('Anna', 'Wait... Anna said.'), entity('Boris', 'And then… Boris.')] },
      book,
    );
    expect(data.entities.map(({ quotes }) => quotes)).toEqual([
      [{ text: 'Wait… Anna said.', cfi: '0' }],
      [{ text: 'And then... Boris.', cfi: '17' }],
    ]);
  });

  it('places a quote with both ellipsis forms, each restyled', () => {
    const book: XRayPassage[] = [
      { position: 0, text: 'Wait… Anna... Boris.', cfiAt: (at) => `${at}` },
    ];
    const data = groundXRay({ entities: [entity('Anna', 'Wait... Anna… Boris.')] }, book);
    expect(data.entities[0]!.quotes).toEqual([{ text: 'Wait… Anna... Boris.', cfi: '0' }]);
  });

  it('places a restyled quote in the passage the reply names first', () => {
    const book: XRayPassage[] = ['Anna said... yes.', 'Anna said… yes.'].map((text, i) => ({
      position: i,
      text,
      cfiAt: (at) => `${i}:${at}`,
    }));
    const data = groundXRay({ entities: [entity('Anna', 'Anna said... yes.', 1)] }, book);
    expect(data.entities[0]!.quotes).toEqual([{ text: 'Anna said… yes.', cfi: '1:0' }]);
  });
  describe('a quote of the first words of a sentence', () => {
    const quoteOf = (text: string, quote: string) =>
      groundXRay({ entities: [entity('Anna', quote)] }, [
        { position: 0, text, cfiAt: (at) => `${at}` },
      ]).entities[0]?.quotes;

    // Asked for a few words, so that replies spend no tokens on the rest (#8360).
    it('is shown to the end of its sentence, as the book has it', () => {
      expect(quoteOf('Soon Anna met Boris. Then Clara left.', 'Anna met')).toEqual([
        { text: 'Anna met Boris.', cfi: '5' },
      ]);
      expect(quoteOf('安娜遇见了鲍里斯。然后克拉拉走了。', '安娜遇见')).toEqual([
        { text: '安娜遇见了鲍里斯。', cfi: '0' },
      ]);
      expect(quoteOf('安娜喊道……！鲍里斯走了。', '安娜喊道')).toEqual([
        { text: '安娜喊道……！', cfi: '0' },
      ]);
    });

    it('reads on where the sentence goes on in lower case', () => {
      expect(quoteOf('Anna waited… and then left. Boris stayed.', 'Anna waited')).toEqual([
        { text: 'Anna waited… and then left.', cfi: '0' },
      ]);
    });

    it('is the sentence that names the item, where its first words open more than one', () => {
      const quotesOf = (name: string) =>
        groundXRay({ entities: [entity(name, 'Anna saw')] }, [
          { position: 0, text: 'Anna saw the stranger. Anna saw Boris.', cfiAt: (at) => `${at}` },
        ]).entities[0]?.quotes;
      expect(quotesOf('Boris')).toEqual([{ text: 'Anna saw Boris.', cfi: '23' }]);
      expect(quotesOf('Anna')).toEqual([{ text: 'Anna saw the stranger.', cfi: '0' }]);
    });

    it('ends at the closing quotation mark of a sentence in quotation marks', () => {
      expect(quoteOf('‘Off with her head!’ the Queen said.', "'Off with")).toEqual([
        { text: '‘Off with her head!’', cfi: '0' },
      ]);
    });

    it('reads past the period of a decimal, an initial or a title', () => {
      expect(
        quoteOf('Anna paid 3.50 dollars to Mr. J. Boris. Then she left.', 'Anna paid'),
      ).toEqual([{ text: 'Anna paid 3.50 dollars to Mr. J. Boris.', cfi: '0' }]);
    });

    it('stays as it is when it already ends a sentence, in brackets too', () => {
      expect(quoteOf('(Anna left.) Boris stayed.', '(Anna left.)')).toEqual([
        { text: '(Anna left.)', cfi: '0' },
      ]);
    });

    it('stays as it is in a sentence too long to show', () => {
      const text = `Anna ${'went on '.repeat(60)}home.`;
      expect(quoteOf(text, 'Anna went on')).toEqual([{ text: 'Anna went on', cfi: '0' }]);
      // Its closing quotation mark would be past the limit.
      const quoted = `‘Anna ${'a'.repeat(298)}.’ Boris left.`;
      expect(quoteOf(quoted, "'Anna")).toEqual([{ text: '‘Anna', cfi: '0' }]);
    });
  });
});

describe('extractXRay', () => {
  afterEach(() => vi.useRealTimers());

  it('waits for a busy server to start its reply, then stops one gone silent', async () => {
    vi.useFakeTimers();
    let options!: { abortSignal: AbortSignal; onProgress: (type: string) => void };
    h.generateChatText.mockImplementation((_translator, sent) => {
      options = sent;
      return new Promise(() => {});
    });
    const passages = [{ position: 0, text: 'Soon Anna met Boris.', cfiAt: () => '' }];
    const input = { bookTitle: 'Sea', bookAuthor: 'A', sourceLang: 'en', targetLang: 'de' };
    const translator = useCustomTranslatorStore.getState().translators[0]!;
    void extractXRay(translator, passages, [], input, new AbortController().signal).catch(() => {});
    // The SDK starts its stream at once; a local server answers one request at
    // a time, so the others sent with it wait their turn.
    options.onProgress('start');
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(options.abortSignal.aborted).toBe(false);
    options.onProgress('text-delta');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(options.abortSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(options.abortSignal.aborted).toBe(true);
  });

  it('keeps a request waiting while another one is answered', async () => {
    vi.useFakeTimers();
    const sent: { abortSignal: AbortSignal; onProgress: (type: string) => void }[] = [];
    h.generateChatText.mockImplementation((_translator, options) => {
      sent.push(options);
      return new Promise((_done, fail) =>
        options.abortSignal.addEventListener('abort', () => fail(options.abortSignal.reason)),
      );
    });
    const passages = [{ position: 0, text: 'Soon Anna met Boris.', cfiAt: () => '' }];
    const input = { bookTitle: 'Sea', bookAuthor: 'A', sourceLang: 'en', targetLang: 'de' };
    const translator = useCustomTranslatorStore.getState().translators[0]!;
    const signal = new AbortController().signal;
    const requests = [0, 1].map(() =>
      extractXRay(translator, passages, [], input, signal).catch(() => {}),
    );
    // The server answers the first for nine minutes, then takes the second.
    for (let minute = 0; minute < 9; minute++) {
      sent[0]!.onProgress('text-delta');
      await vi.advanceTimersByTimeAsync(55_000);
    }
    expect(sent[1]!.abortSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(sent[1]!.abortSignal.aborted).toBe(true);
    // Both stopped, so none is left waiting for the tests after this one.
    await Promise.all(requests);
  });

  const extractOnce = () =>
    extractXRay(
      useCustomTranslatorStore.getState().translators[0]!,
      [{ position: 0, text: 'Soon Anna met Boris.', cfiAt: () => '' }],
      [],
      { bookTitle: 'Sea', bookAuthor: 'A', sourceLang: 'en', targetLang: 'de' },
      new AbortController().signal,
    );

  // #8013: the SDK words that abort as a failed response on Android.
  it('says a server gone silent stopped responding', async () => {
    vi.useFakeTimers();
    h.generateChatText.mockImplementation((_translator, { abortSignal, onProgress }) => {
      onProgress('text-delta');
      return new Promise((_resolve, fail) =>
        abortSignal.addEventListener('abort', () =>
          fail(new Error('Failed to process successful response')),
        ),
      );
    });
    const failed = expect(extractOnce()).rejects.toThrow('The AI provider stopped responding.');
    await vi.advanceTimersByTimeAsync(61_000);
    await failed;
  });

  // #8013: Android freezes an app in the background, and the reading of the
  // reply with it. Its timers then fire late, with the reply waiting.
  it('waits again for a reply once the app is back from a freeze', async () => {
    vi.useFakeTimers();
    let options!: { abortSignal: AbortSignal; onProgress: (type: string) => void };
    h.generateChatText.mockImplementation((_translator, sent) => {
      options = sent;
      return new Promise(() => {});
    });
    void extractOnce().catch(() => {});
    options.onProgress('text-delta');
    await vi.advanceTimersByTimeAsync(30_000);
    // Frozen for 90 seconds.
    vi.setSystemTime(Date.now() + 90_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(options.abortSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(options.abortSignal.aborted).toBe(true);
  });
});

describe('a broken reply', () => {
  const input = { bookTitle: 'Sea', bookAuthor: 'A', sourceLang: 'en', targetLang: 'de' };
  const signal = new AbortController().signal;
  const translator = () => useCustomTranslatorStore.getState().translators[0]!;
  const page = (text: string) => ({ position: 0, text: text.padEnd(1000), cfiAt: () => '' });

  it('keeps the items before where its JSON breaks', async () => {
    const good = JSON.stringify(entity('Anna', 'Anna met Boris.'));
    h.generateChatText.mockResolvedValue(`{"entities": [${good}, {"name": "Bo"ris"}]}`);
    const tooLong = vi.fn();
    const data = await extractXRay(
      translator(),
      [page('Anna met Boris.')],
      [],
      input,
      signal,
      undefined,
      tooLong,
    );
    expect(data.entities.map(({ name }) => name)).toEqual(['Anna']);
    expect(tooLong).toHaveBeenCalledWith(250);
  });

  // Each was asked again in halves, and the model asked about less from then on.
  it.each([
    ['a trailing comma', (anna: string) => `{"entities": [${anna},]}`],
    ['a closing brace too many', (anna: string) => `{"entities": [${anna}]}}`],
    ['a note after it', (anna: string) => `{"entities": [${anna}]}\nNote: {"done": true}`],
  ])('is taken whole when its JSON closes, with %s', async (_shape, write) => {
    h.generateChatText.mockResolvedValue(write(JSON.stringify(entity('Anna', 'Anna met Boris.'))));
    const passages = [1, 2, 3, 4].map(() => page('Anna met Boris.'));
    const tooLong = vi.fn();
    const data = await extractXRay(translator(), passages, [], input, signal, undefined, tooLong);
    expect(h.generateChatText).toHaveBeenCalledTimes(1);
    expect(tooLong).not.toHaveBeenCalled();
    expect(data.entities.map(({ name }) => name)).toEqual(['Anna']);
  });

  it('is asked again in halves when it has no JSON at all', async () => {
    h.generateChatText
      .mockResolvedValueOnce('Sorry, that is too much text.')
      .mockResolvedValue(reply(entity('Anna', 'Anna met Boris.', 1)));
    const passages = [1, 2, 3, 4].map(() => page('Anna met Boris.'));
    const tooLong = vi.fn();
    const data = await extractXRay(translator(), passages, [], input, signal, undefined, tooLong);
    const sent = h.generateChatText.mock.calls.map(([, { prompt }]) => JSON.parse(prompt).passages);
    expect(sent.map((part) => part.length)).toEqual([4, 2, 2]);
    expect(data.entities).toHaveLength(2);
    expect(tooLong).toHaveBeenCalledWith(1000);
  });

  it('asks again in halves about a reply cut off before its end', async () => {
    // Saved as read, the passages after the cut would never be asked about.
    const anna = JSON.stringify(entity('Anna', 'Anna met Boris.'));
    h.generateChatText
      .mockResolvedValueOnce(`{"entities": [${anna}, {"name": "Bo`)
      .mockResolvedValue(reply(entity('Boris', 'Anna met Boris.', 1)));
    const passages = [1, 2, 3, 4].map(() => page('Anna met Boris.'));
    const tooLong = vi.fn();
    const data = await extractXRay(translator(), passages, [], input, signal, undefined, tooLong);
    const sent = h.generateChatText.mock.calls.map(([, { prompt }]) => JSON.parse(prompt).passages);
    expect(sent.map((part) => part.length)).toEqual([4, 2, 2]);
    expect(data.entities.map(({ name }) => name)).toEqual(['Anna', 'Boris', 'Boris']);
    expect(tooLong).toHaveBeenCalledWith(1000);
  });

  it('keeps the names of a reply cut off that its halves missed', async () => {
    const anna = JSON.stringify(entity('anna ', 'Anna met Boris.'));
    const clara = JSON.stringify(entity('Clara', 'Anna met Boris.'));
    h.generateChatText
      .mockResolvedValueOnce(`{"entities": [${anna}, ${clara}, {"name": "Bo`)
      .mockResolvedValueOnce(reply(entity('Anna', 'Anna met Boris.')))
      .mockResolvedValueOnce(reply(entity('Boris', 'Anna met Boris.')));
    const passages = [1, 2, 3, 4].map(() => page('Anna met Boris.'));
    const data = await extractXRay(translator(), passages, [], input, signal);
    // Anna once, as the halves have her; Clara, whom they missed, from before the cut.
    expect(data.entities.map(({ name }) => name)).toEqual(['Clara', 'Anna', 'Boris']);
  });

  it('fails the batch when a half of it still has no JSON', async () => {
    // Saved as read, the half without items would never be asked about again.
    h.generateChatText
      .mockResolvedValueOnce('Sorry, that is too much text.')
      .mockResolvedValueOnce(reply(entity('Anna', 'Anna met Boris.', 1)))
      .mockResolvedValue('Sorry.');
    const passages = [1, 2, 3, 4].map(() => page('Anna met Boris.'));
    await expect(extractXRay(translator(), passages, [], input, signal)).rejects.toThrow(
      'The AI provider returned an invalid reply.',
    );
  });

  it('fails the batch when a reply cut off has no item yet', async () => {
    // Saved as read, the batch would never be asked about again.
    h.generateChatText.mockImplementation(async (_translator, { onText }) => {
      await onText('{"entities": [{"name": "Anna", "facts": [{"key": "Home", "value": "Kazan"}');
      throw Object.assign(new Error('Response stream ended without a finish reason.'), {
        name: 'AI_InvalidResponseDataError',
      });
    });
    await expect(
      extractXRay(translator(), [page('Anna met Boris.')], [], input, signal),
    ).rejects.toThrow('The AI provider returned an invalid reply.');
  });

  // Ollama ended the stream of a reply early, with requests waiting behind it.
  it('keeps the items of a reply whose stream ended early', async () => {
    const good = JSON.stringify(entity('Anna', 'Anna met Boris.'));
    h.generateChatText.mockImplementation(async (_translator, { onText }) => {
      await onText(`{"entities": [${good}, {"name": "Bo`);
      throw Object.assign(new Error('Response stream ended without a finish reason.'), {
        name: 'AI_InvalidResponseDataError',
      });
    });
    const tooLong = vi.fn();
    const data = await extractXRay(
      translator(),
      [page('Anna met Boris.')],
      [],
      input,
      signal,
      undefined,
      tooLong,
    );
    expect(data.entities.map(({ name }) => name)).toEqual(['Anna']);
    expect(tooLong).toHaveBeenCalledWith(250);
  });
});

describe('XRay', () => {
  const batch = (name: string, aliases: string[], cfi: string): XRayData => ({
    entities: [
      {
        name,
        type: 'character',
        aliases,
        description: name,
        facts: [],
        quotes: [{ text: name, cfi }],
      },
    ],
    relationships: [],
    events: [],
  });

  it('joins one character met under several names', () => {
    const merged = mergeXRay([
      batch('Anna', [], 'a'),
      batch('Anna Petrovna', ['anna'], 'b'),
      batch('Mrs. Petrovna', ['Anna Petrovna'], 'c'),
    ]);
    expect(merged.entities).toHaveLength(1);
    expect(merged.entities[0]!.aliases).toEqual(['Anna Petrovna', 'Mrs. Petrovna']);
    expect(merged.find(' mrs.  petrovna')?.name).toBe('Anna');
  });

  it('learns a gender from a later batch, and keeps the first', () => {
    const anna = (gender?: 'female' | 'male') => {
      const data = batch('Anna', [], 'a');
      return { ...data, entities: data.entities.map((each) => ({ ...each, gender })) };
    };
    const merged = mergeXRay([anna(), anna('female'), anna('male'), anna()]);
    expect(merged.entities.map(({ gender }) => gender)).toEqual(['female']);
  });

  it('joins two names once the book says they are one, and not for a shared alias', () => {
    const merged = mergeXRay([
      batch('Mr. Darcy', ['the gentleman'], 'a'),
      batch('Fitzwilliam Darcy', [], 'b'),
      batch('Mr. Wickham', ['the gentleman'], 'c'),
      batch('Fitzwilliam Darcy', ['Mr. Darcy', 'Darcy'], 'd'),
    ]);
    expect(merged.entities.map(({ name }) => name)).toEqual(['Mr. Darcy', 'Mr. Wickham']);
    expect(merged.find('darcy')).toBe(merged.find('Fitzwilliam Darcy'));
    expect(merged.find('Darcy')?.quotes.map(({ cfi }) => cfi)).toEqual(['a', 'b', 'd']);
  });
});

describe('XRay links', () => {
  it('connects the two ends of a relationship, by any of their names', () => {
    const person = (name: string, aliases: string[] = []) => ({
      ...entity(name, ''),
      type: 'character' as const,
      aliases,
      quotes: [],
    });
    const anna = person('Anna', ['Mrs. Petrovna']);
    const boris = person('Boris');
    const data: XRayData = {
      entities: [anna, boris],
      relationships: [{ source: 'mrs. petrovna', target: 'Boris', type: 'mother of', quotes: [] }],
      events: [],
    };
    const xray = mergeXRay([data]);
    expect(xray.linksOf(xray.find('Anna')!)[0]!.other?.name).toBe('Boris');
    expect(xray.linksOf(xray.find('boris')!)[0]!.other?.name).toBe('Anna');
  });
});

describe('findMentions', () => {
  it('counts a name as a word up to the page, and keeps the first and latest', async () => {
    const sections = [
      '<p>Ann saw Anna. Annabel and JoAnna slept.</p>',
      '<p>Later\n   Anna &amp; Boris left.</p><p>“No!” Anna wept.</p>',
      '<p>Anna died.</p>',
    ].map((html) => ({
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = html;
        return doc;
      },
    }));
    const bookDoc = { sections } as unknown as BookDoc;
    const { count, mentions } = await findMentions(bookDoc, pageAt(2), ['Anna'], 2);
    expect(count).toBe(3);
    expect(mentions.map(({ text }) => text)).toEqual(['Ann saw Anna.', 'Anna wept.']);
    // The quote's CFI is the name's own place, past the collapsed white space.
    const later = await findMentions(bookDoc, pageAt(2), ['Boris'], 2);
    expect(await cfiOfMention(bookDoc, later.mentions[0]!)).toBe('epubcfi(/6/4!/4/2/1:16)');
  });

  // Without its opening mark, a sentence showed a closing one of its own: “Anna, come," he said.”
  it('keeps the opening quotation mark of a sentence, and drops the closing one before it', async () => {
    const html = [
      '<p>"Wait." "Anna, come," he said.</p>',
      '<p>Er rief. »Anna, komm«, sagte er.</p>',
      "<p>'Wait.' 'Anna, come,' he said.</p>",
      '<p>« Attends. » Anna vint.</p>',
      '<p>The page being read.</p>',
    ];
    const sections = html.map((text) => ({
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = text;
        return doc;
      },
    }));
    const bookDoc = { sections } as unknown as BookDoc;
    const { mentions } = await findMentions(bookDoc, pageAt(4), ['Anna'], 4);
    expect(mentions.map(({ text }) => text)).toEqual([
      '"Anna, come," he said.',
      '»Anna, komm«, sagte er.',
      "'Anna, come,' he said.",
      'Anna vint.',
    ]);
  });

  // The sentence ends at the "!", inside the quotation marks: “Anna! showed no closing one.
  it('keeps the closing quotation mark of a sentence in quotation marks', async () => {
    const html = [
      '<p>He rose. "Anna!" he said.</p>',
      '<p>He rose. “Anna!” he said.</p>',
      '<p>Er rief. »Anna!« sagte er.</p>',
      '<p>He said, “Anna is here.” Then he left.</p>',
      '<p>The page being read.</p>',
    ];
    const sections = html.map((text) => ({
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = text;
        return doc;
      },
    }));
    const bookDoc = { sections } as unknown as BookDoc;
    const { mentions } = await findMentions(bookDoc, pageAt(4), ['Anna'], 4);
    expect(mentions.map(({ text }) => text)).toEqual([
      '"Anna!"',
      '“Anna!”',
      '»Anna!«',
      'He said, “Anna is here.',
    ]);
  });
});

describe('updateXRay', () => {
  beforeEach(() => {
    h.bookData = {
      book: { title: 'Sea', author: 'A', primaryLanguage: 'en' },
      bookDoc: createBook().bookDoc,
    };
  });

  const passagesOf = ([, options]: unknown[]): string[] =>
    JSON.parse((options as { prompt: string }).prompt).passages;

  const openAlice = async () => {
    const bytes = readFileSync(resolve(__dirname, '../../fixtures/data/sample-alice.epub'));
    const file = new File([bytes], 'sample-alice.epub');
    const { book } = await new DocumentLoader(file).open();
    h.bookData = { bookDoc: book, book: book.metadata };
    h.location = pageAt(8);
    h.onDevice = true;
    const primary = useCustomTranslatorStore.getState().translators[0]!;
    useCustomTranslatorStore.setState({
      translators: [
        { ...primary, id: 'last' },
        primary,
        { ...primary, id: 'disabled', disabled: true },
        { ...primary, id: 'next', type: 'apple-intelligence' },
      ],
    });
    const { settings, setContextTranslatorId, setContextOptions } =
      useCustomDictionaryStore.getState();
    setContextTranslatorId(primary.id);
    onTestFinished(async () => {
      useCustomDictionaryStore.setState({ settings });
      await book.destroy?.();
    });
    return { book, primary, setContextOptions };
  };

  it('shows shelf entries only outside Spoiler-Free and keeps them out of the receiving book', async () => {
    await openAlice();
    onTestFinished(__resetXRaySeriesForTests);
    h.location = pageAt(4);
    h.generateChatText.mockResolvedValue(reply(entity('Alice', 'Alice was beginning')));
    await updateXRay(BOOK);
    const { settings } = useSettingsStore.getState();
    const { visibleLibrary } = useLibraryStore.getState();
    onTestFinished(() => {
      useSettingsStore.setState({ settings });
      useLibraryStore.setState({ visibleLibrary });
    });
    const base = defaultBookshelves({});
    const shelf = { ...createBookshelf('Carroll'), shareXRay: true };
    shelf.filters.children.push({
      type: 'rule',
      field: 'created',
      kind: 'date',
      operator: 'withinLast',
      value: 1,
      unit: 'days',
    });
    const clock = new HlcGenerator('test');
    const { state } = applyBookshelfDraft({ rows: {} }, base, [...base, shelf], {
      userId: '',
      deviceId: 'test',
      next: () => clock.next(),
    });
    useSettingsStore.setState({ settings: { ...settings, bookshelves: state } });
    const midnight = Date.UTC(2026, 11, 28);
    const now = vi.spyOn(Date, 'now').mockReturnValue(midnight - 1);
    onTestFinished(() => now.mockRestore());
    const alice = {
      hash: 'hash',
      format: 'EPUB' as const,
      title: 'Alice in Wonderland',
      author: 'Lewis Carroll',
      createdAt: Date.UTC(2026, 11, 26),
      updatedAt: 1,
    };
    const other = {
      ...alice,
      hash: 'other',
      title: 'Through the Looking-Glass',
      createdAt: midnight - 1,
    };
    useLibraryStore.setState({ visibleLibrary: [alice, other] });
    const shared = () => getDisplayXRay('other-1');
    expect(await shared()).toBeNull();
    h.spoilerFree = false;
    expect((await shared())?.find('Alice')?.quotes).toEqual([]);
    const unchanged = shared();
    useLibraryStore.setState({ visibleLibrary: [other, { ...alice, updatedAt: 2 }] });
    expect((await unchanged)?.find('Alice')?.quotes).toEqual([]);
    const removed = shared();
    useLibraryStore.setState({ visibleLibrary: [other] });
    expect(await removed).toBeNull();
    useLibraryStore.setState({ visibleLibrary: [alice, other] });
    const pending = shared();
    expect(await getDisplayXRay('other-1', [])).toBeNull();
    expect(await pending).toBeNull();
    const overnight = shared();
    now.mockReturnValue(midnight);
    expect(await overnight).toBeNull();
    now.mockReturnValue(midnight - 1);
    expect(await getBookXRay('other-1')).toBeNull();
    h.spoilerFree = true;
    expect(await shared()).toBeNull();
  });

  it.each(['opt out', 'disable', 'delete'])('stops a split retry after %s', async (change) => {
    const { primary, setContextOptions } = await openAlice();
    setContextOptions({ xrayFallback: true });
    const store = useCustomTranslatorStore.getState();
    h.generateChatText.mockImplementation(async (t) => {
      if (t.id === primary.id) throw new Error('offline');
      if (change === 'opt out') setContextOptions({ xrayFallback: false });
      if (change === 'disable') store.updateTranslator(t.id, { disabled: true });
      if (change === 'delete') store.removeTranslator(t.id);
      return reply();
    });
    await updateXRay(BOOK);
    const retries = h.generateChatText.mock.calls.filter(([t]) => t.id !== primary.id);
    expect(retries.map(([t]) => t.id)).toEqual(['next']);
    expect(retries[0]![1].abortSignal.aborted).toBe(true);
    expect(useXRayStore.getState().updates['hash']).toEqual({ running: false });
    expect(await getBookXRay(BOOK)).toBeNull();
  });

  it('uses the renamed translator before and during a split retry', async () => {
    const { setContextOptions } = await openAlice();
    h.location = pageAt(4);
    setContextOptions({ xrayFallback: true });
    const { updateTranslator } = useCustomTranslatorStore.getState();
    h.generateChatText
      .mockImplementationOnce(async () => {
        updateTranslator('next', { name: 'Renamed' });
        throw new Error('offline');
      })
      .mockImplementationOnce(async () => {
        updateTranslator('next', { name: 'Renamed again' });
        return reply();
      })
      .mockResolvedValue(reply());
    await updateXRay(BOOK);
    const [, first, second] = h.generateChatText.mock.calls;
    expect(first![0]).toMatchObject({ id: 'next', name: 'Renamed' });
    expect(second![0]).toMatchObject({ id: 'next', name: 'Renamed again' });
  });

  it.each([
    'error',
    'invalid reply',
  ])('retries only the failed part after an %s', async (failure) => {
    const { book, setContextOptions } = await openAlice();
    h.location = pageAt(4);
    setContextOptions({ xrayFallback: true });
    useCustomTranslatorStore.getState().updateTranslator('next', { model: failure });
    h.generateChatText
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(reply(entity('Alice', 'Alice was beginning')))
      .mockImplementationOnce(async () => {
        if (failure === 'error') throw new Error('offline');
        return '{';
      })
      .mockResolvedValue(reply(entity('hall', 'There were doors all round the hall')));
    await updateXRay(BOOK);
    const [, first, failed, ...rest] = h.generateChatText.mock.calls.map(passagesOf);
    expect(h.generateChatText.mock.calls[3]![0].id).toBe('last');
    expect(rest[0]).toEqual(failed);
    expect([first!, ...rest].flat()).toEqual(
      (await collect(book, -1, h.location)).map((p) => p.text),
    );
    __resetXRayStoreForTests();
    expect((await getBookXRay(BOOK))?.entities.map(({ name }) => name)).toEqual(['Alice', 'hall']);
  });

  it('shares the new model limit across overlapping retries and the next update', async () => {
    const { setContextOptions } = await openAlice();
    h.location = pageAt(9);
    setContextOptions({ xrayFallback: true });
    const { updateTranslator } = useCustomTranslatorStore.getState();
    updateTranslator('next', { type: 'openai-compatible', model: 'original' });
    const pending = Promise.withResolvers<string>();
    h.generateChatText
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(reply())
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(reply());
    const update = updateXRay(BOOK);
    // The fallback finished one batch and has four in flight. Two split across
    // the edit and only the second gets cut off again on the new model.
    await vi.waitFor(() => expect(h.generateChatText).toHaveBeenCalledTimes(6));
    updateTranslator('next', { model: 'replacement' });
    h.generateChatText.mockResolvedValueOnce(reply()).mockResolvedValueOnce('{');
    pending.resolve('{');
    await update;
    expect(useXRayStore.getState().updates['hash']?.error).toBeUndefined();

    useCustomDictionaryStore.getState().setContextTranslatorId('next');
    h.location = pageAt(10);
    await updateXRay(BOOK);
    const [, cut, ...later] = h.generateChatText.mock.calls
      .filter(([t]) => t.model === 'replacement')
      .map((call) => estimateTokens(passagesOf(call).join('')));
    expect(cut).toBeGreaterThan(1500);
    expect(later.length).toBeGreaterThan(0);
    expect(Math.max(...later)).toBeLessThanOrEqual(cut! / 2);
    expect(useXRayStore.getState().updates['hash']?.error).toBeUndefined();
  });

  it('retries only failed passages with the next enabled AI translator when allowed', async () => {
    const { book, primary, setContextOptions } = await openAlice();
    h.generateChatText.mockRejectedValue(new Error('offline'));
    await updateXRay(BOOK);
    expect(useXRayStore.getState().updates['hash']?.error).toBe('offline');
    expect(h.generateChatText.mock.calls.every(([t]) => t.id === primary.id)).toBe(true);

    setContextOptions({ xrayFallback: true });
    h.generateChatText.mockClear();
    h.generateChatText.mockResolvedValueOnce(reply()).mockImplementation(async (t) => {
      if (t.id === primary.id) throw new Error('offline');
      return reply();
    });
    await updateXRay(BOOK);
    const [first, ...rest] = h.generateChatText.mock.calls;
    expect(first![0].id).toBe(primary.id);
    const sent = JSON.parse(first![1].prompt).passages as string[];
    for (const [translator, { prompt }] of rest) {
      if (translator.id === primary.id) continue;
      expect(translator.id).toBe('next');
      const passages = JSON.parse(prompt).passages as string[];
      expect(estimateTokens(passages.join(''))).toBeLessThanOrEqual(1024);
      sent.push(...passages);
    }
    const expected = (await collect(book, -1, h.location)).map((p) => p.text);
    expect(sent).toEqual(expected);
    expect(useXRayStore.getState().updates['hash']?.error).toBeUndefined();
    expect(useCustomDictionaryStore.getState().settings.contextTranslatorId).toBe(primary.id);
    h.generateChatText.mockClear();
    await updateXRay(BOOK);
    expect(h.generateChatText).not.toHaveBeenCalled();
  });

  describe('a jump to a quote', () => {
    const names = async () => (await getBookXRay(BOOK))?.entities.map(({ name }) => name);
    const readTo = async (section: number) => {
      h.location = pageAt(section);
      h.generateChatText.mockResolvedValueOnce(
        reply(entity(`Name ${section}`, CHAPTERS[section - 1]!.trim())),
      );
      await updateXRay(BOOK);
    };
    beforeEach(() => h.goTo.mockReset());

    it('is one the reader asked for: it closes the Notebook and offers Go Back', async () => {
      const key = 'hash-asked';
      h.location = pageAt(1);
      const onNavigate = vi.fn();
      eventDispatcher.on('navigate', onNavigate);
      onTestFinished(() => eventDispatcher.off('navigate', onNavigate));

      openQuote(key, 'cfi-quote');
      expect(onNavigate.mock.calls.map(([event]) => event.detail)).toEqual([
        { bookKey: key, cfi: 'cfi-quote' },
      ]);
      expect(h.goTo).toHaveBeenCalledWith('cfi-quote', { focus: true, step: 'xray' });

      const [mention] = (await getBookMentions(key, ['Anna'], 2)).mentions;
      await openMention(key, mention!);
      expect(onNavigate).toHaveBeenCalledTimes(2);
      expect(h.goTo).toHaveBeenLastCalledWith(expect.stringMatching(/^epubcfi/), {
        focus: true,
        step: 'xray',
      });
    });

    it('keeps the X-Ray and the mentions the reader left, up to that page', async () => {
      const key = 'hash-jump';
      const xrayOf = async () => (await getBookXRay(key))?.entities.map(({ name }) => name);
      const mentionsOf = async () => (await getBookMentions(key, ['Boris'], 2)).count;
      await readTo(1);
      await readTo(2);
      const mentions = await mentionsOf();
      expect(await xrayOf()).toEqual(['Name 1', 'Name 2']);

      openQuote(key, pageAt(0));
      h.location = pageAt(0);
      expect(await xrayOf()).toEqual(['Name 1', 'Name 2']);
      expect(await mentionsOf()).toBe(mentions);
      // From there to another quote, and a page turn there.
      openQuote(key, pageAt(1));
      h.location = pageAt(1, 30);
      expect(await xrayOf()).toEqual(['Name 1', 'Name 2']);
      expect(await mentionsOf()).toBe(mentions);

      // Another reader of the same book didn't jump: it stays spoiler-free.
      h.location = pageAt(0);
      expect(await names()).toBeUndefined();
    });

    it('shows nothing past the page it left', async () => {
      const key = 'hash-ahead';
      await readTo(1);
      await readTo(2);
      h.location = pageAt(1);
      openQuote(key, pageAt(0));
      h.location = pageAt(0);
      expect((await getBookXRay(key))?.entities.map(({ name }) => name)).toEqual(['Name 1']);
      // Back on that page by Go Back, a Go Forward finds it kept.
      endQuoteVisit(key, pageAt(1));
      expect((await getBookXRay(key))?.entities.map(({ name }) => name)).toEqual(['Name 1']);
      // Read on past that page, the X-Ray goes with the reader again.
      h.location = pageAt(2);
      expect((await getBookXRay(key))?.entities.map(({ name }) => name)).toEqual([
        'Name 1',
        'Name 2',
      ]);
      endQuoteVisit(key, h.location);
      h.location = pageAt(0);
      expect(await getBookXRay(key)).toBeNull();
    });
  });

  it('stays spoiler-free when the reader goes back, and never asks twice', async () => {
    h.generateChatText.mockResolvedValueOnce(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    h.generateChatText.mockResolvedValueOnce(reply(entity('Boris', 'Boris betrayed Anna at sea.')));
    h.location = pageAt(2);
    await updateXRay(BOOK);
    await updateXRay(BOOK);
    expect(h.generateChatText).toHaveBeenCalledTimes(2);
    expect((await getBookXRay(BOOK))!.entities.map(({ name }) => name)).toEqual(['Anna', 'Boris']);

    h.location = pageAt(1);
    expect((await getBookXRay(BOOK))!.entities.map(({ name }) => name)).toEqual(['Anna']);
    h.location = pageAt(0);
    expect(await getBookXRay(BOOK)).toBeNull();

    // Also from disk.
    __resetXRayStoreForTests();
    h.location = pageAt(1);
    expect((await getBookXRay(BOOK))!.entities.map(({ name }) => name)).toEqual(['Anna']);
  });

  // Batches are long: gone back into one, the reader missed all they had read of it.
  describe('with the page in the middle of a batch', () => {
    const quoted = (text: string) => ({ quotes: [{ passage: 0, text }] });
    const MET = 'Anna met Boris in Kazan.';
    const BETRAYED = 'Boris betrayed Anna at sea.';
    beforeEach(async () => {
      h.generateChatText.mockResolvedValueOnce(
        JSON.stringify({
          entities: [
            { ...entity('Anna', MET, 0, ['the traitor']), gender: 'female' },
            // Named only later: the sentence quoted doesn't say who it is about.
            entity('Count Orlov', MET, 0, ['the Count']),
            entity('Boris', BETRAYED),
          ],
          relationships: [
            { source: 'Anna', target: 'Boris', type: 'met', ...quoted(MET) },
            { source: 'Anna', target: 'Count Orlov', type: 'daughter of', ...quoted(MET) },
            { source: 'Boris', target: 'Anna', type: 'betrayed', ...quoted(BETRAYED) },
            // Each tells what was not read: who else there is, and what comes of it.
            { source: 'Anna', target: 'Boris', type: 'rival of the Count', ...quoted(MET) },
            {
              source: 'Anna',
              target: 'Boris',
              type: 'victim of',
              quotes: [...quoted(MET).quotes, ...quoted(BETRAYED).quotes],
            },
          ],
          events: [
            { summary: 'They meet', ...quoted(MET) },
            // Its quote doesn't name her, but she is shown from this batch.
            { summary: 'Anna arrives', ...quoted('in Kazan.') },
            { summary: 'Count Orlov meets Boris', ...quoted(MET) },
            { summary: 'The Count looks on', ...quoted(MET) },
            {
              summary: 'A meeting ends badly',
              quotes: [...quoted(MET).quotes, ...quoted(BETRAYED).quotes],
            },
            { summary: 'He betrays her', ...quoted(BETRAYED) },
          ],
        }),
      );
      h.location = pageAt(2);
      await updateXRay(BOOK);
    });

    it('shows what is quoted from before the page, without what the whole batch says', async () => {
      h.location = pageAt(1);
      const xray = (await getBookXRay(BOOK))!;
      expect(xray.entities).toEqual([
        {
          name: 'Anna',
          type: 'character',
          aliases: [],
          description: '',
          // Not shown: it chooses a voice, and the AI is asked for one that is missing.
          gender: 'female',
          facts: [],
          quotes: [{ text: MET, cfi: pageAt(0) }],
        },
      ]);
      expect(xray.relationships.map(({ type }) => type)).toEqual(['met']);
      expect(xray.events.map(({ summary }) => summary)).toEqual(['They meet', 'Anna arrives']);
    });

    it('shows more as the reader reads on, all of it past the end, and less again back', async () => {
      const names = async () => (await getBookXRay(BOOK))?.entities.map(({ name }) => name);
      h.location = pageAt(1, 100);
      expect(await names()).toEqual(['Anna', 'Boris']);
      h.location = pageAt(2);
      expect(await names()).toEqual(['Anna', 'Count Orlov', 'Boris']);
      expect((await getBookXRay(BOOK))!.find('the traitor')?.description).toBe('Anna description');
      h.location = pageAt(1);
      expect(await names()).toEqual(['Anna']);
      // A location is the page's range: what it starts with is not before it.
      h.location = 'epubcfi(/6/2!/4/2,/1:0,/1:50)';
      expect(await getBookXRay(BOOK)).toBeNull();
    });
  });

  // Gone back to before the X-Ray, the tab is empty and Update had no effect to see.
  it('says when Update finds nothing to read up to the page', async () => {
    const update = () => useXRayStore.getState().updates['hash'];
    h.generateChatText.mockResolvedValueOnce(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    expect(update()).toEqual({ running: false });

    h.location = pageAt(0);
    expect(await getBookXRay(BOOK)).toBeNull();
    await updateXRay(BOOK);
    expect(h.generateChatText).toHaveBeenCalledTimes(1);
    expect(update()).toEqual({ running: false, nothingNewAt: pageAt(0) });
    // Reading on while reading says nothing: the reader didn't ask.
    await updateXRay(BOOK, { wholeBatches: true });
    expect(update()).toEqual({ running: false });
  });

  it('leaves a partial batch for later while reading', async () => {
    h.location = pageAt(1);
    await updateXRay(BOOK, { wholeBatches: true });
    expect(h.generateChatText).not.toHaveBeenCalled();
  });

  // A long book opened far into it sent hundreds of requests on its own (#8360).
  it('leaves a catch-up of more than ten requests to Update while reading', async () => {
    const { bookDoc, parsed } = createBook(2500);
    h.bookData['bookDoc'] = bookDoc;
    h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(2);
    await updateXRay(BOOK, { wholeBatches: true });
    expect(h.generateChatText).not.toHaveBeenCalled();
    expect(useXRayStore.getState().updates['hash']?.behind).toBeDefined();
    // Further on, the book isn't read for it again until the X-Ray moves.
    h.location = pageAt(2, 10);
    await updateXRay(BOOK, { wholeBatches: true });
    expect(parsed).toEqual([0, 1]);
    // Gone back to within reach, it reads on again.
    h.location = pageAt(1);
    await updateXRay(BOOK, { wholeBatches: true });
    expect(h.generateChatText).toHaveBeenCalled();
    expect(useXRayStore.getState().updates['hash']).toEqual({ running: false });
  });

  it('tells the AI which names the X-Ray already has', async () => {
    h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    h.location = pageAt(2);
    await updateXRay(BOOK);
    const prompts = h.generateChatText.mock.calls.map(([, { prompt }]) => JSON.parse(prompt));
    expect(prompts.map(({ known }) => known)).toEqual([[], ['Anna']]);
  });

  it.each([
    ['in Translate To', 'de', 'German'],
    ['in the language of the book for Book Language (#8262)', 'book', 'French'],
  ])('writes %s', async (_case, targetLang, language) => {
    h.targetLang = targetLang;
    h.bookData = {
      ...h.bookData,
      book: { title: 'Sea', author: 'A', primaryLanguage: 'fr', metadata: { language: 'fr' } },
    };
    h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    const [, { system }] = h.generateChatText.mock.calls[0]!;
    expect(system).toContain(`summaries in ${language}.`);
  });

  it('asks for the output limit set for X-Ray, and the provider default without one', async () => {
    const setLimit = (xrayMaxOutputTokens: number) =>
      useCustomDictionaryStore.setState(({ settings }) => ({
        settings: { ...settings, xrayMaxOutputTokens },
      }));
    h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    setLimit(0);
    h.location = pageAt(1);
    await updateXRay(BOOK);
    setLimit(8192);
    h.location = pageAt(2);
    await updateXRay(BOOK);
    setLimit(0);
    const limits = h.generateChatText.mock.calls.map(([, options]) => options.maxOutputTokens);
    expect(limits).toEqual([undefined, 8192]);
  });

  describe('with a long book', () => {
    const answer = (index: number) => reply(entity(`Name ${index}`, 'Anna met Boris in Kazan.'));
    beforeEach(() => {
      h.bookData['bookDoc'] = createBook(2500).bookDoc;
      h.location = pageAt(1);
    });

    it('asks several batches at once and saves them in reading order', async () => {
      const waiting: ((text: string) => void)[] = [];
      h.generateChatText.mockImplementation(() => new Promise((done) => waiting.push(done)));
      const update = updateXRay(BOOK);
      await vi.waitFor(() => expect(waiting).toHaveLength(4));
      for (const index of [3, 2, 1]) waiting[index]!(answer(index));
      await new Promise((done) => setTimeout(done, 20));
      expect(await getBookXRay(BOOK)).toBeNull();
      waiting[0]!(answer(0));
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(5));
      for (let i = 4; i < 6; i++) waiting[i]!(answer(i));
      await vi.waitFor(() => expect(useXRayStore.getState().revision).toBe(6));
      await update;
      expect(h.generateChatText).toHaveBeenCalledTimes(6);
      const sent = h.generateChatText.mock.calls.flatMap(passagesOf).join('');
      expect(sent).toBe(CHAPTERS[0]!.repeat(2500));
    });

    it('asks about less at once after a broken reply', async () => {
      useCustomTranslatorStore.setState({
        translators: [
          { ...useCustomTranslatorStore.getState().translators[0]!, id: 'small', model: 'small' },
        ],
      });
      h.generateChatText
        .mockResolvedValueOnce('{"entities": [')
        .mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
      await updateXRay(BOOK, { wholeBatches: true });
      const sizes = h.generateChatText.mock.calls.map(
        ([, { prompt }]) => (JSON.parse(prompt).passages as string[]).join('').length,
      );
      expect(sizes[0]).toBeGreaterThan(11_000);
      expect(Math.max(...sizes.slice(4))).toBeLessThanOrEqual(6_000);
    });

    // The last batch before the page is short: cut off once, it set every
    // later batch of the model to the least size.
    it('asks about as much at once after a short batch is cut off', async () => {
      useCustomTranslatorStore.setState({
        translators: [
          { ...useCustomTranslatorStore.getState().translators[0]!, id: 'tail', model: 'tail' },
        ],
      });
      const anna = JSON.stringify(entity('Anna', 'Anna met Boris in Kazan.'));
      h.generateChatText.mockImplementation(async (_translator, { prompt }) =>
        (JSON.parse(prompt).passages as string[]).join('').length < 6_000
          ? `{"entities": [${anna}, {"name": "Bo`
          : reply(entity('Anna', 'Anna met Boris in Kazan.')),
      );
      await updateXRay(BOOK);
      h.location = pageAt(2);
      const before = h.generateChatText.mock.calls.length;
      await updateXRay(BOOK);
      const sizes = h.generateChatText.mock.calls
        .slice(before)
        .map(([, { prompt }]) => (JSON.parse(prompt).passages as string[]).join('').length);
      expect(Math.max(...sizes)).toBeGreaterThan(11_000);
    });

    it('keeps the batches before a failure and reads on from there', async () => {
      h.generateChatText.mockImplementation(async () => {
        const call = h.generateChatText.mock.calls.length;
        if (call === 3) throw new Error('quota');
        return answer(call);
      });
      await updateXRay(BOOK);
      expect(useXRayStore.getState().updates['hash']).toEqual({ running: false, error: 'quota' });
      expect(useXRayStore.getState().revision).toBe(2);
      h.generateChatText.mockClear();
      h.generateChatText.mockImplementation(async () => answer(9));
      await updateXRay(BOOK);
      expect(h.generateChatText).toHaveBeenCalledTimes(4);
    });

    it('stops without an error when asked to', async () => {
      h.generateChatText.mockImplementation(
        (_translator: unknown, { abortSignal }: { abortSignal: AbortSignal }) =>
          new Promise((_done, fail) =>
            abortSignal.addEventListener('abort', () => fail(new Error('aborted'))),
          ),
      );
      const update = updateXRay(BOOK);
      await vi.waitFor(() => expect(h.generateChatText).toHaveBeenCalled());
      stopXRayUpdate(BOOK);
      await update;
      expect(useXRayStore.getState().updates['hash']).toEqual({ running: false });
    });
  });

  // A Chinese character is about a token, four English ones are: batches of
  // the same characters asked about four times as much (#8360).
  describe('with a Chinese book', () => {
    const tokensOf = (call: unknown[]) => estimateTokens(passagesOf(call).join(''));
    beforeEach(() => {
      h.bookData = {
        book: { title: '海', author: 'A', primaryLanguage: 'zh' },
        bookDoc: createBook(1000, CJK_CHAPTERS).bookDoc,
      };
      h.location = pageAt(1);
      h.generateChatText.mockResolvedValue(reply(entity('安娜', '安娜在喀山遇見了鮑里斯。')));
    });

    it('asks about as many tokens at once as for an English book', async () => {
      await updateXRay(BOOK);
      const calls = h.generateChatText.mock.calls;
      expect(calls.flatMap(passagesOf).join('').trim()).toBe(CJK_CHAPTERS[0]!.repeat(1000));
      expect(Math.max(...calls.map(tokensOf))).toBeLessThanOrEqual(3_000);
      expect(tokensOf(calls[0]!)).toBeGreaterThan(2_000);
    });

    it('asks again in halves about a broken reply', async () => {
      h.generateChatText.mockResolvedValueOnce('{"entities": [');
      await updateXRay(BOOK);
      const [first, ...sent] = h.generateChatText.mock.calls.map(passagesOf);
      const middle = Math.ceil(first!.length / 2);
      expect(sent).toContainEqual(first!.slice(0, middle));
      expect(sent).toContainEqual(first!.slice(middle));
      expect(useXRayStore.getState().updates['hash']).toEqual({ running: false });
    });

    it('leaves a catch-up of more than ten requests to Update while reading', async () => {
      h.bookData['bookDoc'] = createBook(3000, CJK_CHAPTERS).bookDoc;
      await updateXRay(BOOK, { wholeBatches: true });
      expect(h.generateChatText).not.toHaveBeenCalled();
      expect(useXRayStore.getState().updates['hash']?.behind).toBeDefined();
    });
  });

  it('asks the on-device model about a quarter of its window, in tokens', async () => {
    h.onDevice = true;
    useCustomTranslatorStore.setState({
      translators: [
        { id: 'apple', type: 'apple-intelligence', name: 'Apple', addedAt: 1, updatedAt: 1 },
      ],
    });
    h.bookData['bookDoc'] = createBook(400).bookDoc;
    h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    const sizes = h.generateChatText.mock.calls.map(
      ([, { prompt }]) => (JSON.parse(prompt).passages as string[]).join('').length,
    );
    // A window of 4,096 tokens: 1,024 of English, about 4,096 characters.
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4_096);
    expect(sizes[0]).toBeGreaterThan(3_000);
  });

  // #8229: a book with Spoiler-Free off has an X-Ray of the whole book.
  describe('with Spoiler-Free off', () => {
    const sentText = () =>
      h.generateChatText.mock.calls
        .flatMap(([, { prompt }]) => JSON.parse(prompt).passages as string[])
        .join('');
    beforeEach(() => {
      h.spoilerFree = false;
    });

    it('reads to the end of the book on Update, and shows all of it from any page', async () => {
      h.generateChatText.mockResolvedValueOnce(
        reply(entity('Anna', 'Anna met Boris in Kazan.'), entity('Boris', 'Anna forgave Boris.')),
      );
      h.location = pageAt(0);
      await updateXRay(BOOK);
      expect(sentText()).toBe(CHAPTERS.map((text) => text.repeat(60)).join(''));
      expect((await getBookXRay(BOOK))!.entities.map(({ name }) => name)).toEqual([
        'Anna',
        'Boris',
      ]);

      // Back on, it keeps to what was read.
      h.spoilerFree = true;
      expect(await getBookXRay(BOOK)).toBeNull();
    });

    it('keeps what was read before the page when Spoiler-Free is switched on again', async () => {
      h.generateChatText
        .mockResolvedValueOnce(reply(entity('Anna', 'Anna met Boris in Kazan.')))
        .mockResolvedValueOnce(reply(entity('Boris', 'Anna forgave Boris.')));
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(sentText()).toBe(CHAPTERS.map((text) => text.repeat(60)).join(''));

      h.spoilerFree = true;
      expect((await getBookXRay(BOOK))?.entities.map(({ name }) => name)).toEqual(['Anna']);
    });

    it('finds mentions past the page', async () => {
      h.location = pageAt(0);
      expect((await getBookMentions(BOOK, ['Boris'], 2)).count).toBe(180);
      h.spoilerFree = true;
      expect((await getBookMentions(BOOK, ['Boris'], 2)).count).toBe(0);
    });

    it('keeps an Update to the page when Spoiler-Free is switched off while it runs', async () => {
      h.spoilerFree = true;
      h.bookData['bookDoc'] = createBook(2500).bookDoc;
      h.generateChatText.mockImplementation(async () => {
        h.spoilerFree = false;
        return reply(entity('Anna', 'Anna met Boris in Kazan.'));
      });
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(h.spoilerFree).toBe(false);
      expect(sentText()).not.toContain('Boris betrayed');
    });

    it('reads only up to the page while reading', async () => {
      h.bookData['bookDoc'] = createBook(2500).bookDoc;
      h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
      h.location = pageAt(1);
      await updateXRay(BOOK, { wholeBatches: true });
      expect(sentText()).not.toBe('');
      expect(sentText()).not.toContain('Boris betrayed');
    });
  });

  it('is cleared only once confirmed', async () => {
    h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    h.appService['ask'] = async () => false;
    await clearBookXRay(BOOK, 'Sure?', 'Sure?');
    expect(await getBookXRay(BOOK)).not.toBeNull();
    h.appService['ask'] = async () => true;
    await clearBookXRay(BOOK, 'Sure?', 'Sure?');
    expect(await getBookXRay(BOOK)).toBeNull();
  });

  describe('with Readest Cloud', () => {
    const asked = () => h.generateChatText.mock.calls[0]![0];

    it("asks Readest Cloud's AI for a reader without an AI of their own", async () => {
      h.premium = false;
      h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(asked()).toMatchObject({
        id: 'readest-cloud',
        type: 'openai-compatible',
        apiKey: 'token',
        model: 'xray',
      });
      expect(asked().baseUrl).toMatch(/\/api\/ai$/);
      expect((await getBookXRay(BOOK))!.entities).toHaveLength(1);
    });

    // The AI SDK builds its request with `new URL`, which a bare `/api` breaks.
    it('asks it at a full address on a dev server too', async () => {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
      h.premium = false;
      h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
      h.location = pageAt(1);
      await updateXRay(BOOK);
      vi.unstubAllEnvs();
      expect(asked().baseUrl).toBe(`${window.location.origin}/api/ai`);
    });

    it('asks it for a premium reader with no AI translator', async () => {
      useCustomTranslatorStore.setState({ translators: [] });
      h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(asked().id).toBe('readest-cloud');
    });

    it("asks the reader's own AI translator where their plan allows it", async () => {
      h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(asked().id).toBe('llm');
    });

    // #7827: a reader's own AI may be on their device, and works offline.
    it("keeps the reader's own AI translator while the session can't refresh", async () => {
      h.sessionLost = true;
      h.generateChatText.mockResolvedValue(reply(entity('Anna', 'Anna met Boris in Kazan.')));
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(h.generateChatText.mock.calls[0]?.[0].id).toBe('llm');
    });

    it('asks nothing signed out, or self-hosted without an AI translator', async () => {
      h.location = pageAt(2);
      h.premium = false;
      h.token = null;
      await updateXRay(BOOK);
      h.token = 'token';
      h.selfHosted = true;
      useCustomTranslatorStore.setState({ translators: [] });
      await updateXRay(BOOK);
      expect(h.generateChatText).not.toHaveBeenCalled();
    });

    it("says when the week's calls are used up", async () => {
      h.premium = false;
      h.generateChatText.mockRejectedValue(
        Object.assign(new Error('Payment Required'), { statusCode: 402 }),
      );
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(useXRayStore.getState().updates['hash']).toEqual({
        running: false,
        error: "You have used this week's AI credits.",
      });
    });

    it("keeps the reader's own AI's 402 as it is", async () => {
      h.generateChatText.mockRejectedValue(
        Object.assign(new Error('Insufficient credits'), { statusCode: 402 }),
      );
      h.location = pageAt(1);
      await updateXRay(BOOK);
      expect(useXRayStore.getState().updates['hash']?.error).toBe('Insufficient credits');
    });

    it('can be stopped while it waits for a session', async () => {
      h.premium = false;
      let release!: () => void;
      h.sessionWait = new Promise<void>((resolve) => (release = resolve));
      h.location = pageAt(1);
      const update = updateXRay(BOOK);
      stopXRayUpdate(BOOK);
      release();
      await update;
      expect(h.generateChatText).not.toHaveBeenCalled();
      expect(useXRayStore.getState().updates['hash']).toEqual({ running: false });
    });
  });

  it('keeps a failure to show, and what was read before it', async () => {
    h.generateChatText.mockResolvedValueOnce(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    h.generateChatText.mockRejectedValueOnce(new Error('quota'));
    h.location = pageAt(2);
    await updateXRay(BOOK);
    expect(useXRayStore.getState().updates['hash']).toEqual({ running: false, error: 'quota' });
    expect((await getBookXRay(BOOK))!.entities).toHaveLength(1);
  });

  it('answers a lookup from what was read, without asking the AI', async () => {
    h.generateChatText.mockResolvedValueOnce(reply(entity('Anna', 'Anna met Boris in Kazan.')));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    const container = document.createElement('div');
    const lookUp = (word: string) =>
      xrayProvider.lookup(word, {
        container,
        signal: new AbortController().signal,
        selection: { before: '', after: '', bookKey: BOOK },
      });
    expect(await lookUp('anna')).toMatchObject({ ok: true, headword: 'Anna' });
    expect(container.textContent).toContain('Anna met Boris in Kazan.');
    expect(await lookUp('Zoe')).toEqual({ ok: false, reason: 'empty' });
    expect(h.generateChatText).toHaveBeenCalledTimes(1);
    h.token = null;
    h.premium = false;
    expect(await lookUp('anna')).toEqual({ ok: false, reason: 'unsupported' });
  });

  it('shows a quote that opens with its own quotation mark in that one alone', async () => {
    const sections = ['<p>‘Anna, come,’ said Boris.</p>', '<p>The end.</p>'].map((html) => ({
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = html;
        return doc;
      },
    }));
    h.bookData['bookDoc'] = { sections };
    h.generateChatText.mockResolvedValueOnce(reply(entity('Anna', "'Anna, come,' said Boris.")));
    h.location = pageAt(1);
    await updateXRay(BOOK);
    const container = document.createElement('div');
    await xrayProvider.lookup('Anna', {
      container,
      signal: new AbortController().signal,
      selection: { before: '', after: '', bookKey: BOOK },
    });
    const quotes = [...container.querySelectorAll('button[title]')].map((b) => b.textContent);
    expect(quotes).toEqual(['‘Anna, come,’ said Boris.']);
  });
});
