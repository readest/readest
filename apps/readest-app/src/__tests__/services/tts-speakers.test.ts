import { beforeEach, describe, expect, test, vi } from 'vitest';
import { paragraphKey, readDialogue, whoSpeaks } from '@/services/tts/roleVoices';
import {
  addSpeakers,
  loadSectionSpeakers,
  loadSpeakers,
  pickSpeaker,
} from '@/services/tts/speakerStore';
import { findSpeakers, isSearched } from '@/services/tts/speakers';
import type { TTSCharacter } from '@/services/tts/types';
import type { AppService } from '@/types/system';
import type { CustomTranslator } from '@/types/translation';

const generateChatText = vi.hoisted(() => vi.fn());
vi.mock('@/services/translators/custom/openaiCompatible', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/translators/custom/openaiCompatible')>()),
  generateChatText,
}));

const characters: TTSCharacter[] = [
  { id: 't', name: 'Tom', aliases: ['Mr. Baker'], voices: {} },
  { id: 'a', name: 'Anna', aliases: [], voices: {} },
];
const translator = { id: 'own', name: 'Own', type: 'openai-compatible' } as CustomTranslator;

const files = new Map<string, string>();
const appService = {
  exists: async (path: string) => files.has(path),
  readFile: async (path: string) => files.get(path)!,
  writeFile: async (path: string, _base: string, content: string) => {
    files.set(path, content);
  },
} as unknown as AppService;

const paragraphs = (...texts: string[]) =>
  texts.map((text) => readDialogue(`<speak>${text}</speak>`, characters));

let hash = 0;
const search = (
  texts: string[],
  signal = new AbortController().signal,
  onProgress?: (done: number, total: number) => void,
  people = characters,
) =>
  findSpeakers(
    appService,
    { hash: `book${hash}`, title: 'Rain', author: 'Someone' },
    4,
    paragraphs(...texts),
    people,
    translator,
    signal,
    onProgress,
  );
const find = async (...args: Parameters<typeof search>) => (await search(...args)).count;
// What is saved for section 4, by the paragraphs it is about.
const saved = async (...texts: string[]) => {
  const speakers = (await loadSpeakers(appService, `book${hash}`))[4] ?? {};
  expect(JSON.parse(files.get(`book${hash}/speakers.json`) ?? '{"4":{}}')[4]).toEqual(speakers);
  const known = texts.map((text) => speakers[paragraphKey(text)]);
  expect(Object.keys(speakers)).toHaveLength(new Set(texts).size);
  return known;
};
const prompts = () =>
  generateChatText.mock.calls.map(
    ([, { prompt }]) => JSON.parse(prompt) as { characters: unknown[]; text: string },
  );
const answer = (speakers: Record<string, unknown>) => JSON.stringify({ speakers });

