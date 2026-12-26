import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  service: undefined as { id: string; name: string } | undefined,
  find: vi.fn(),
  characters: [] as unknown[] | undefined,
  save: vi.fn(),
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
  useBookDataStore: { getState: () => ({ getBookData: () => ({ book }) }) },
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    getState: () => ({ getViewSettings: () => ({ ttsRoles: { characters: state.characters } }) }),
  },
}));
vi.mock('@/services/tts/speakerAI', () => ({ getSpeakerAI: () => state.service }));
vi.mock('@/services/tts/speakers', () => ({ findSpeakers: state.find }));

import { useSpeakerSearch } from '@/app/reader/components/tts/useSpeakerSearch';
import type { TTSVoice } from '@/services/tts/types';

describe('finding who speaks in the chapter being read', () => {
  const dialogue = [{ text: '“Yes.”', quotes: [{ start: 0, end: 6 }], speakers: [undefined] }];
  const list = vi.fn(async () => dialogue);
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
    speaking: Set<string>;
  };
  let finish: { resolve: (found: Found) => void; reject: (error: Error) => void };
  const signal = () => state.find.mock.calls[0]![6] as AbortSignal;
  const progress = (done: number, total: number) => state.find.mock.calls[0]![7](done, total);

  beforeEach(() => {
    vi.clearAllMocks();
    state.service = { id: 'own', name: 'My Model' };
    state.characters = [{ id: 't', name: 'Tom', aliases: [], voices: {} }];
    state.find.mockImplementation((...args: unknown[]) => {
      return new Promise<Found>((resolve, reject) => {
        finish = { resolve, reject };
        (args[6] as AbortSignal).addEventListener('abort', () => reject(new Error('Aborted')));
      });
    });
  });

  const start = async () => {
    const view = renderHook(({ section }) => useSpeakerSearch('b1-view', section, tts), {
      initialProps: { section: 2 as number | null },
    });
    act(() => view.result.current!.onToggle());
    await waitFor(() => expect(state.find).toHaveBeenCalledOnce());
    return view;
  };

  test('asks the service it names, and counts', async () => {
    const { result } = await start();
    expect(result.current!.service).toBe('My Model');
    expect(list).toHaveBeenCalledWith(2);
    expect(state.find.mock.calls[0]!.slice(0, 6)).toEqual([
      appService,
      book,
      2,
      dialogue,
      state.characters,
      state.service,
    ]);
    act(() => progress(1, 4));
    expect(result.current).toMatchObject({ running: true, status: '1 / 4' });
    await act(async () => finish.resolve({ count: 7, genders: new Map(), speaking: new Set() }));
    expect(result.current).toMatchObject({ running: false, status: 'Speakers found: 7' });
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
    await act(async () => finish.resolve({ count: 1, genders, speaking: new Set() }));
    expect(state.save).toHaveBeenCalledExactlyOnceWith(
      envConfig,
      'b1-view',
      'ttsRoles',
      { characters: [{ ...tom, gender: 'male' }, sam, eva] },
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
        speaking: new Set(['gone']),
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
      finish.resolve({ count: 2, genders: new Map(), speaking: new Set(['t', 'i']) }),
    );
    // Of the engine reading.
    expect(tts.handleGetVoices).toHaveBeenCalledWith('en-US', true);
    expect(state.save.mock.calls.map((call) => call[3])).toEqual([
      { characters: [{ ...tom, voices: { en: 'Guy' }, assigned: { en: 'Guy' } }, ivan, eva] },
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
      finish.resolve({ count: 1, genders: new Map([['e', 'female']]), speaking: new Set() }),
    );
    expect(state.save.mock.calls[0]![3]).toMatchObject({
      characters: [{ name: 'Eva', gender: 'female', voices: { en: 'Jenny' } }],
    });
  });

  test('cancelled, it says nothing', async () => {
    const { result } = await start();
    act(() => progress(1, 4));
    await act(async () => result.current!.onToggle());
    expect(signal().aborted).toBe(true);
    expect(result.current).toMatchObject({ running: false, status: undefined });
  });

  test('says why it failed', async () => {
    const { result } = await start();
    await act(async () => finish.reject(new Error('Too many requests')));
    expect(result.current).toMatchObject({ running: false, status: 'Too many requests' });
  });

  test('goes on into the next chapter, and stops when the book is closed', async () => {
    const { result, rerender, unmount } = await start();
    rerender({ section: 3 });
    expect(result.current!.running).toBe(true);
    expect(signal().aborted).toBe(false);
    unmount();
    expect(signal().aborted).toBe(true);
  });

  test('what it says is about the chapter it searches', async () => {
    const { result, rerender } = await start();
    rerender({ section: 3 });
    act(() => progress(1, 4));
    expect(result.current).toMatchObject({ running: true, status: undefined });
    await act(async () => finish.resolve({ count: 7, genders: new Map(), speaking: new Set() }));
    expect(result.current).toMatchObject({ running: false, status: undefined });
    rerender({ section: 2 });
    expect(result.current!.status).toBe('Speakers found: 7');
  });

  test('cancelled while the last answers are saved, it says nothing either', async () => {
    state.find.mockImplementation(
      () => new Promise((resolve, reject) => (finish = { resolve, reject })),
    );
    const { result } = await start();
    act(() => result.current!.onToggle());
    await act(async () =>
      finish.resolve({ count: 7, genders: new Map([['t', 'male']]), speaking: new Set(['t']) }),
    );
    expect(result.current).toMatchObject({ running: false, status: undefined });
    expect(state.save).not.toHaveBeenCalled();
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
      ({ section }) => useSpeakerSearch('b1-view', section, tts),
      { initialProps: { section: null as number | null } },
    );
    expect(result.current).toBeUndefined();
    state.service = undefined;
    rerender({ section: 2 });
    expect(result.current).toBeUndefined();
  });
});
