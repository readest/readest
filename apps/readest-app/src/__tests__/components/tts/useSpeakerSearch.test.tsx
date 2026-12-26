import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  service: undefined as { id: string; name: string } | undefined,
  find: vi.fn(),
  characters: [] as unknown[] | undefined,
}));
const appService = {};
const book = { hash: 'b1', title: 'Rain', author: 'Someone' };
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, unknown>) =>
    key.replace('{{number}}', String(options?.['number'])),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService }) }));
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

describe('finding who speaks in the chapter being read', () => {
  const dialogue = [{ text: '“Yes.”', quotes: [{ start: 0, end: 6 }], speakers: [undefined] }];
  const list = vi.fn(async () => dialogue);
  let finish: { resolve: (count: number) => void; reject: (error: Error) => void };
  const signal = () => state.find.mock.calls[0]![6] as AbortSignal;
  const progress = (done: number, total: number) => state.find.mock.calls[0]![7](done, total);

  beforeEach(() => {
    vi.clearAllMocks();
    state.service = { id: 'own', name: 'My Model' };
    state.characters = [{ id: 't', name: 'Tom', aliases: [], voices: {} }];
    state.find.mockImplementation((...args: unknown[]) => {
      return new Promise<number>((resolve, reject) => {
        finish = { resolve, reject };
        (args[6] as AbortSignal).addEventListener('abort', () => reject(new Error('Aborted')));
      });
    });
  });

  const start = async () => {
    const view = renderHook(({ section }) => useSpeakerSearch('b1-view', section, list), {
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
    await act(async () => finish.resolve(7));
    expect(result.current).toMatchObject({ running: false, status: 'Speakers found: 7' });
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
    await act(async () => finish.resolve(7));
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
    await act(async () => finish.resolve(7));
    expect(result.current).toMatchObject({ running: false, status: undefined });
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
      ({ section }) => useSpeakerSearch('b1-view', section, list),
      { initialProps: { section: null as number | null } },
    );
    expect(result.current).toBeUndefined();
    state.service = undefined;
    rerender({ section: 2 });
    expect(result.current).toBeUndefined();
  });
});