describe('finding who says a quote with the reader’s AI', () => {
  beforeEach(() => {
    generateChatText.mockReset();
    files.clear();
    hash++;
  });

  test('asks only about quotes with no name next to them, with the text around them', async () => {
    generateChatText.mockResolvedValue(answer({ 1: 'Anna' }));
    const texts = ['“Is it raining?” said Tom.', '“It is.”', 'The window was wet.'];

    expect(await find(texts)).toBe(1);
    expect(prompts()).toEqual([
      {
        characters: [
          { name: 'Tom', aliases: ['Mr. Baker'] },
          { name: 'Anna', aliases: [] },
        ],
        text: '“Is it raining?” said Tom.\n[[1]]“It is.”\nThe window was wet.',
      },
    ]);
    expect(await saved('“It is.”')).toEqual([['a']]);
  });

  test('asks nothing when every quote has a name', async () => {
    expect(await find(['“Is it raining?” said Tom.', 'It was.'])).toBe(0);
    expect(generateChatText).not.toHaveBeenCalled();
  });

  test('takes another name of a character, and nobody who isn’t one', async () => {
    generateChatText.mockResolvedValue(answer({ 1: 'mr. baker', 2: 'The Postman', 3: null }));

    expect(await find(['“One.”', '“Two.”', '“Three.”'])).toBe(1);
    expect(await saved('“One.”', '“Two.”', '“Three.”')).toEqual([['t'], [null], [null]]);
  });

  test('a name two characters share is nobody’s', async () => {
    generateChatText.mockResolvedValue(answer({ 1: 'Tom', 2: 'Tommy' }));
    const shared = [
      { id: 't', name: 'Tom', aliases: ['tom', 'Tommy'], voices: {} },
      { id: 'u', name: 'Uncle', aliases: ['Tom'], voices: {} },
    ];
    expect(await find(['“One.”', '“Two.”'], undefined, undefined, shared)).toBe(1);
    expect(await saved('“One.”', '“Two.”')).toEqual([[null], ['t']]);
  });

  test('learns who is a woman and who a man, by the first part that says', async () => {
    const texts = Array.from({ length: 60 }, (_, i) => `“Line ${i}, ${'and so on '.repeat(40)}.”`);
    generateChatText.mockResolvedValue(JSON.stringify({ speakers: {}, female: ['Tom', 'Anna'] }));
    generateChatText.mockResolvedValueOnce(
      JSON.stringify({ speakers: {}, female: ['Nobody', 3], male: ['Mr. Baker'] }),
    );
    expect((await search(texts)).genders).toEqual(
      new Map([
        ['t', 'male'],
        ['a', 'female'],
      ]),
    );
  });

  test('says who speaks: those it found, and those named next to a quote', async () => {
    generateChatText.mockResolvedValue(answer({ 1: 'Anna' }));
    const { speaking } = await search(['“Yes.”', '“No,” said Tom.', '“Go,” said Tom.']);
    expect([speaking.get('a'), speaking.get('t')]).toEqual([1, 2]);
    generateChatText.mockResolvedValue(answer({}));
    expect((await search(['“Well.”'])).speaking.has('a')).toBe(false);
  });

  test('tells the quotes of a paragraph apart', async () => {
    generateChatText.mockResolvedValue(answer({ 1: 'Tom', 2: 'Anna' }));

    await find(['“Come in.” The door shut. “Thank you.”']);
    expect(prompts()[0]!.text).toBe('[[1]]“Come in.” The door shut. [[2]]“Thank you.”');
    expect(await saved('“Come in.” The door shut. “Thank you.”')).toEqual([['t', 'a']]);
  });

  test('asks only about the open quote of a paragraph with names in it', async () => {
    generateChatText.mockResolvedValue(answer({ 1: 'Tom' }));
    const text = '“Go,” said Tom. “No,” said Anna. “Why?”';

    expect(await find([text])).toBe(1);
    expect(prompts()[0]!.text).toBe('“Go,” said Tom. “No,” said Anna. [[1]]“Why?”');
    const file = JSON.parse(files.get(`book${hash}/speakers.json`)!);
    expect(file[4][paragraphKey(text)]).toEqual([null, null, 't']);
  });

  test('leaves the same paragraph undecided when two people say it', async () => {
    generateChatText.mockResolvedValue(answer({ 1: 'Tom', 2: 'Anna', 3: 'Tom' }));

    expect(await find(['“Yes.”', '“Yes.”', '“Yes.”'])).toBe(0);
    expect(await saved('“Yes.”')).toEqual([[null]]);
  });

  test('a long chapter goes in parts, and a failed part keeps the ones before it', async () => {
    const texts = Array.from({ length: 60 }, (_, i) => `“Line ${i}, ${'and so on '.repeat(40)}.”`);
    generateChatText
      .mockResolvedValueOnce(answer({ 1: 'Tom' }))
      .mockRejectedValueOnce(new Error('Too many requests'));
    const progress = vi.fn();

    await expect(find(texts, undefined, progress)).rejects.toThrow('Too many requests');
    const total = progress.mock.calls[0]![1] as number;
    expect(total).toBeGreaterThan(1);
    expect(progress.mock.calls).toEqual([
      [0, total],
      [1, total],
    ]);
    const speakers = (await loadSpeakers(appService, `book${hash}`))[4]!;
    expect(speakers[paragraphKey(texts[0]!)]).toEqual(['t']);
  });

  test('every open quote of a long chapter is asked about once', async () => {
    const texts = Array.from({ length: 60 }, (_, i) => `“Line ${i}, ${'and so on '.repeat(40)}.”`);
    generateChatText.mockResolvedValue(answer({ 1: 'Tom' }));

    // And what each part found is kept.
    expect(await find(texts)).toBe(generateChatText.mock.calls.length);
    const kept = Object.values((await loadSpeakers(appService, `book${hash}`))[4]!).flat();
    expect(kept).toHaveLength(texts.length);
    expect(kept.filter(Boolean)).toHaveLength(generateChatText.mock.calls.length);
    const asked = prompts().flatMap(({ text }) =>
      [...text.matchAll(/\]\]“Line (\d+),/g)].map(([, n]) => Number(n)),
    );
    expect(asked).toEqual(texts.map((_, i) => i));
  });

  test('the last quotes of a part come with the text after them too', async () => {
    const texts = Array.from({ length: 60 }, (_, i) => `“Line ${i}, ${'and so on '.repeat(40)}.”`);
    generateChatText.mockResolvedValue(answer({}));
    await find(texts);
    const [first, second] = prompts().map(({ text }) => text.split('\n'));
    const next = second!.find((line) => line.startsWith('[[1]]'))!.slice('[[1]]'.length);
    expect(first!.slice(-3)).toEqual(texts.slice(texts.indexOf(next), texts.indexOf(next) + 3));
    expect(first!.at(-4)).toMatch(/^\[\[\d+\]\]/);
  });

  test('answers that can’t be read now are not written over', async () => {
    const path = `book${hash}/speakers.json`;
    files.set(path, '{"1":{"k":["t"]}}');
    const readFile = vi.spyOn(appService, 'readFile').mockRejectedValue(new Error('locked'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    generateChatText.mockResolvedValue(answer({ 1: 'Tom' }));

    // Reading aloud goes on without them.
    expect(await loadSpeakers(appService, `book${hash}`)).toEqual({});
    await expect(find(['“Yes.”'])).rejects.toThrow('locked');
    expect(files.get(path)).toBe('{"1":{"k":["t"]}}');
    readFile.mockRestore();
    expect(await loadSpeakers(appService, `book${hash}`)).toEqual({ 1: { k: ['t'] } });
  });

  test('a file cut off by a crash starts again', async () => {
    files.set(`book${hash}/speakers.json`, '{"1":{"k":');
    generateChatText.mockResolvedValue(answer({ 1: 'Tom' }));
    expect(await find(['“Yes.”'])).toBe(1);
    expect(await saved('“Yes.”')).toEqual([['t']]);
  });

  test('a chapter is searched when each open quote was asked about, answered or not', async () => {
    const texts = ['“Yes.”', '“No,” said Tom.', '“Why?”', 'It rained.'];
    const listed = paragraphs(...texts);
    const known = async () => (await loadSectionSpeakers(appService, `book${hash}`, 4)).found;
    expect(isSearched(listed, characters, await known())).toBe(false);
    expect(isSearched(paragraphs('“No,” said Tom.', 'It rained.'), characters, undefined)).toBe(
      true,
    );
    generateChatText.mockResolvedValue(answer({ 1: 'Tom' }));
    await find(texts.slice(0, 1));
    expect(isSearched(listed, characters, await known())).toBe(false);
    await find(texts);
    expect(isSearched(listed, characters, await known())).toBe(true);
    // Tom was removed, and added again: the answers name nobody there is now.
    const again = [{ ...characters[0]!, id: 't2' }, characters[1]!];
    expect(isSearched(listed, again, await known())).toBe(false);
  });

  test('whom the reader picks says it, whatever a name or the AI tells', async () => {
    const who = async (text: string) => {
      const known = await loadSectionSpeakers(appService, `book${hash}`, 4);
      return whoSpeaks(paragraphs(text)[0]!, characters, known).map((speaker) => speaker?.id);
    };
    const text = '“No,” said Tom. “Why?” He left. “Yes?”';
    const pick = (id: string, ...quotes: number[]) =>
      pickSpeaker(appService, `book${hash}`, 4, paragraphKey(text), quotes, id);
    // The reader picks while a search is saving: neither loses the other's.
    generateChatText.mockResolvedValue(answer({ 1: 'Tom', 2: 'Tom' }));
    await Promise.all([find(['“Yes.”']), pick('a', 0), pick('', 2)]);
    expect(await saved('“Yes.”')).toEqual([['t']]);
    expect(await who(text)).toEqual(['a', 't', undefined]);
    await pick('gone', 0, 2);
    expect(await who(text)).toEqual(['t', 't', 't']);
  });

  test('stops when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(find(['“Yes.”'], controller.signal)).rejects.toThrow();
    expect(generateChatText).not.toHaveBeenCalled();
  });

  test('a repeated paragraph is saved once all of it was asked about', async () => {
    const long = Array.from({ length: 60 }, (_, i) => `“Line ${i}, ${'and so on '.repeat(40)}.”`);
    const texts = ['“Yes.”', ...long, '“Yes.”'];
    generateChatText
      .mockResolvedValueOnce(answer({ 1: 'Tom', 2: 'Tom' }))
      .mockRejectedValueOnce(new Error('Too many requests'));

    await expect(find(texts)).rejects.toThrow('Too many requests');
    const speakers = (await loadSpeakers(appService, `book${hash}`))[4]!;
    expect(speakers[paragraphKey(long[0]!)]).toEqual(['t']);
    // Anna may say the other one.
    expect(speakers).not.toHaveProperty(paragraphKey('“Yes.”'));
  });

  test('two searches that end together both keep what they found', async () => {
    const book = `book${hash}`;
    await Promise.all([
      addSpeakers(appService, book, 1, { a: ['t'] }),
      addSpeakers(appService, book, 2, { b: ['a'] }),
    ]);
    const both = { 1: { a: ['t'] }, 2: { b: ['a'] } };
    expect(JSON.parse(files.get(`${book}/speakers.json`)!)).toMatchObject(both);
    expect(await loadSpeakers(appService, book)).toMatchObject(both);
  });

  test('the file is replaced whole, so a crash leaves the old answers', async () => {
    const writeFile = vi.spyOn(appService, 'writeFile');
    await addSpeakers(appService, `book${hash}`, 1, { a: ['t'] });
    expect(writeFile).toHaveBeenCalledWith(
      `book${hash}/speakers.json`,
      'Books',
      expect.any(String),
      { atomic: true },
    );
    writeFile.mockRestore();
  });

  test('a list of names is an error: it doesn’t say whose quote is whose', async () => {
    generateChatText.mockResolvedValue(JSON.stringify({ speakers: ['Tom', 'Anna'] }));
    await expect(find(['“One.”', '“Two.”'])).rejects.toThrow(
      'The AI provider returned an invalid reply.',
    );
    expect(files.size).toBe(0);
  });

  test('a reply cut off is an error too, and nothing it lacks is taken for nobody', async () => {
    generateChatText.mockResolvedValue('{"speakers":{"1":"Tom"}');
    await expect(find(['“One.”', '“Two.”'])).rejects.toThrow(
      'The AI provider returned an invalid reply.',
    );
    expect(files.size).toBe(0);
  });

  test('a reply that isn’t JSON is an error, not a chapter with nobody in it', async () => {
    generateChatText.mockResolvedValue('I can’t help with that.');
    await expect(find(['“Yes.”'])).rejects.toThrow('The AI provider returned an invalid reply.');
    expect(files.size).toBe(0);
  });
});
