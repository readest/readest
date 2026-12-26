// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { md5 } from 'js-md5';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { SqliteTTSCacheStore } from '@/services/tts/providers/sqliteCacheStore';
import type { SectionMark } from '@/services/tts/providers/cache';

// Marks whose text is their label: a label keeps its sentence.
const toMarks = (labels: string[]): SectionMark[] =>
  labels.map((label) => ({ label, text: label }));

const BOUNDARIES = [{ offset: 0, duration: 1_000_000, text: 'word' }];

const entry = (size: number, fill = 1) => ({
  audio: new Uint8Array(size).fill(fill).buffer as ArrayBuffer,
  boundaries: BOUNDARIES,
  durationMs: 1234,
});

describe('SqliteTTSCacheStore', () => {
  let db: NodeDatabaseService;

  beforeEach(async () => {
    db = await NodeDatabaseService.open(':memory:');
  });

  const makeStore = (budgetBytes: number, startAt = 1_000) => {
    let now = startAt;
    return new SqliteTTSCacheStore(db, { budgetBytes, now: () => now++ });
  };

  test('registers a long section in a few statements, keeping recorded keys', async () => {
    const store = makeStore(1024 * 1024);
    const marks = Array.from({ length: 300 }, (_, i) => `0:s${i}`);
    await store.registerSectionMarks(4, toMarks(marks));
    await store.put('key7', entry(8));
    await store.recordMarkKey(4, 7, 'key7');
    // Each statement is a round trip to the database worker: a chapter
    // must not cost one per sentence.
    const execute = vi.spyOn(db, 'execute');
    await store.registerSectionMarks(4, toMarks([...marks.slice(0, 250), 'changed']));
    expect(execute.mock.calls.length).toBeLessThanOrEqual(5);
    const status = (await store.getSectionStatuses()).get(4);
    expect(status).toMatchObject({ total: 251, recorded: 1 });
  });

  const putDurations = async (
    store: SqliteTTSCacheStore,
    durations: Record<string, number>,
    voice = 'v',
  ) => {
    for (const [key, durationMs] of Object.entries(durations)) {
      await store.put(key, { ...entry(4), durationMs }, { voice });
    }
  };

  test('a renumbered section keeps each recorded key with its mark', async () => {
    const store = makeStore(1024 * 1024);
    // Listened before separators left the manifest: A, ****, B, C.
    await store.registerSectionMarks(5, [
      { label: '0:0', text: 'A.' },
      { label: '1:0', text: '****' },
      { label: '2:0', text: 'B.' },
      { label: '3:0', text: 'C.' },
    ]);
    await putDurations(store, { kA: 1000, kB: 2000, kC: 9000 });
    await store.recordMarkKey(5, 0, 'kA');
    await store.recordMarkKey(5, 2, 'kB');
    await store.recordMarkKey(5, 3, 'kC');

    await store.registerSectionMarks(5, [
      { label: '0:0', text: 'A.' },
      { label: '2:0', text: 'B.' },
      { label: '3:0', text: 'C.' },
    ]);

    expect(await store.getSectionDurations(5, 'v')).toEqual(
      new Map([
        [0, 1],
        [1, 2],
        [2, 9],
      ]),
    );
  });

  test('a sentence stored in parts lasts as long as all of them', async () => {
    const store = makeStore(1024 * 1024);
    const texts = ['“Go,” said Tom.', '“Stay.”', '“No,” said Anna.', 'Tom: “Yes.”'];
    await store.registerSectionMarks(
      5,
      texts.map((text, i) => ({ label: `${i}:0`, text })),
    );
    await putDurations(store, { kTag: 1000, kStay: 2000, kNo: 4000 });
    await putDurations(store, { kGo: 3000, kYes: 5000 }, 'tom');
    await store.recordMarkKey(5, 0, 'kTag', ['kGo']);
    await store.recordMarkKey(5, 1, 'kStay');
    // Its first part is stored no more.
    await store.recordMarkKey(5, 2, 'kNo', ['kGone']);
    await store.recordMarkKey(5, 3, 'kYes', ['kTag']);
    expect(await store.getSectionDurations(5, 'v')).toEqual(
      new Map([
        [0, 4],
        [1, 2],
      ]),
    );
    // One can end in a character's voice.
    expect(await store.getSectionDurations(5, 'v', 'tom')).toEqual(
      new Map([
        [0, 4],
        [1, 2],
        [3, 6],
      ]),
    );
  });

  test('a sentence being stored again lasts as long as before or after, not in between', async () => {
    const store = makeStore(1024 * 1024);
    await store.registerSectionMarks(5, [{ label: '0:0', text: '“Go,” said Tom.' }]);
    await putDurations(store, { kGo: 1000, kTag: 1000, kGoNow: 3000, kTagNow: 5000 });
    await store.recordMarkKey(5, 0, 'kTag', ['kGo']);
    const execute = db.execute.bind(db);
    const lengths: unknown[] = [];
    const reads: Promise<unknown>[] = [];
    vi.spyOn(db, 'execute').mockImplementation(async (...args) => {
      const result = await execute(...args);
      reads.push(store.getSectionDurations(5, 'v').then((map) => lengths.push(map.get(0))));
      await new Promise((resolve) => setTimeout(resolve, 5));
      return result;
    });
    await store.recordMarkKey(5, 0, 'kTagNow', ['kGoNow']);
    await Promise.all(reads);
    expect(new Set(lengths)).toEqual(new Set([8]));
  });

  test('a section split into sentences differently keeps only the keys of unchanged sentences', async () => {
    const store = makeStore(1024 * 1024);
    // A PDF page listened while "Dr." and "J." ended a sentence.
    await store.registerSectionMarks(5, [
      { label: '0:0', text: 'Hello  there.' },
      { label: '1:0', text: 'Dr.' },
      { label: '2:0', text: 'Smith met J.' },
      { label: '3:0', text: 'Then I left.' },
    ]);
    await putDurations(store, { kHello: 4000, kDr: 1000, kSmith: 2000, kThen: 9000 });
    await store.recordMarkKeys(5, [
      { ordinal: 0, key: 'kHello' },
      { ordinal: 1, key: 'kDr' },
      { ordinal: 2, key: 'kSmith' },
      { ordinal: 3, key: 'kThen' },
    ]);

    // Now "Dr. Smith met J." is one sentence, and labels 1:0 and 2:0 name
    // other text. Whitespace is not spoken, and the view and a download's
    // copy of the section can differ on it.
    await store.registerSectionMarks(5, [
      { label: '0:0', text: 'Hello\nthere.' },
      { label: '1:0', text: 'Dr. Smith met J.' },
      { label: '2:0', text: 'Then I left.' },
    ]);

    expect(await store.getSectionDurations(5, 'v')).toEqual(new Map([[0, 4]]));
    expect((await store.getSectionStatuses()).get(5)).toMatchObject({ total: 3, recorded: 1 });
  });

  test('repeated sentences keep their own keys when the list changes', async () => {
    const store = makeStore(1024 * 1024);
    await putDurations(store, { kIntro: 5000, kEn: 1000, kEs: 2000, kAgain: 3000, kEnd: 4000 });
    // "No." in English, then in Spanish: two keys for one text.
    await store.registerSectionMarks(6, [
      { label: '0:0', text: 'Intro.' },
      { label: '1:0', text: 'No.' },
      { label: '2:0', text: 'No.' },
    ]);
    await store.recordMarkKeys(6, [
      { ordinal: 0, key: 'kIntro' },
      { ordinal: 1, key: 'kEn' },
      { ordinal: 2, key: 'kEs' },
    ]);
    // Only the second "Again." was listened to.
    await store.registerSectionMarks(7, [
      { label: '0:0', text: 'Again.' },
      { label: '1:0', text: 'Again.' },
      { label: '2:0', text: 'End.' },
    ]);
    await store.recordMarkKeys(7, [
      { ordinal: 1, key: 'kAgain' },
      { ordinal: 2, key: 'kEnd' },
    ]);

    await store.registerSectionMarks(6, [
      { label: '1:0', text: 'No.' },
      { label: '2:0', text: 'No.' },
    ]);
    await store.registerSectionMarks(7, [
      { label: '1:0', text: 'Again.' },
      { label: '2:0', text: 'End.' },
    ]);

    expect(await store.getSectionDurations(6, 'v')).toEqual(
      new Map([
        [0, 1],
        [1, 2],
      ]),
    );
    expect(await store.getSectionDurations(7, 'v')).toEqual(
      new Map([
        [0, 3],
        [1, 4],
      ]),
    );
  });

  test('keys recorded before marks had their text survive only an unchanged list', async () => {
    const store = makeStore(1024 * 1024);
    await putDurations(store, { kDr: 1000, kSmith: 2000, kA: 3000 });
    // Rows as earlier versions wrote them: the mark column held the label.
    const legacy = async (section: number, rows: [string, string][]) => {
      await db.execute('INSERT OR REPLACE INTO manifests VALUES (?, ?, ?)', [
        section,
        md5(JSON.stringify(rows.map(([label]) => label))),
        1,
      ]);
      for (const [ordinal, [label, key]] of rows.entries()) {
        await db.execute('INSERT INTO manifest_marks VALUES (?, ?, ?, ?)', [
          section,
          ordinal,
          label,
          key,
        ]);
      }
    };
    await legacy(6, [
      ['0:0', 'kDr'],
      ['1:0', 'kSmith'],
    ]);
    await legacy(7, [['0:0', 'kA']]);

    await store.registerSectionMarks(6, [{ label: '0:0', text: 'Dr. Smith met J.' }]);
    await store.registerSectionMarks(7, [{ label: '0:0', text: 'A.' }]);

    expect(await store.getSectionDurations(6, 'v')).toEqual(new Map());
    expect(await store.getSectionDurations(7, 'v')).toEqual(new Map([[0, 3]]));
  });

  test('tells which keys are cached in one query, however many', async () => {
    const store = makeStore(1024 * 1024);
    await store.put('a', entry(8));
    await store.put('b', entry(8));
    const keys = ['a', 'b', 'c', ...Array.from({ length: 1500 }, (_, i) => `k${i}`)];
    const select = vi.spyOn(db, 'select');
    expect(await store.cachedKeys(keys)).toEqual(new Set(['a', 'b']));
    expect(select.mock.calls.length).toBeLessThanOrEqual(3);
  });

  test('records many marks in a few statements', async () => {
    const store = makeStore(1024 * 1024);
    const marks = Array.from({ length: 400 }, (_, i) => `0:s${i}`);
    await store.registerSectionMarks(2, toMarks(marks));
    for (let i = 0; i < 400; i++) await store.put(`k${i}`, entry(4));
    const execute = vi.spyOn(db, 'execute');
    await store.recordMarkKeys(
      2,
      marks.map((_, i) => ({ ordinal: i, key: `k${i}` })),
    );
    expect(execute.mock.calls.length).toBeLessThanOrEqual(3);
    expect((await store.getSectionStatuses()).get(2)).toMatchObject({ total: 400, recorded: 400 });
  });

  test('does not report an entry its deleted pack left without audio', async () => {
    const store = makeStore(1024 * 1024);
    await store.put('kept', entry(8));
    // What pack deletion leaves when no other pack holds the key.
    await db.execute(
      `INSERT INTO entries (key, audio, pack_id, boundaries, size, created_at, accessed_at)
       VALUES ('detached', NULL, NULL, '[]', 0, 1, 1)`,
    );
    expect(await store.get('detached')).toBeNull();
    expect(await store.cachedKeys(['kept', 'detached'])).toEqual(new Set(['kept']));
  });

  test('round-trips audio, boundaries, and duration', async () => {
    const store = makeStore(1024 * 1024);
    await store.put('key1', entry(64, 7), { provider: 'edge-tts', voice: 'v1' });
    const got = await store.get('key1');
    expect(got).not.toBeNull();
    expect(got!.audio.byteLength).toBe(64);
    expect(new Uint8Array(got!.audio)[0]).toBe(7);
    expect(got!.boundaries).toEqual(BOUNDARIES);
    expect(got!.durationMs).toBe(1234);
  });

  test('misses return null', async () => {
    const store = makeStore(1024);
    await expect(store.get('nope')).resolves.toBeNull();
  });

  test('hits hand back an independent buffer per call', async () => {
    const store = makeStore(1024 * 1024);
    await store.put('key1', entry(16));
    const a = await store.get('key1');
    const b = await store.get('key1');
    expect(a!.audio).not.toBe(b!.audio);
  });

  test('evicts the least recently used entries once over budget', async () => {
    const store = makeStore(300);
    await store.put('a', entry(120));
    await store.put('b', entry(120));
    // Touch `a` so `b` becomes the oldest.
    await store.get('a');
    // 120*3 > 300: someone must go, and it must be `b`.
    await store.put('c', entry(120));
    expect(await store.get('b')).toBeNull();
    expect(await store.get('a')).not.toBeNull();
    expect(await store.get('c')).not.toBeNull();
  });

  test('an entry larger than the whole budget is not cached', async () => {
    const store = makeStore(100);
    await store.put('huge', entry(500));
    expect(await store.get('huge')).toBeNull();
  });

  test('replacing an entry under the same key does not double-count its size', async () => {
    const store = makeStore(300);
    await store.put('a', entry(200));
    await store.put('a', entry(200));
    await store.put('b', entry(90));
    // 200 + 90 fits: replacing `a` must not have evicted anything.
    expect(await store.get('a')).not.toBeNull();
    expect(await store.get('b')).not.toBeNull();
  });

  test('a second store over the same database sees persisted entries', async () => {
    const store = makeStore(1024 * 1024);
    await store.put('key1', entry(32));
    await store.flush();
    const reopened = makeStore(1024 * 1024, 9_000);
    const got = await reopened.get('key1');
    expect(got).not.toBeNull();
    expect(got!.boundaries).toEqual(BOUNDARIES);
  });
});
