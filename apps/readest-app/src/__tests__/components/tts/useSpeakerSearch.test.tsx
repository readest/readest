import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  service: undefined as { id: string; name: string } | undefined,
  saveService: vi.fn(),
  find: vi.fn(),
  roles: {} as object | undefined,
  characters: [] as unknown[] | undefined,
  save: vi.fn(),
  searched: [] as number[],
  answers: {} as Record<string, (string | null)[]>,
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: state.save }));
const appService = {};
const book = { hash: 'b1', title: 'Rain', author: 'Someone' };
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, unknown>) =>
    key.replace('{{number}}', String(options?.['number'])),
}));
const envConfig = {};
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig, appService }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: 'token' }) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: {
    getState: () => ({ getBookData: () => ({ book, bookDoc: { sections: [{}, {}, {}] } }) }),
  },
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    getState: () => ({
      getViewSettings: () => ({
        ttsRoles: state.roles && { ...state.roles, characters: state.characters },
      }),
    }),
  },
}));
vi.mock('@/services/tts/speakerAI', () => ({
  getSpeakerAI: () => state.service,
  getSpeakerAIs: () => [state.service, { id: 'other', name: 'Other Model' }],
}));
vi.mock('@/services/tts/speakers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/tts/speakers')>()),
  findSpeakers: state.find,
  isSearched: (_paragraphs: unknown, _characters: unknown, found: unknown) => !!found,
}));
vi.mock('@/services/tts/speakerStore', () => ({
  loadSpeakers: async () =>
    Object.fromEntries(state.searched.map((section) => [section, state.answers])),
}));

import { useSpeakerSearch } from '@/app/reader/components/tts/useSpeakerSearch';
import { paragraphKey } from '@/services/tts/roleVoices';
import type { TTSVoice } from '@/services/tts/types';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';

