// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';

const h = vi.hoisted(() => ({ sync: vi.fn(), AuthError: class extends Error {} }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => {
  const translate = (key: string, values?: Record<string, string | number>) =>
    key.replace(/{{(\w+)}}/g, (_, name) => String(values?.[name]));
  return { useTranslation: () => translate };
});
vi.mock('@/services/anilist', () => ({
  AniListAuthError: h.AuthError,
  getChapterSeries: () => 'Vinland Saga',
  syncFinishedChapters: h.sync,
}));

import { useAniListSync } from '@/app/reader/hooks/useAniListSync';
import { useLibraryStore } from '@/store/libraryStore';
import { eventDispatcher } from '@/utils/event';

const update = (updated: boolean) => [
  { series: 'Vinland Saga', title: 'VINLAND SAGA', progress: 6, updated },
];
const toast = vi.fn();
const hint = vi.fn();
const setBook = (readingStatus?: Book['readingStatus']) =>
  useLibraryStore.getState().setLibrary([{ hash: 'h1', readingStatus } as Book]);
const flush = () => act(async () => {});

beforeEach(() => {
  h.sync.mockReset().mockResolvedValue([]);
  eventDispatcher.on('toast', toast);
  eventDispatcher.on('hint', hint);
  setBook();
});
afterEach(() => {
  cleanup();
  eventDispatcher.off('toast', toast);
  eventDispatcher.off('hint', hint);
  vi.clearAllMocks();
});

test('syncs as the book opens, as it is finished and as the device comes online', async () => {
  renderHook(() => useAniListSync('h1-1'));
  await flush();
  expect(h.sync).toHaveBeenCalledTimes(1);

  // Turning pages is not finishing.
  await act(async () => setBook('reading'));
  expect(h.sync).toHaveBeenCalledTimes(1);

  h.sync.mockResolvedValue(update(true));
  await act(async () => setBook('finished'));
  expect(h.sync).toHaveBeenCalledTimes(2);
  expect(hint.mock.calls[0]![0].detail).toEqual({
    bookKey: 'h1-1',
    message: 'AniList: chapter 6 of “VINLAND SAGA”',
  });

  await act(async () => void window.dispatchEvent(new Event('online')));
  expect(h.sync).toHaveBeenCalledTimes(3);
  expect(h.sync.mock.calls.every(([, checked]) => checked === undefined)).toBe(true);
  expect(toast).not.toHaveBeenCalled();
});

test('keeps quiet when nothing changed or the network is down', async () => {
  h.sync.mockResolvedValue(update(false));
  renderHook(() => useAniListSync('h1-1'));
  await flush();
  h.sync.mockRejectedValue(new TypeError('Failed to fetch'));
  await act(async () => void window.dispatchEvent(new Event('online')));
  expect(hint).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

test('says so when the sign-in has expired, asked or not', async () => {
  h.sync.mockRejectedValue(new h.AuthError('Sign-in expired'));
  renderHook(() => useAniListSync('h1-1'));
  await flush();
  expect(toast.mock.calls[0]![0].detail).toMatchObject({
    type: 'error',
    message: 'Your AniList sign-in has expired. Sign in again in Settings.',
  });
});

test('Push Progress checks this series and always answers', async () => {
  renderHook(() => useAniListSync('h1-1'));
  await flush();
  const push = async (bookKey = 'h1-1') => {
    toast.mockClear();
    await act(async () => void eventDispatcher.dispatch('anilist-push-progress', { bookKey }));
    return toast.mock.calls[0]?.[0].detail.message;
  };
  h.sync.mockResolvedValue(update(false));
  expect(await push()).toBe('AniList: chapter 6 of “VINLAND SAGA”');
  expect(h.sync).toHaveBeenLastCalledWith({}, 'Vinland Saga');
  h.sync.mockResolvedValue([]);
  expect(await push()).toBe('No finished chapter to send to AniList yet.');
  h.sync.mockRejectedValue(new Error('HTTP 502'));
  expect(await push()).toBe('AniList sync failed: HTTP 502');
  expect(await push('h2-1')).toBeUndefined();
});
