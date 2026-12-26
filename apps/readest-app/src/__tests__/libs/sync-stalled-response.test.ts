// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A reply that stops halfway never ends on its own. The library runs one sync
 * at a time and adds books only after asking for their covers, so either one
 * stalling kept every later sync from doing anything until a restart. Manage
 * Storage kept its placeholders for as long as its requests went unanswered.
 */

vi.mock('@/utils/access', () => ({
  getAccessToken: async () => 'token',
  getUserID: async () => 'user',
}));

import { SyncClient } from '@/libs/sync';
import { batchGetDownloadUrls, getStorageStats, listFiles, purgeFiles } from '@/libs/storage';

const abortable = (signal?: AbortSignal | null) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
const stalledBody = async (_url: string, init: RequestInit) => ({
  ok: true,
  json: () => abortable(init.signal),
});
const noReply = (_url: string, init: RequestInit) => abortable(init.signal);
const outcome = async (request: Promise<unknown>, ms: number) => {
  let state = 'waiting';
  request.then(
    () => (state = 'done'),
    () => (state = 'gave up'),
  );
  await vi.advanceTimersByTimeAsync(ms);
  return state;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a stalled reply', () => {
  it('ends a pull', async () => {
    vi.stubGlobal('fetch', stalledBody);
    expect(await outcome(new SyncClient().pullChanges(0, 'books'), 60_000)).toBe('gave up');
  });

  it('ends a push', async () => {
    vi.stubGlobal('fetch', stalledBody);
    expect(await outcome(new SyncClient().pushChanges({ books: [] }), 60_000)).toBe('gave up');
  });

  it('ends a request for cover links', async () => {
    vi.stubGlobal('fetch', stalledBody);
    const files = [{ lfp: 'h/cover.png', cfp: 'Readest/Books/h/cover.png' }];
    expect(await outcome(batchGetDownloadUrls(files), 15_000)).toBe('gave up');
  });

  it.each([
    ['no reply', noReply],
    ['a stalled reply', stalledBody],
  ])('ends the requests of Manage Storage: %s', async (_name, fetchImpl) => {
    vi.stubGlobal('fetch', fetchImpl);
    expect(await outcome(listFiles({ page: 1 }), 30_000)).toBe('gave up');
    expect(await outcome(getStorageStats(), 30_000)).toBe('gave up');
    expect(await outcome(purgeFiles(['user/a'], true), 60_000)).toBe('gave up');
  });

  it('leaves a slow pull time to finish', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => ({
      ok: true,
      json: () =>
        Promise.race([
          abortable(init.signal),
          new Promise((resolve) => setTimeout(() => resolve({ books: [] }), 45_000)),
        ]),
    }));
    expect(await outcome(new SyncClient().pullChanges(0, 'books'), 50_000)).toBe('done');
  });
});
