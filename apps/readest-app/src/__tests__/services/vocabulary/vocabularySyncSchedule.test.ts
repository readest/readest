// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeEntries } from '@/services/vocabulary/entry';
import { entryToRow, rowToEntry, type VocabularyRow } from '@/services/vocabulary/wire';
import { initVocabularySync } from '@/services/vocabulary/vocabularySync';
import { useSettingsStore } from '@/store/settingsStore';
import { useVocabularyStore } from '@/store/vocabularyStore';
import type { SystemSettings } from '@/types/settings';

const server = { rows: new Map<string, VocabularyRow>(), posts: 0, failPost: 0, older: false };
const pulls: URL[] = [];

vi.mock('@/utils/access', async (original) => ({
  ...(await original<typeof import('@/utils/access')>()),
  getAccessToken: async () => 'token',
  getUserID: async () => 'u1',
}));
vi.mock('@/utils/fetch', async (original) => ({
  ...(await original<typeof import('@/utils/fetch')>()),
  fetchWithTimeout: async (url: string, init: RequestInit) => {
    if (init.method !== 'POST') {
      pulls.push(new URL(url, 'http://localhost'));
      return Response.json({ rows: [] });
    }
    if (++server.posts === server.failPost) return Response.json({}, { status: 500 });
    const { rows } = JSON.parse(String(init.body)) as { rows: VocabularyRow[] };
    const saved = rows.map((row) => {
      const prior = server.rows.get(row.id);
      const { word_group, ...rest } = prior
        ? entryToRow(mergeEntries(rowToEntry(prior), rowToEntry(row)))
        : row;
      const next = server.older ? rest : { ...rest, word_group };
      server.rows.set(row.id, next);
      return next;
    });
    return Response.json({ rows: saved, rejected: [] });
  },
}));

const store = () => useVocabularyStore.getState();
const dirty = () => Object.values(store().entries).filter((e) => e.dirty);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  Object.assign(server, { rows: new Map(), posts: 0, failPost: 0, older: false });
  pulls.length = 0;
  useSettingsStore.setState({ settings: { syncCategories: {} } as unknown as SystemSettings });
  useVocabularyStore.setState({ entries: {}, loaded: true, loadedCount: 1, version: 0 });
});
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(60_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('initVocabularySync', () => {
  it('sends the rest of a push that failed partway without waiting for another edit', async () => {
    initVocabularySync();
    await vi.advanceTimersByTimeAsync(100);
    server.failPost = 2;
    store().importWords(
      Array.from({ length: 60 }, (_, i) => ({ word: `word${i}`, lang: 'en', state: 'learning' })),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dirty()).toHaveLength(10);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dirty()).toHaveLength(0);
  });

  it('keeps a group an older server drops, without syncing over and over', async () => {
    initVocabularySync();
    await vi.advanceTimersByTimeAsync(100);
    server.older = true;
    const run = store().ensureEntry('run', 'en');
    const ran = store().ensureEntry('ran', 'en');
    store().groupWith(ran, run);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dirty().map((e) => e.id)).toEqual([ran]);
    expect(server.posts).toBeLessThan(3);
    // A mark made on it still goes out, and an updated server gets the group.
    store().setState(ran, 'learning');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.rows.get(ran)!.state).toBe('learning');
    server.older = false;
    store().setHint(run, 'move quickly');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.rows.get(ran)!.word_group).toMatchObject({ parent: run });
    expect(dirty()).toHaveLength(0);
  });

  it('sends a new sentence of a word whose group an older server dropped', async () => {
    initVocabularySync();
    await vi.advanceTimersByTimeAsync(100);
    server.older = true;
    const run = store().ensureEntry('run', 'en');
    const ran = store().ensureEntry('ran', 'en');
    store().groupWith(ran, run);
    await vi.advanceTimersByTimeAsync(60_000);
    const occurrence = { sentence: 'He ran.', at: Date.now() };
    store().recordLookup({ word: 'ran', lang: 'en', occurrence });
    const { posts } = server;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.rows.get(ran)!.occurrences).toMatchObject([occurrence]);
    expect(server.posts).toBe(posts + 1);
  });

  it('reads the whole list once after an update from an app without groups', async () => {
    const cursor = JSON.stringify({ userId: 'u1', ts: '2026-12-30T00:00:00.000Z', id: 'en:run' });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'readest_vocabulary_sync_cursor_v1' ? cursor : null),
      setItem: () => {},
    });
    initVocabularySync();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pulls).toHaveLength(1);
    expect(pulls[0]!.searchParams.get('since_ts')).toBeNull();
  });
});