describe('finding who speaks in the chapter being read', () => {
  const dialogue = [{ text: '“Yes.”', quotes: [{ start: 0, end: 6 }], speakers: [undefined] }];
  const list = vi.fn(async (): Promise<typeof dialogue | null> => dialogue);
  const voices: TTSVoice[] = ['Reader', 'Guy', 'Eric'].map((id) => ({
    id,
    name: id,
    lang: 'en-US',
  }));
  const tts = {
    ttsLang: 'en-US',
    handleListDialogue: list,
    handleGetVoices: vi.fn(async () => [{ id: 'edge', name: 'Edge', voices }]),
    handleGetVoiceId: () => 'Reader',
  };
  type Found = {
    count: number;
    genders: Map<string, 'female' | 'male'>;
    speaking: Map<string, number>;
  };
  let finish: { resolve: (found: Found) => void; reject: (error: Error) => void };
  const signal = () => state.find.mock.calls[0]![6] as AbortSignal;
  const progress = (done: number, total: number) => state.find.mock.calls[0]![7](done, total);

  beforeEach(() => {
    vi.clearAllMocks();
    state.service = { id: 'own', name: 'My Model' };
    state.searched = [];
    state.roles = {};
    state.answers = {};
    state.save.mockReset();
    state.characters = [{ id: 't', name: 'Tom', aliases: [], voices: {} }];
    state.find.mockImplementation((...args: unknown[]) => {
      return new Promise<Found>((resolve, reject) => {
        finish = { resolve, reject };
        (args[6] as AbortSignal).addEventListener('abort', () => reject(new Error('Aborted')));
      });
    });
  });

  const start = async (scope: 'chapter' | 'book' = 'chapter') => {
    const view = renderHook(
      ({ section, active = true }) => useSpeakerSearch('b1-view', active, section, tts),
      { initialProps: { section: 2 } as { section: number | null; active?: boolean } },
    );
    act(() => view.result.current![scope].onToggle!());
    await waitFor(() => expect(state.find).toHaveBeenCalledOnce());
    return view;
  };

  test('asks the service it names, and counts', async () => {
    const { result } = await start();
    expect(result.current!.service).toBe(state.service);
    expect(list).toHaveBeenCalledWith(2);
    expect(state.find.mock.calls[0]!.slice(0, 6)).toEqual([
      appService,
      book,
      2,
      dialogue,
      expect.any(Function),
      state.service,
    ]);
    expect(state.find.mock.calls[0]![4]()).toBe(state.characters);
    act(() => progress(1, 4));
    expect(result.current!.chapter).toMatchObject({ running: true, status: '1 / 4' });
    await act(async () => finish.resolve({ count: 7, genders: new Map(), speaking: new Map() }));
    expect(result.current!.chapter).toMatchObject({ running: false, status: 'Speakers found: 7' });
  });

  test('keeps the AI service the reader chooses', () => {
    const { settings } = useCustomDictionaryStore.getState();
    useCustomDictionaryStore.setState({ saveCustomDictionaries: state.saveService });
    const { result } = renderHook(() => useSpeakerSearch('b1-view', true, 2, tts));
    expect(result.current!.services.map(({ id }) => id)).toEqual(['own', 'other']);
    state.service = { id: 'other', name: 'Other Model' };
    act(() => result.current!.onChooseService('other'));
    expect(useCustomDictionaryStore.getState().settings).toEqual({
      ...settings,
      speakerTranslatorId: 'other',
    });
    expect(state.saveService).toHaveBeenCalledExactlyOnceWith(envConfig);
    // Shown at once.
    expect(result.current!.service.id).toBe('other');
  });

  test('adds those it finds to the characters there are by then, and gives them voices', async () => {
    state.save.mockImplementation((_env, _key, _name, roles) => {
      state.characters = roles.characters;
    });
    await start();
    const sam = { id: 's', name: 'Sam', aliases: [], voices: {} };
    state.characters = [sam];
    const vera = { id: 'v', name: 'Vera', aliases: [], voices: {} };
    const add = state.find.mock.calls[0]![8] as (people: unknown[]) => Promise<void>;
    // The reader added Sam meanwhile, and the search sees that.
    expect(state.find.mock.calls[0]![4]()).toEqual([sam]);
    await act(async () => add([vera]));
    expect(state.characters).toEqual([sam, vera]);
    await act(async () =>
      finish.resolve({ count: 1, genders: new Map(), speaking: new Map([['v', 1]]) }),
    );
    expect(state.characters).toMatchObject([sam, { id: 'v', voices: { en: 'Guy' } }]);
  });

  test('turns it on with the first ones it finds', async () => {
    state.roles = undefined;
    await start();
    const vera = { id: 'v', name: 'Vera', aliases: [], voices: {} };
    const add = state.find.mock.calls[0]![8] as (people: unknown[]) => Promise<void>;
    await act(async () => add([vera]));
    expect(state.save.mock.calls[0]![3]).toMatchObject({ enabled: true, characters: [vera] });
    // Not again, once the reader turned it off.
    state.roles = { enabled: false };
    state.characters = [vera];
    await act(async () => add([{ ...vera, id: 'p', name: 'Petya' }]));
    expect(state.save.mock.calls[1]![3]).toMatchObject({ enabled: false });
  });

  test('notes who is a woman or a man, on the characters as they are by then', async () => {
    await start();
    const tom = { id: 't', name: 'Thomas', aliases: ['Tom'], voices: { en: 'guy' } };
    const sam = { id: 's', name: 'Sam', aliases: [], voices: {}, gender: 'male' };
    const eva = { id: 'e', name: 'Eva', aliases: [], voices: {} };
    state.characters = [tom, sam, eva];
    const genders = new Map([
      ['t', 'male' as const],
      ['s', 'female' as const],
      ['gone', 'female' as const],
    ]);
    await act(async () => finish.resolve({ count: 1, genders, speaking: new Map() }));
    expect(state.save).toHaveBeenCalledExactlyOnceWith(
      envConfig,
      'b1-view',
      'ttsRoles',
      {
        characters: [{ ...tom, gender: 'male' }, sam, eva],
        updatedAt: expect.any(Number),
      },
      true,
      false,
    );
  });

  test('saves nothing when it learned nothing new', async () => {
    await start();
    await act(async () =>
      finish.resolve({
        count: 1,
        genders: new Map([['gone', 'male']]),
        speaking: new Map([['gone', 1]]),
      }),
    );
    expect(state.save).not.toHaveBeenCalled();
  });

  test('gives those who speak a voice other than the one reading, but none they have', async () => {
    await start();
    const tom = { id: 't', name: 'Tom', aliases: [], voices: {} };
    const ivan = { id: 'i', name: 'Ivan', aliases: [], voices: { en: 'other:Bob' } };
    const eva = { id: 'e', name: 'Eva', aliases: [], voices: {} };
    state.characters = [tom, ivan, eva];
    await act(async () =>
      finish.resolve({
        count: 2,
        genders: new Map(),
        speaking: new Map([
          ['t', 1],
          ['i', 1],
        ]),
      }),
    );
    // Of the engine reading.
    expect(tts.handleGetVoices).toHaveBeenCalledWith('en-US', true);
    expect(state.save.mock.calls.map((call) => call[3])).toEqual([
      {
        characters: [{ ...tom, voices: { en: 'Guy' }, assigned: { en: 'Guy' } }, ivan, eva],
        updatedAt: expect.any(Number),
      },
    ]);
  });

  test('gives who says most in the chapter a voice first', async () => {
    await start();
    state.characters = ['t', 'i', 'e'].map((id) => ({ id, name: id, aliases: [], voices: {} }));
    const speaking = new Map([
      ['t', 1],
      ['i', 2],
      ['e', 5],
    ]);
    await act(async () => finish.resolve({ count: 8, genders: new Map(), speaking }));
    // There are two besides the one reading.
    expect(state.save.mock.calls[0]![3].characters).toMatchObject([
      { id: 't', voices: {} },
      { id: 'i', voices: { en: 'Eric' } },
      { id: 'e', voices: { en: 'Guy' } },
    ]);
  });

  test('replaces a voice given to them before their gender was known', async () => {
    tts.handleGetVoices.mockResolvedValueOnce([
      {
        id: 'edge',
        name: 'Edge',
        voices: [
          { id: 'Guy', name: 'Guy', lang: 'en-US', gender: 'male' },
          { id: 'Jenny', name: 'Jenny', lang: 'en-US', gender: 'female' },
        ],
      },
    ]);
    await start();
    const given = { voices: { en: 'Guy' }, assigned: { en: 'Guy' } };
    state.characters = [{ id: 'e', name: 'Eva', aliases: [], ...given }];
    await act(async () =>
      finish.resolve({ count: 1, genders: new Map([['e', 'female']]), speaking: new Map() }),
    );
    expect(state.save.mock.calls[0]![3]).toMatchObject({
      characters: [{ name: 'Eva', gender: 'female', voices: { en: 'Jenny' } }],
    });
  });

  test('cancelled, it says nothing', async () => {
    const { result } = await start();
    act(() => progress(1, 4));
    await act(async () => result.current!.chapter.onToggle!());
    expect(signal().aborted).toBe(true);
    expect(result.current!.chapter).toMatchObject({ running: false, status: undefined });
  });

  test('says why it failed', async () => {
    const { result } = await start();
    await act(async () => finish.reject(new Error('Too many requests')));
    expect(result.current!.chapter).toMatchObject({ running: false, status: 'Too many requests' });
  });

  test('also when what it found can’t be saved', async () => {
    const { result } = await start();
    state.save.mockRejectedValue(new Error('Disk full'));
    await act(async () =>
      finish.resolve({ count: 1, genders: new Map(), speaking: new Map([['t', 1]]) }),
    );
    expect(result.current!.chapter).toMatchObject({ running: false, status: 'Disk full' });
  });

  test('goes on into the next chapter, and stops when the book is closed', async () => {
    const { result, rerender, unmount } = await start();
    rerender({ section: 3 });
    expect(result.current!.chapter.running).toBe(true);
    expect(signal().aborted).toBe(false);
    unmount();
    expect(signal().aborted).toBe(true);
  });

  test('goes through the book, but not chapters already searched', async () => {
    state.searched = [1];
    const { result, rerender } = await start('book');
    expect(result.current!.book).toMatchObject({ running: true, status: '0 / 3' });
    // One search at a time.
    expect(result.current!.chapter).toEqual({ running: false });
    await act(async () =>
      finish.resolve({
        count: 7,
        genders: new Map([['t', 'male']]),
        speaking: new Map([['t', 1]]),
      }),
    );
    // What a chapter told is kept, whatever becomes of the next.
    expect(state.save).toHaveBeenCalledOnce();
    await waitFor(() => expect(state.find).toHaveBeenCalledTimes(2));
    expect(state.find.mock.calls.map((call) => call[2])).toEqual([0, 2]);
    expect(result.current!.book.status).toBe('2 / 3');
    rerender({ section: 3 });
    expect(result.current!.book.status).toBe('2 / 3');
    await act(async () => finish.resolve({ count: 2, genders: new Map(), speaking: new Map() }));
    expect(result.current!.book).toMatchObject({ running: false, status: 'Speakers found: 9' });
    expect(result.current!.chapter.status).toBeUndefined();
  });

  test('gives those who speak in a chapter it skips a voice too', async () => {
    const tom = { id: 't', name: 'Tom', aliases: [], voices: {} };
    const ivan = { id: 'i', name: 'Ivan', aliases: [], voices: {} };
    const eva = { id: 'e', name: 'Eva', aliases: [], voices: {} };
    state.characters = [tom, ivan, eva];
    state.searched = [0, 1];
    // Tom is named next to his quote, Ivan was found before.
    const named = { ...dialogue[0]!, text: '“No,” said Tom.', speakers: [tom] };
    list.mockResolvedValueOnce([named, dialogue[0]!] as never);
    state.answers = { [paragraphKey('“Yes.”')]: ['i'] };
    state.save.mockImplementation((_env, _key, _name, roles) => {
      state.characters = roles.characters;
    });
    await start('book');
    expect(state.characters).toMatchObject([
      { ...tom, voices: { en: 'Guy' } },
      { ...ivan, voices: { en: 'Eric' } },
      eva,
    ]);
  });

  test('asks each chapter about the characters there are by then', async () => {
    await start('book');
    state.characters = [{ id: 'a', name: 'Anna', aliases: [], voices: {} }];
    await act(async () => finish.resolve({ count: 1, genders: new Map(), speaking: new Map() }));
    await waitFor(() => expect(state.find).toHaveBeenCalledTimes(2));
    expect(state.find.mock.calls[1]![4]()).toBe(state.characters);
  });

  test('cancelled, it asks about no more chapters', async () => {
    const { result } = await start('book');
    await act(async () => result.current!.book.onToggle!());
    expect(result.current!.book).toMatchObject({ running: false, status: undefined });
    expect(state.find).toHaveBeenCalledOnce();
  });

  test('ends when Read Aloud stops, and doesn’t say it went through the book', async () => {
    const { result } = await start('book');
    list.mockResolvedValueOnce(null);
    await act(async () => finish.resolve({ count: 7, genders: new Map(), speaking: new Map() }));
    expect(result.current!.book).toMatchObject({ running: false, status: undefined });
    expect(state.find).toHaveBeenCalledOnce();
  });

  test('ends within a chapter too when Read Aloud stops, as nothing is there to cancel it', async () => {
    const { result, rerender } = await start();
    await act(async () => rerender({ section: null, active: false }));
    expect(signal().aborted).toBe(true);
    rerender({ section: 2 });
    expect(result.current!.chapter).toMatchObject({ running: false, status: undefined });
  });

  test('goes on when Read Aloud starts again from another sentence', async () => {
    const { result, rerender } = await start('book');
    rerender({ section: null });
    rerender({ section: 1 });
    expect(signal().aborted).toBe(false);
    expect(result.current!.book.running).toBe(true);
  });

  test('what it says is about the chapter it searches', async () => {
    const { result, rerender } = await start();
    rerender({ section: 3 });
    act(() => progress(1, 4));
    expect(result.current!.chapter).toMatchObject({ running: true, status: undefined });
    await act(async () => finish.resolve({ count: 7, genders: new Map(), speaking: new Map() }));
    expect(result.current!.chapter).toMatchObject({ running: false, status: undefined });
    rerender({ section: 2 });
    expect(result.current!.chapter.status).toBe('Speakers found: 7');
  });

  test('cancelled while the last answers are saved, it says nothing either', async () => {
    state.find.mockImplementation(
      () => new Promise((resolve, reject) => (finish = { resolve, reject })),
    );
    const { result } = await start();
    act(() => result.current!.chapter.onToggle!());
    await act(async () =>
      finish.resolve({
        count: 7,
        genders: new Map([['t', 'male']]),
        speaking: new Map([['t', 1]]),
      }),
    );
    expect(result.current!.chapter).toMatchObject({ running: false, status: undefined });
    expect(state.save).not.toHaveBeenCalled();
  });

  test('nor cancelled while the voices are saved', async () => {
    const { result } = await start();
    const save = Promise.withResolvers<void>();
    state.save.mockReturnValue(save.promise);
    await act(async () =>
      finish.resolve({ count: 1, genders: new Map(), speaking: new Map([['t', 1]]) }),
    );
    expect(state.save).toHaveBeenCalledOnce();
    act(() => result.current!.chapter.onToggle!());
    await act(async () => save.resolve());
    expect(result.current!.chapter).toMatchObject({ running: false, status: undefined });
  });

  test('stops when its service is gone', async () => {
    const { result, rerender } = await start();
    state.service = undefined;
    await act(async () => rerender({ section: 2 }));
    expect(signal().aborted).toBe(true);
    expect(result.current).toBeUndefined();
  });

  test('is not there without a service or a chapter', () => {
    const { result, rerender } = renderHook(
      ({ section }) => useSpeakerSearch('b1-view', true, section, tts),
      { initialProps: { section: null as number | null } },
    );
    expect(result.current).toBeUndefined();
    state.service = undefined;
    rerender({ section: 2 });
    expect(result.current).toBeUndefined();
  });
});
