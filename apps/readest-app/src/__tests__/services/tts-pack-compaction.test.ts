// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { md5 } from 'js-md5';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import type { DatabaseRow } from '@/types/database';
import { chapterDownloadStatus } from '@/services/tts/downloadChapters';
import {
  SqliteTTSCacheStore,
  TTSPackFs,
  TTSPackPart,
  TTSPackSidecar,
  packSidecarName,
} from '@/services/tts/providers/sqliteCacheStore';
import type { SectionMark } from '@/services/tts/providers/cache';

// Marks whose text is their label: a label keeps its sentence.
const toMarks = (labels: string[]): SectionMark[] =>
  labels.map((label) => ({ label, text: label }));

const BOUNDARIES = [{ offset: 0, duration: 1_000_000, text: 'w' }];

// In-memory pack filesystem: name -> bytes.
class FakePackFs implements TTSPackFs {
  files = new Map<string, Uint8Array>();
  async write(name: string, data: Uint8Array): Promise<void> {
    this.files.set(name, data);
  }
  async rename(from: string, to: string): Promise<void> {
    const data = this.files.get(from);
    if (!data) throw new Error(`ENOENT: ${from}`);
    this.files.set(to, data);
    this.files.delete(from);
  }
  async readRange(name: string, offset: number, length: number): Promise<ArrayBuffer> {
    const data = this.files.get(name);
    if (!data) throw new Error(`ENOENT: ${name}`);
    return data.slice(offset, offset + length).buffer as ArrayBuffer;
  }
  async readSidecar(name: string): Promise<TTSPackSidecar | null> {
    const data = this.files.get(name);
    if (!data) return null;
    return JSON.parse(new TextDecoder().decode(data)) as TTSPackSidecar;
  }
  async remove(name: string): Promise<void> {
    this.files.delete(name);
  }
  async list(): Promise<string[]> {
    return [...this.files.keys()];
  }
}

const sentence = (byte: number, size = 40) => ({
  audio: new Uint8Array(size).fill(byte).buffer as ArrayBuffer,
  boundaries: BOUNDARIES,
});

describe('SqliteTTSCacheStore pack compaction', () => {
  let db: NodeDatabaseService;
  let packFs: FakePackFs;
  let store: SqliteTTSCacheStore;
  let clock: { t: number };

  beforeEach(async () => {
    db = await NodeDatabaseService.open(':memory:');
    packFs = new FakePackFs();
    clock = { t: 1_000 };
    store = new SqliteTTSCacheStore(db, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs,
    });
  });

  const cacheSection = async (section: number, labels: string[], keys: string[]) => {
    await store.registerSectionMarks(section, toMarks(labels));
    for (let i = 0; i < keys.length; i++) {
      await store.put(keys[i]!, sentence(i + 1));
      await store.recordMarkKey(section, i, keys[i]!);
    }
  };

  test('compacts a fully cached section into one pack file, in mark order', async () => {
    await cacheSection(3, ['m1', 'm2', 'm3'], ['k1', 'k2', 'k3']);
    const compacted = await store.compact();
    expect(compacted).toBe(1);

    // One pack file (plus its sidecar) holding the three sentences back to
    // back in reading order, named by the hash of its ordered keys.
    const packNames = (await packFs.list()).filter((n) => n.endsWith('.mp3'));
    expect(packNames).toHaveLength(1);
    expect(packNames[0]).toBe(`3-${md5(JSON.stringify(['k1', 'k2', 'k3'])).slice(0, 8)}.mp3`);
    const bytes = packFs.files.get(packNames[0]!)!;
    expect(bytes.length).toBe(120);
    expect(bytes[0]).toBe(1);
    expect(bytes[40]).toBe(2);
    expect(bytes[80]).toBe(3);
  });

  // The database bridge returns a BLOB as one JSON number per byte, so a query
  // returning a whole section's audio held ~30x that section in memory: a long
  // chapter took the Android app past 5 GB. Each query may carry one sentence.
  test('packing reads audio one sentence per query', async () => {
    await cacheSection(4, ['m1', 'm2', 'm3', 'm4'], ['k1', 'k2', 'k3', 'k4']);
    const originalSelect = db.select.bind(db);
    const audioRowsPerQuery: number[] = [];
    vi.spyOn(db, 'select').mockImplementation(async (query, params) => {
      const rows = await originalSelect(query, params);
      const withAudio = (rows as Record<string, unknown>[]).filter((row) => row['audio'] != null);
      if (withAudio.length) audioRowsPerQuery.push(withAudio.length);
      return rows as never;
    });

    expect(await store.compact()).toBe(1);

    expect(audioRowsPerQuery.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...audioRowsPerQuery)).toBe(1);
    const pack = (await packFs.list()).find((n) => n.endsWith('.mp3'))!;
    expect(packFs.files.get(pack)!.length).toBe(160);
  });

  test('a queued compaction retries after a preceding database query fails', async () => {
    await cacheSection(3, ['m1'], ['k1']);
    const error = new Error('Database query failed');
    vi.spyOn(db, 'select').mockRejectedValueOnce(error);

    const results = await Promise.allSettled([store.compact(), store.compact()]);

    expect(results).toEqual([
      { status: 'rejected', reason: error },
      { status: 'fulfilled', value: 1 },
    ]);
    expect((await packFs.list()).filter((name) => name.endsWith('.mp3'))).toHaveLength(1);
    expect(await store.get('k1')).toMatchObject(sentence(1));
  });

  test('queued compaction includes sections completed during an earlier run', async () => {
    await cacheSection(3, ['m1'], ['k1']);
    const writing = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const write = packFs.write.bind(packFs);
    vi.spyOn(packFs, 'write').mockImplementationOnce(async (name, data) => {
      writing.resolve();
      await resume.promise;
      await write(name, data);
    });
    const first = store.compact();
    await writing.promise;
    await cacheSection(4, ['m2'], ['k2']);
    const second = store.compact();
    resume.resolve();

    expect(await Promise.all([first, second])).toEqual([1, 1]);
    expect((await packFs.list()).filter((name) => name.endsWith('.mp3'))).toHaveLength(2);
    expect(await store.get('k1')).toMatchObject(sentence(1));
    expect(await store.get('k2')).toMatchObject(sentence(1));
  });

  test('a section sharing a sentence key with an already-packed section still packs (regression)', async () => {
    // Section A packs first, adopting the shared key k1 into its pack. From
    // then on k1's entry is pack-backed (audio NULL pointing at pack A).
    await cacheSection(4, ['mA1', 'mA2'], ['k1', 'k2']);
    expect(await store.compact()).toBe(1);
    expect((await store.getSectionStatuses()).get(4)?.packed).toBe(true);

    // Section B repeats k1 (a cache hit during a download, so no loose row is
    // written) plus a fresh k3. The old completable check rejected B because
    // k1's entry has audio NULL, so B could never pack and its chapter failed
    // forever, even though every sentence was cached.
    await store.registerSectionMarks(5, toMarks(['mB1', 'mB2']));
    await store.put('k3', sentence(3));
    await store.recordMarkKey(5, 0, 'k1');
    await store.recordMarkKey(5, 1, 'k3');
    expect(await store.compact()).toBe(1);
    expect((await store.getSectionStatuses()).get(5)?.packed).toBe(true);

    const packNames = (await packFs.list()).filter((n) => n.endsWith('.mp3'));
    expect(packNames).toHaveLength(2);
    // The shared sentence is still readable after B's pack adopted the key.
    expect(await store.get('k1')).not.toBeNull();
    expect(await store.get('k3')).not.toBeNull();
  });

  test('an empty-manifest section that packed is reported as packed (regression)', async () => {
    // Cover / blank / symbol-only sections have zero recordable sentences, but
    // still pack an (empty) pack and must be reported as packed — otherwise a
    // "Download all" for a book with such a chapter fails forever.
    await store.registerSectionMarks(6, toMarks([]));
    expect(await store.compact()).toBe(1);
    expect(await store.getSectionStatuses()).toEqual(
      new Map([[6, { total: 0, recorded: 0, packed: true, pinned: false, active: false }]]),
    );
  });

  test('packed entries read back through range reads, byte for byte', async () => {
    await cacheSection(3, ['m1', 'm2'], ['k1', 'k2']);
    expect(await store.compact()).toBe(1);
    const select = vi.spyOn(db, 'select');
    const got = await store.get('k2');
    expect(select).toHaveBeenCalledTimes(1);
    expect(got).not.toBeNull();
    expect(got!.audio.byteLength).toBe(40);
    expect(new Uint8Array(got!.audio)[0]).toBe(2);
    expect(got!.boundaries).toEqual(BOUNDARIES);
  });

  test('concurrent identical registrations do not collide on (section, ordinal)', async () => {
    // Two callers registering the same section at once (live enumeration + a
    // download) previously raced their DELETE-then-INSERT and hit the primary
    // key. UPSERT makes it idempotent.
    await Promise.all([
      store.registerSectionMarks(9, toMarks(['m1', 'm2', 'm3'])),
      store.registerSectionMarks(9, toMarks(['m1', 'm2', 'm3'])),
    ]);
    const statuses = await store.getSectionStatuses();
    expect(statuses.get(9)).toEqual({
      total: 3,
      recorded: 0,
      packed: false,
      pinned: false,
      active: false,
    });
  });

  test('re-registering identical marks preserves an already recorded key', async () => {
    await store.registerSectionMarks(9, toMarks(['m1', 'm2']));
    await store.put('k1', sentence(1));
    await store.recordMarkKey(9, 0, 'k1');
    // A later identical registration (fingerprint unchanged) is a no-op, but
    // even a forced re-run must not wipe the recorded key.
    await store.registerSectionMarks(9, toMarks(['m1', 'm2']));
    const statuses = await store.getSectionStatuses();
    expect(statuses.get(9)).toEqual({
      total: 2,
      recorded: 1,
      packed: false,
      pinned: false,
      active: false,
    });
  });

  test('a shorter re-registration trims trailing ordinals', async () => {
    await store.registerSectionMarks(9, toMarks(['m1', 'm2', 'm3', 'm4']));
    await store.registerSectionMarks(9, toMarks(['a', 'b']));
    const statuses = await store.getSectionStatuses();
    expect(statuses.get(9)?.total).toBe(2);
  });

  test('an incomplete section never packs', async () => {
    await store.registerSectionMarks(5, toMarks(['m1', 'm2']));
    await store.put('k1', sentence(1));
    await store.recordMarkKey(5, 0, 'k1');
    // m2 never recorded.
    expect(await store.compact()).toBe(0);
    expect(await packFs.list()).toHaveLength(0);
  });

  test('an already compacted section does not pack twice', async () => {
    await cacheSection(3, ['m1'], ['k1']);
    expect(await store.compact()).toBe(1);
    expect(await store.compact()).toBe(0);
    expect((await packFs.list()).filter((n) => n.endsWith('.mp3'))).toHaveLength(1);
  });

  test('re-registering identical marks keeps recorded keys', async () => {
    await cacheSection(4, ['m1', 'm2'], ['k1', 'k2']);
    await store.registerSectionMarks(4, toMarks(['m1', 'm2']));
    expect(await store.compact()).toBe(1);
  });

  test('re-registering different marks resets the manifest', async () => {
    await cacheSection(4, ['m1', 'm2'], ['k1', 'k2']);
    await store.registerSectionMarks(4, toMarks(['m1', 'm2', 'm3']));
    expect(await store.compact()).toBe(0);
  });

  test('a downloaded chapter split into sentences differently is no longer complete', async () => {
    // Downloaded while a paragraph ended a sentence after "Dr." and "J.".
    await store.beginDownloadSections([3]);
    await store.registerSectionMarks(3, [
      { label: '0:0', text: 'Dr.' },
      { label: '0:1', text: 'Smith met J.' },
      { label: '1:0', text: 'Then I left.' },
    ]);
    const keys = ['kDr', 'kSmith', 'kThen'];
    for (const [ordinal, key] of keys.entries()) {
      await store.put(key, sentence(ordinal + 1));
      await store.recordMarkKey(3, ordinal, key);
    }
    expect(await store.compact()).toBe(1);
    await store.completeDownloadSections([3]);

    // The page now reads as two sentences, and the first has no audio yet.
    await store.registerSectionMarks(3, [
      { label: '0:0', text: 'Dr. Smith met J.' },
      { label: '1:0', text: 'Then I left.' },
    ]);
    await store.compact();

    const statuses = await store.getSectionStatuses();
    expect(statuses.get(3)).toMatchObject({ total: 2, recorded: 1, packed: false, pinned: true });
    expect(
      chapterDownloadStatus(
        { key: 'ch3', label: 'Chapter 3', depth: 0, startSection: 3, endSection: 4 },
        statuses,
      ),
    ).toBe('partial');
  });

  test('a lost pack file self-heals to a miss instead of failing', async () => {
    await cacheSection(3, ['m1'], ['k1']);
    await store.compact();
    packFs.files.clear();
    expect(await store.get('k1')).toBeNull();
    // The dead row is gone: a later put can re-cache the sentence.
    await store.put('k1', sentence(9));
    expect(await store.get('k1')).not.toBeNull();
  });

  test('a lost pinned pack becomes repairable instead of staying downloaded', async () => {
    await store.beginDownloadSections([3]);
    await cacheSection(3, ['m1'], ['k1']);
    await store.compact();
    await store.completeDownloadSections([3]);
    packFs.files.clear();

    expect(await store.get('k1')).toBeNull();
    expect((await store.getSectionStatuses()).get(3)).toMatchObject({
      packed: false,
      pinned: true,
    });
  });

  test('evicting under pressure removes the oldest pack with its entries and file', async () => {
    const tight = new SqliteTTSCacheStore(db, {
      budgetBytes: 150,
      now: () => clock.t++,
      packFs,
    });
    await tight.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await tight.put('k1', sentence(1));
    await tight.recordMarkKey(1, 0, 'k1');
    await tight.put('k2', sentence(2));
    await tight.recordMarkKey(1, 1, 'k2');
    await tight.compact();
    expect((await packFs.list()).filter((n) => n.endsWith('.mp3'))).toHaveLength(1);

    // 80 packed + 2*40 incoming loose > 150: the pack must be evicted.
    await tight.put('k3', sentence(3));
    await tight.put('k4', sentence(4));
    expect(await packFs.list()).toHaveLength(0);
    expect(await tight.get('k1')).toBeNull();
    expect(await tight.get('k3')).not.toBeNull();
    expect(await tight.get('k4')).not.toBeNull();
  });

  test('a shared key survives a later non-owning pack being evicted', async () => {
    // Section A pinned: packs k1 + k2 into packA, completed to durable.
    await store.beginDownloadSections([1]);
    await cacheSection(1, ['m1', 'm2'], ['k1', 'k2']);
    await store.compact();
    await store.completeDownloadSections([1]);

    // Section B unpinned: packs k1 (cache hit, shared) + k3 into packB. The
    // shared k1 row is repointed to packB by #adoptPack.
    await store.registerSectionMarks(2, toMarks(['mB1', 'mB2']));
    await store.put('k3', sentence(3));
    await store.recordMarkKey(2, 0, 'k1');
    await store.recordMarkKey(2, 1, 'k3');
    await store.compact();
    expect((await packFs.list()).filter((n) => n.endsWith('.mp3'))).toHaveLength(2);

    // Force eviction of the unpinned packB.
    const tight = new SqliteTTSCacheStore(db, {
      budgetBytes: 100,
      now: () => clock.t++,
      packFs,
    });
    await tight.put('oversize', sentence(9, 80));

    // k1 was transferred to packA, so its audio is still readable offline.
    expect(await store.get('k1')).not.toBeNull();
    // k3 had no surviving pack -> NULL/NULL fallback (bounded recovery).
    expect(await store.get('k3')).toBeNull();
    // The pinned section is still packed and pinned.
    expect((await store.getSectionStatuses()).get(1)).toMatchObject({
      packed: true,
      pinned: true,
    });
  });

  test('a stale pack of a pinned section is evictable after a manifest rebuild', async () => {
    // v1 manifest + pack for section 1.
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await store.put('k1', sentence(1));
    await store.recordMarkKey(1, 0, 'k1');
    await store.put('k2', sentence(2));
    await store.recordMarkKey(1, 1, 'k2');
    await store.compact();
    expect((await packFs.list()).filter((n) => n.endsWith('.mp3'))).toHaveLength(1);

    // Rebuild the manifest to v2, pack v2 (v1 pack is now stale).
    await store.registerSectionMarks(1, toMarks(['m1', 'm2', 'm3']));
    await store.put('k3', sentence(3));
    await store.recordMarkKey(1, 2, 'k3');
    await store.compact();
    expect((await packFs.list()).filter((n) => n.endsWith('.mp3'))).toHaveLength(2);

    // Pin section 1 and mark it complete.
    await store.beginDownloadSections([1]);
    await store.completeDownloadSections([1]);

    // Force eviction: the stale v1 pack must be evictable despite the pin.
    const tight = new SqliteTTSCacheStore(db, {
      budgetBytes: 100,
      now: () => clock.t++,
      packFs,
    });
    await tight.put('oversize', sentence(9, 80));

    const surviving = (await packFs.list()).filter((n) => n.endsWith('.mp3'));
    expect(surviving).toHaveLength(1);
    expect((await store.getSectionStatuses()).get(1)).toMatchObject({
      packed: true,
      pinned: true,
    });
  });

  test('a corrupted pack file self-heals by transferring shared keys, not destroying them', async () => {
    // Same shared-key fixture as the transfer test.
    await store.beginDownloadSections([1]);
    await cacheSection(1, ['m1', 'm2'], ['k1', 'k2']);
    await store.compact();
    await store.completeDownloadSections([1]);
    await store.registerSectionMarks(2, toMarks(['mB1', 'mB2']));
    await store.put('k3', sentence(3));
    await store.recordMarkKey(2, 0, 'k1');
    await store.recordMarkKey(2, 1, 'k3');
    await store.compact();

    // Corrupt packB's MP3 (keep its sidecar so offsets stay readable).
    const pack2Name = (await packFs.list()).find((n) => n.includes('2-') && n.endsWith('.mp3'))!;
    packFs.files.delete(pack2Name);

    // Self-heal transfers k1 to packA, NULL-falls-back k3.
    expect(await store.get('k1')).not.toBeNull();
    expect(await store.get('k3')).toBeNull();
    expect((await store.getSectionStatuses()).get(1)).toMatchObject({
      packed: true,
      pinned: true,
    });
  });

  test('detached entries do not keep a section eternally completable after a heal', async () => {
    // Pinned section 1 packs, then its pack file is lost with no surviving
    // candidate: self-heal detaches k1/k2 to loose misses. compact() must not
    // re-attempt the section until the sentences re-synthesize — a predicate
    // that sees detached rows as packable churns a full-section audio load
    // plus a "pack audio missing" warning every debounce cycle, forever.
    await store.beginDownloadSections([1]);
    await cacheSection(1, ['m1', 'm2'], ['k1', 'k2']);
    await store.compact();
    await store.completeDownloadSections([1]);
    const packName = (await packFs.list()).find((n) => n.endsWith('.mp3'))!;
    packFs.files.delete(packName);
    expect(await store.get('k1')).toBeNull();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await store.compact()).toBe(0);
      const missing = warn.mock.calls.filter((call) =>
        String(call[0]).includes('pack audio missing'),
      );
      expect(missing).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test('an entry pointing at a vanished pack row detaches to a loose miss', async () => {
    // A crash between a transfer commit and file cleanup (or an interleaved
    // eviction) can leave an entry whose pack_id references no pack row. The
    // read must detach it so the next synthesis repopulates the row, instead
    // of leaving a permanent silent miss that neither eviction branch counts.
    await cacheSection(3, ['m1'], ['k1']);
    await store.compact();
    await db.execute('DELETE FROM packs', []);
    expect(await store.get('k1')).toBeNull();
    const rows = await db.select<DatabaseRow & { pack_id: number | null }>(
      "SELECT pack_id FROM entries WHERE key = 'k1'",
    );
    expect(rows[0]!.pack_id).toBeNull();
  });

  test('a sentence stored again while its vanished pack is detached keeps its new audio', async () => {
    await cacheSection(3, ['m1'], ['k1']);
    await store.compact();
    await db.execute('DELETE FROM packs', []);
    const originalSelect = db.select.bind(db);
    const select = vi.spyOn(db, 'select').mockImplementationOnce(async (query, params) => {
      const rows = await originalSelect(query, params);
      await store.put('k1', sentence(9));
      return rows as never;
    });
    expect(await store.get('k1')).toBeNull();
    select.mockRestore();

    const got = await store.get('k1');
    expect(got && new Uint8Array(got.audio)[0]).toBe(9);
  });

  test('a transfer candidate with malformed sidecar offsets is skipped, not committed as NULL', async () => {
    // Pinned section 1 owns k1+k2 in packA; section 2 packs k1 (shared) + k3,
    // adopting k1's row into packB. packA's sidecar is corrupted so k1's entry
    // lacks a numeric offset: evicting packB must not repoint k1 at packA with
    // NULL offsets (JSON.stringify drops undefined, so json_extract yields
    // NULL — a permanent silent miss). With no valid candidate it detaches.
    await store.beginDownloadSections([1]);
    await cacheSection(1, ['m1', 'm2'], ['k1', 'k2']);
    await store.compact();
    await store.completeDownloadSections([1]);
    await store.registerSectionMarks(2, toMarks(['mB1', 'mB2']));
    await store.put('k3', sentence(3));
    await store.recordMarkKey(2, 0, 'k1');
    await store.recordMarkKey(2, 1, 'k3');
    await store.compact();

    const packAName = (await packFs.list()).find((n) => n.startsWith('1-') && n.endsWith('.mp3'))!;
    const sidecarName = packSidecarName(packAName);
    const sidecar = JSON.parse(
      new TextDecoder().decode(packFs.files.get(sidecarName)!),
    ) as TTSPackSidecar;
    delete (sidecar.entries[0] as { offset?: number }).offset;
    packFs.files.set(sidecarName, new TextEncoder().encode(JSON.stringify(sidecar)));

    const tight = new SqliteTTSCacheStore(db, {
      budgetBytes: 100,
      now: () => clock.t++,
      packFs,
    });
    await tight.put('oversize', sentence(9, 80));

    const rows = await db.select<DatabaseRow & { pack_id: number | null }>(
      "SELECT pack_id FROM entries WHERE key = 'k1'",
    );
    expect(rows[0]!.pack_id).toBeNull();
  });

  test('an imported pack for a pinned section survives eviction (imported-% special-case)', async () => {
    // Build a pack on another store and import it here under an 'imported-...'
    // fingerprint that never matches the local manifest's.
    const otherDb = await NodeDatabaseService.open(':memory:');
    const otherFs = new FakePackFs();
    const other = new SqliteTTSCacheStore(otherDb, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs: otherFs,
    });
    await other.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await other.put('k1', sentence(1));
    await other.recordMarkKey(1, 0, 'k1');
    await other.put('k2', sentence(2));
    await other.recordMarkKey(1, 1, 'k2');
    await other.compact();
    const otherName = (await otherFs.list()).find((n) => n.endsWith('.mp3'))!;
    const otherSidecar = JSON.parse(
      new TextDecoder().decode(otherFs.files.get(packSidecarName(otherName))!),
    ) as TTSPackSidecar;
    const otherBytes = otherFs.files.get(otherName)!.slice().buffer as ArrayBuffer;
    await otherDb.close();

    // Import into the pinned section's store.
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    expect(await store.importPack(otherBytes, otherSidecar)).toBe(true);
    await store.beginDownloadSections([1]);
    await store.completeDownloadSections([1]);

    // Force eviction: the imported pack must survive despite fingerprint mismatch.
    const tight = new SqliteTTSCacheStore(db, {
      budgetBytes: 100,
      now: () => clock.t++,
      packFs,
    });
    await tight.put('oversize', sentence(9, 80));

    const surviving = (await packFs.list()).filter((n) => n.endsWith('.mp3'));
    expect(surviving).toContain(otherName);
    expect((await store.getSectionStatuses()).get(1)).toMatchObject({
      packed: true,
      pinned: true,
    });
  });

  test('an explicit download can exceed the cache budget and its pack is never evicted', async () => {
    const tight = new SqliteTTSCacheStore(db, {
      budgetBytes: 50,
      now: () => clock.t++,
      packFs,
    });
    await tight.beginDownloadSections([1]);
    await tight.registerSectionMarks(1, toMarks(['m1', 'm2']));
    expect((await tight.getSectionStatuses()).get(1)).toMatchObject({
      pinned: false,
      active: true,
    });
    await tight.put('k1', sentence(1));
    await tight.recordMarkKey(1, 0, 'k1');
    await tight.put('k2', sentence(2));
    await tight.recordMarkKey(1, 1, 'k2');
    expect(await tight.compact()).toBe(1);
    await tight.completeDownloadSections([1]);

    expect((await tight.getSectionStatuses()).get(1)).toMatchObject({
      pinned: true,
      active: false,
    });
    expect(await tight.get('k1')).not.toBeNull();
    expect(await tight.get('k2')).not.toBeNull();
    expect((await packFs.list()).filter((name) => name.endsWith('.mp3'))).toHaveLength(1);

    // Ordinary warm-cache audio still obeys the 50-byte budget; it must not
    // evict or expand storage beyond the explicitly downloaded 80-byte pack.
    await tight.put('warm', sentence(9, 40));
    expect(await tight.get('warm')).toBeNull();
    expect(await tight.get('k1')).not.toBeNull();
  });

  test('one window cancelling cannot remove another window completed pin', async () => {
    await store.beginDownloadSections([8]);
    await store.beginDownloadSections([8]);
    await cacheSection(8, ['m1'], ['shared']);
    await store.compact();

    await store.completeDownloadSections([8]);
    expect((await store.getSectionStatuses()).get(8)).toMatchObject({
      pinned: true,
      active: true,
    });

    await store.cancelDownloadSections([8]);
    expect((await store.getSectionStatuses()).get(8)).toMatchObject({
      pinned: true,
      active: false,
    });
    expect(await store.get('shared')).not.toBeNull();
  });

  test('beginning a multi-section download is atomic', async () => {
    const execute = db.execute.bind(db);
    let inserts = 0;
    const executeSpy = vi.spyOn(db, 'execute').mockImplementation(async (sql, params) => {
      if (sql.includes('INSERT INTO pinned_sections') && ++inserts === 2) {
        throw new Error('pin failed');
      }
      return execute(sql, params);
    });

    await expect(store.beginDownloadSections([1, 2])).rejects.toThrow('pin failed');
    executeSpy.mockRestore();

    const statuses = await store.getSectionStatuses();
    expect(statuses.get(1)?.active).not.toBe(true);
    expect(statuses.get(2)?.active).not.toBe(true);
  });

  test('completing a multi-section download is atomic', async () => {
    await store.beginDownloadSections([1, 2]);
    await cacheSection(1, ['m1'], ['k1']);
    await cacheSection(2, ['m1'], ['k2']);
    await store.compact();
    const execute = db.execute.bind(db);
    let updates = 0;
    const executeSpy = vi.spyOn(db, 'execute').mockImplementation(async (sql, params) => {
      if (sql.includes('UPDATE pinned_sections') && ++updates === 2) {
        throw new Error('completion failed');
      }
      return execute(sql, params);
    });

    await expect(store.completeDownloadSections([1, 2])).rejects.toThrow('completion failed');
    executeSpy.mockRestore();

    const statuses = await store.getSectionStatuses();
    expect(statuses.get(1)).toMatchObject({ pinned: false, active: true });
    expect(statuses.get(2)).toMatchObject({ pinned: false, active: true });
  });

  test('clearDownloads removes pinned audio while preserving ordinary warm cache entries', async () => {
    await store.beginDownloadSections([3]);
    await cacheSection(3, ['m1', 'm2'], ['k1', 'k2']);
    await store.compact();
    await store.completeDownloadSections([3]);
    await store.put('warm', sentence(9));

    await store.clearDownloads();

    expect(await store.hasDownloads()).toBe(false);
    expect(await store.get('k1')).toBeNull();
    expect(await store.get('k2')).toBeNull();
    expect(await store.get('warm')).not.toBeNull();
    expect((await packFs.list()).filter((name) => name.endsWith('.mp3'))).toHaveLength(0);
  });

  test('clearDownloads fully removes downloaded chapters sharing sentences with a warm section (regression)', async () => {
    // Two downloaded chapters share k1. A third, warm-cache section also
    // repeats k1 and packs last, so k1's single entry row ends up owned by
    // the warm section's pack. Clear downloads must still remove the
    // downloaded chapters entirely — their marks, statuses, and pack files —
    // while the warm section keeps its own cache.
    await store.beginDownloadSections([4, 5]);
    await cacheSection(4, ['mA1', 'mA2'], ['k1', 'k2']);
    expect(await store.compact()).toBe(1);
    await store.registerSectionMarks(5, toMarks(['mB1', 'mB2']));
    await store.put('k4', sentence(4));
    await store.recordMarkKey(5, 0, 'k1');
    await store.recordMarkKey(5, 1, 'k4');
    expect(await store.compact()).toBe(1);
    await store.completeDownloadSections([4, 5]);

    await store.registerSectionMarks(6, toMarks(['mC1', 'mC2']));
    await store.put('k3', sentence(3));
    await store.recordMarkKey(6, 0, 'k1');
    await store.recordMarkKey(6, 1, 'k3');
    expect(await store.compact()).toBe(1);
    expect((await store.getSectionStatuses()).get(6)).toMatchObject({
      packed: true,
      pinned: false,
    });

    await store.clearDownloads();

    expect(await store.hasDownloads()).toBe(false);
    expect(await store.get('k2')).toBeNull();
    expect(await store.get('k4')).toBeNull();
    // The warm section still owns the shared sentence.
    expect(await store.get('k1')).not.toBeNull();
    const statuses = await store.getSectionStatuses();
    // Cleared chapters leave no marks behind, so the podcast sheet must not
    // label them partially downloaded.
    expect(statuses.get(4)).toBeUndefined();
    expect(statuses.get(5)).toBeUndefined();
    expect(statuses.get(6)).toMatchObject({ packed: true, pinned: false });
    expect(
      chapterDownloadStatus(
        { key: 'ch4', label: 'Chapter 4', depth: 0, startSection: 4, endSection: 5 },
        statuses,
      ),
    ).toBe('none');
    // Only the warm section's pack remains on disk.
    expect((await packFs.list()).filter((name) => name.endsWith('.mp3'))).toHaveLength(1);
  });

  test('clearDownloads drops a shared entry a warm pack adopted when no section marks it anymore (regression)', async () => {
    // Section 4 downloads k1; warm section 6 also marks k1 and packs last,
    // adopting k1's entry row into its pack. Section 6's manifest then
    // changes (a re-enumeration, e.g. a voice change) so nothing marks k1
    // anymore. Clear downloads must garbage-collect the row instead of
    // leaking it inside the surviving warm pack.
    await store.beginDownloadSections([4]);
    await cacheSection(4, ['mA1'], ['k1']);
    expect(await store.compact()).toBe(1);
    await store.completeDownloadSections([4]);

    await store.registerSectionMarks(6, toMarks(['mC1', 'mC2']));
    await store.put('k3', sentence(3));
    await store.recordMarkKey(6, 0, 'k1');
    await store.recordMarkKey(6, 1, 'k3');
    expect(await store.compact()).toBe(1);
    expect(await store.get('k1')).not.toBeNull();

    await store.registerSectionMarks(6, toMarks(['mC2']));
    await store.recordMarkKey(6, 0, 'k3');

    await store.clearDownloads();

    expect(await store.get('k1')).toBeNull();
    expect(await store.get('k3')).not.toBeNull();
    expect((await store.getSectionStatuses()).get(4)).toBeUndefined();
    expect((await packFs.list()).filter((name) => name.endsWith('.mp3'))).toHaveLength(1);
  });

  test('gc removes pack files unknown to the database', async () => {
    await cacheSection(3, ['m1'], ['k1']);
    await store.compact();
    packFs.files.set('tmp-crashed', new Uint8Array(10));
    packFs.files.set('stray.mp3', new Uint8Array(10));
    await store.gcPackFiles();
    // The known pack and its sidecar survive; the strays are gone.
    const names = (await packFs.list()).sort();
    expect(names).toHaveLength(2);
    expect(names.some((n) => n === 'tmp-crashed' || n === 'stray.mp3')).toBe(false);
    // The legitimate pack still reads.
    expect(await store.get('k1')).not.toBeNull();
  });

  test('without a pack filesystem, compaction is a no-op and loose reads keep working', async () => {
    const webStore = new SqliteTTSCacheStore(db, { budgetBytes: 1024, now: () => clock.t++ });
    await webStore.registerSectionMarks(1, toMarks(['m1']));
    await webStore.put('k1', sentence(1));
    await webStore.recordMarkKey(1, 0, 'k1');
    expect(await webStore.compact()).toBe(0);
    expect(await webStore.get('k1')).not.toBeNull();
  });
});

describe('SqliteTTSCacheStore pack portability', () => {
  let db: NodeDatabaseService;
  let packFs: FakePackFs;
  let store: SqliteTTSCacheStore;
  let clock: { t: number };

  beforeEach(async () => {
    db = await NodeDatabaseService.open(':memory:');
    packFs = new FakePackFs();
    clock = { t: 1_000 };
    store = new SqliteTTSCacheStore(db, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs,
    });
    await store.registerSectionMarks(3, toMarks(['m1', 'm2']));
    await store.put('k1', sentence(1));
    await store.recordMarkKey(3, 0, 'k1');
    await store.put('k2', sentence(2));
    await store.recordMarkKey(3, 1, 'k2');
    await store.compact();
  });

  const packName = async () => (await packFs.list()).find((n) => n.endsWith('.mp3'))!;
  const readSidecar = async (): Promise<TTSPackSidecar> =>
    JSON.parse(new TextDecoder().decode(packFs.files.get(packSidecarName(await packName()))!));

  test('compaction writes a sidecar that fully describes the pack', async () => {
    const sidecar = await readSidecar();
    expect(sidecar.version).toBe(1);
    expect(sidecar.section).toBe(3);
    expect(sidecar.totalSize).toBe(80);
    expect(sidecar.entries.map((e) => [e.key, e.offset, e.length])).toEqual([
      ['k1', 0, 40],
      ['k2', 40, 40],
    ]);
    expect(sidecar.entries[0]!.boundaries).toEqual(BOUNDARIES);
  });

  test('importPack makes the section readable on a fresh device', async () => {
    const sidecar = await readSidecar();
    const bytes = packFs.files.get(await packName())!;

    const otherDb = await NodeDatabaseService.open(':memory:');
    const otherFs = new FakePackFs();
    const other = new SqliteTTSCacheStore(otherDb, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs: otherFs,
    });
    const imported = vi.fn();
    other.onImported(imported);
    expect(await other.importPack(bytes.slice().buffer as ArrayBuffer, sidecar)).toBe(true);
    // Whoever still waits on these sentences can stop synthesizing them.
    expect(imported).toHaveBeenCalledWith(['k1', 'k2']);

    const got = await other.get('k2');
    expect(got).not.toBeNull();
    expect(new Uint8Array(got!.audio)[0]).toBe(2);
    expect(got!.boundaries).toEqual(BOUNDARIES);
    // Re-import is a no-op.
    expect(await other.importPack(bytes.slice().buffer as ArrayBuffer, sidecar)).toBe(false);
    expect(imported).toHaveBeenCalledTimes(1);
  });

  test('a section a synced pack already covers is not packed again', async () => {
    const sidecar = await readSidecar();
    const bytes = packFs.files.get(await packName())!;
    const otherDb = await NodeDatabaseService.open(':memory:');
    const otherFs = new FakePackFs();
    const other = new SqliteTTSCacheStore(otherDb, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs: otherFs,
    });
    expect(await other.importPack(bytes.slice().buffer as ArrayBuffer, sidecar)).toBe(true);
    // Downloading or playing the section records the same sentences.
    await other.registerSectionMarks(3, toMarks(['m1', 'm2']));
    await other.recordMarkKey(3, 0, 'k1');
    await other.recordMarkKey(3, 1, 'k2');
    const files = [...otherFs.files.keys()].sort();
    const readRange = vi.spyOn(otherFs, 'readRange');

    expect(await other.compact()).toBe(0);
    // Neither re-read the section's audio nor wrote a second pack.
    expect(readRange).not.toHaveBeenCalled();
    expect([...otherFs.files.keys()].sort()).toEqual(files);
  });

  test('a packed sentence counts as cached only while its pack file is there', async () => {
    const sidecar = await readSidecar();
    const bytes = packFs.files.get(await packName())!;
    const otherDb = await NodeDatabaseService.open(':memory:');
    const otherFs = new FakePackFs();
    const other = new SqliteTTSCacheStore(otherDb, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs: otherFs,
    });
    expect(await other.importPack(bytes.slice().buffer as ArrayBuffer, sidecar)).toBe(true);
    expect(await other.cachedKeys(['k1', 'k2'])).toEqual(new Set(['k1', 'k2']));

    // The pack file is gone (cleared storage): a download must synthesize
    // these again instead of counting them done.
    for (const name of await otherFs.list()) await otherFs.remove(name);
    expect(await other.cachedKeys(['k1', 'k2'])).toEqual(new Set());
  });

  test('importPack rejects a sidecar that does not match the bytes', async () => {
    const sidecar = await readSidecar();
    const bytes = packFs.files.get(await packName())!;

    const otherDb = await NodeDatabaseService.open(':memory:');
    const otherFs = new FakePackFs();
    const other = new SqliteTTSCacheStore(otherDb, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs: otherFs,
    });
    const corrupt = { ...sidecar, totalSize: sidecar.totalSize + 1 };
    expect(await other.importPack(bytes.slice().buffer as ArrayBuffer, corrupt)).toBe(false);
    expect(await otherFs.list()).toHaveLength(0);
    expect(await other.get('k1')).toBeNull();
  });

  test('getSectionStatuses reports total, recorded, and packed', async () => {
    // Section 3 is fully packed (from beforeEach). Add section 5 partial.
    await store.registerSectionMarks(5, toMarks(['m1', 'm2', 'm3']));
    await store.put('p1', sentence(1));
    await store.recordMarkKey(5, 0, 'p1');

    const statuses = await store.getSectionStatuses();
    expect(statuses.get(3)).toEqual({
      total: 2,
      recorded: 2,
      packed: true,
      pinned: false,
      active: false,
    });
    expect(statuses.get(5)).toEqual({
      total: 3,
      recorded: 1,
      packed: false,
      pinned: false,
      active: false,
    });
    expect(await store.totalCacheBytes()).toBeGreaterThan(0);
  });

  test('only downloaded sections are offered for upload, not listening cache', async () => {
    // Section 3 packed from ordinary listening (beforeEach): not synced.
    expect(await store.listPacks()).toEqual([]);

    // A download in progress already offers its pack: compaction pushes
    // before completeDownloadSections sets the pin.
    await store.beginDownloadSections([3]);
    const name = await packName();
    expect(await store.listPacks()).toEqual([{ name, size: 80 }]);

    await store.completeDownloadSections([3]);
    expect(await store.listPacks()).toEqual([{ name, size: 80 }]);

    await store.clearDownloads();
    expect(await store.listPacks()).toEqual([]);
  });

  test('the sync source surface reflects the database', async () => {
    await store.beginDownloadSections([3]);
    const name = await packName();
    expect(await store.listPacks()).toEqual([{ name, size: 80 }]);
    expect(await store.hasPack(name)).toBe(true);
    expect(await store.hasPack('nope.mp3')).toBe(false);

    const bytes = await store.readPackBytes(name);
    expect(bytes?.byteLength).toBe(80);

    // The sidecar rebuilt from rows matches the one written at compaction.
    const rebuilt = await store.buildPackSidecar(name);
    expect(rebuilt).toEqual(await readSidecar());
    expect(await store.buildPackSidecar('nope.mp3')).toBeNull();
  });

  test('a pack still describes all its sentences after an import shares one', async () => {
    const localName = await packName();
    const localSidecar = await readSidecar();

    // Another device packed section 3 with k1 and a sentence this one lacks.
    const otherDb = await NodeDatabaseService.open(':memory:');
    const otherFs = new FakePackFs();
    const other = new SqliteTTSCacheStore(otherDb, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs: otherFs,
    });
    await other.registerSectionMarks(3, toMarks(['m1', 'm9']));
    await other.put('k1', sentence(1));
    await other.recordMarkKey(3, 0, 'k1');
    await other.put('k9', sentence(9));
    await other.recordMarkKey(3, 1, 'k9');
    await other.compact();
    const otherName = (await otherFs.list()).find((n) => n.endsWith('.mp3'))!;
    const otherSidecar = JSON.parse(
      new TextDecoder().decode(otherFs.files.get(packSidecarName(otherName))!),
    ) as TTSPackSidecar;
    const otherBytes = otherFs.files.get(otherName)!.slice().buffer as ArrayBuffer;
    await otherDb.close();

    // The import repoints k1's row at the imported pack.
    expect(await store.importPack(otherBytes, otherSidecar)).toBe(true);
    expect(await store.buildPackSidecar(localName)).toEqual(localSidecar);
  });

  test('evicting a pack removes its sidecar too', async () => {
    // Shrink the budget with a new store over the same db and force eviction.
    const tight = new SqliteTTSCacheStore(db, {
      budgetBytes: 100,
      now: () => clock.t++,
      packFs,
    });
    await tight.put('k3', sentence(3, 60));
    expect(await packFs.list()).toHaveLength(0);
  });
});

// Stands in for the native tts_write_pack command: entry parts resolve
// through a handle of their own, never through the store's select().
class NativePackFs extends FakePackFs {
  writes: TTSPackPart[][] = [];
  failWrites = false;
  constructor(private readAudio: (key: string) => Promise<Uint8Array>) {
    super();
  }
  async writeParts(name: string, parts: TTSPackPart[]): Promise<number[]> {
    this.writes.push(parts);
    if (this.failWrites) throw new Error('disk full');
    const chunks: Uint8Array[] = [];
    for (const part of parts) {
      if (part.kind === 'entry') {
        chunks.push(await this.readAudio(part.key));
      } else {
        const file = this.files.get(part.pack);
        if (!file) throw new Error(`ENOENT: ${part.pack}`);
        chunks.push(file.slice(part.offset, part.offset + part.length));
      }
    }
    const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    this.files.set(name, out);
    return chunks.map((chunk) => chunk.length);
  }
}

describe('SqliteTTSCacheStore native packing', () => {
  let db: NodeDatabaseService;
  let packFs: NativePackFs;
  let store: SqliteTTSCacheStore;
  let clock: { t: number };
  let audioRowsSeenByStore: number;

  beforeEach(async () => {
    db = await NodeDatabaseService.open(':memory:');
    const select = db.select.bind(db);
    packFs = new NativePackFs(async (key) => {
      const rows = await select<DatabaseRow & { audio: unknown }>(
        'SELECT audio FROM entries WHERE key = ?',
        [key],
      );
      const audio = rows[0]?.audio;
      if (!ArrayBuffer.isView(audio)) throw new Error('not a BLOB');
      return new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength).slice();
    });
    clock = { t: 1_000 };
    store = new SqliteTTSCacheStore(db, {
      budgetBytes: 1024 * 1024,
      now: () => clock.t++,
      packFs,
    });
    audioRowsSeenByStore = 0;
    vi.spyOn(db, 'select').mockImplementation(async (query, params) => {
      const rows = await select(query, params);
      for (const row of rows as Record<string, unknown>[]) {
        if (row['audio'] != null) audioRowsSeenByStore++;
      }
      return rows as never;
    });
  });

  const cacheSection = async (section: number, keys: string[], firstByte = 1) => {
    await store.registerSectionMarks(section, toMarks(keys.map((key) => `m-${key}`)));
    for (let i = 0; i < keys.length; i++) {
      await store.put(keys[i]!, sentence(firstByte + i));
      await store.recordMarkKey(section, i, keys[i]!);
    }
  };
  const packOf = async (section: number) =>
    (await packFs.list()).find((n) => n.startsWith(`${section}-`) && n.endsWith('.mp3'))!;

  // On Android every BLOB crossed the bridge as one JSON number per byte, out
  // of the database and back into the pack file: a 124 MB chapter took about
  // three minutes to pack. Rust now builds the file from the database.
  test('packing never reads audio through the database bridge', async () => {
    await cacheSection(3, ['k1', 'k2', 'k3']);
    audioRowsSeenByStore = 0;

    expect(await store.compact()).toBe(1);

    expect(audioRowsSeenByStore).toBe(0);
    expect(packFs.writes).toHaveLength(1);
    expect(packFs.writes[0]!.map((part) => part.kind)).toEqual(['entry', 'entry', 'entry']);
    const bytes = packFs.files.get(await packOf(3))!;
    expect([bytes.length, bytes[0], bytes[40], bytes[80]]).toEqual([120, 1, 2, 3]);
    const sidecar = JSON.parse(
      new TextDecoder().decode(packFs.files.get(packSidecarName(await packOf(3)))!),
    ) as TTSPackSidecar;
    expect(sidecar.entries.map((e) => [e.key, e.offset, e.length])).toEqual([
      ['k1', 0, 40],
      ['k2', 40, 40],
      ['k3', 80, 40],
    ]);
    expect(new Uint8Array((await store.get('k2'))!.audio)[0]).toBe(2);
  });

  test('every part of a sentence a tag splits is written, in reading order (#9176)', async () => {
    await store.registerSectionMarks(3, toMarks(['m1', 'm2']));
    await store.put('yes', sentence(1));
    await store.put('said', sentence(2));
    await store.recordMarkKey(3, 0, 'said', ['yes']);
    await store.put('next', sentence(3));
    await store.recordMarkKey(3, 1, 'next');

    expect(await store.compact()).toBe(1);

    expect(packFs.writes[0]).toEqual([
      { kind: 'entry', key: 'yes' },
      { kind: 'entry', key: 'said' },
      { kind: 'entry', key: 'next' },
    ]);
  });

  test('a sentence already in another pack is copied from that pack', async () => {
    await cacheSection(4, ['k1', 'k2']);
    expect(await store.compact()).toBe(1);
    await store.registerSectionMarks(5, toMarks(['mB1', 'mB2']));
    await store.put('k3', sentence(9));
    await store.recordMarkKey(5, 0, 'k1');
    await store.recordMarkKey(5, 1, 'k3');
    audioRowsSeenByStore = 0;

    expect(await store.compact()).toBe(1);

    expect(audioRowsSeenByStore).toBe(0);
    expect(packFs.writes[1]![0]).toEqual({
      kind: 'range',
      pack: await packOf(4),
      offset: 0,
      length: 40,
    });
    const bytes = packFs.files.get(await packOf(5))!;
    expect([bytes.length, bytes[0], bytes[40]]).toEqual([80, 1, 9]);
    expect(new Uint8Array((await store.get('k3'))!.audio)[0]).toBe(9);
  });

  // Main's JS path repairs a borrowed sentence whose pack is gone (moves it to
  // a surviving pack); the native write would otherwise fail on every run.
  test('a missing source pack is repaired and the section still packs', async () => {
    await cacheSection(4, ['k1', 'k2']);
    expect(await store.compact()).toBe(1);
    await store.registerSectionMarks(6, toMarks(['mC1', 'mC2']));
    await store.put('k4', sentence(7));
    await store.recordMarkKey(6, 0, 'k1');
    await store.recordMarkKey(6, 1, 'k4');
    expect(await store.compact()).toBe(1);
    await store.registerSectionMarks(5, toMarks(['mB1', 'mB2']));
    await store.put('k3', sentence(9));
    await store.recordMarkKey(5, 0, 'k1');
    await store.recordMarkKey(5, 1, 'k3');
    // k1 now points at section 6's pack (the last to pack it); its file goes.
    packFs.files.delete(await packOf(6));

    expect(await store.compact()).toBe(1);

    const bytes = packFs.files.get(await packOf(5))!;
    expect([bytes.length, bytes[0], bytes[40]]).toEqual([80, 1, 9]);
    expect(new Uint8Array((await store.get('k1'))!.audio)[0]).toBe(1);
  });

  // Repairing the first borrowed sentence moves both to the surviving pack;
  // the second must not be read through the reference captured before that.
  test('two sentences borrowed from one missing pack both survive the repair', async () => {
    await cacheSection(4, ['k1', 'k2']);
    expect(await store.compact()).toBe(1);
    await store.registerSectionMarks(6, toMarks(['mC1', 'mC2', 'mC3']));
    await store.put('k4', sentence(7));
    await store.recordMarkKey(6, 0, 'k1');
    await store.recordMarkKey(6, 1, 'k2');
    await store.recordMarkKey(6, 2, 'k4');
    expect(await store.compact()).toBe(1);
    await store.registerSectionMarks(5, toMarks(['mB1', 'mB2', 'mB3']));
    await store.put('k3', sentence(9));
    await store.recordMarkKey(5, 0, 'k1');
    await store.recordMarkKey(5, 1, 'k2');
    await store.recordMarkKey(5, 2, 'k3');
    // k1 and k2 point at section 6's pack (the last to pack them); it goes.
    packFs.files.delete(await packOf(6));

    expect(await store.compact()).toBe(1);

    const bytes = packFs.files.get(await packOf(5))!;
    expect([bytes.length, bytes[0], bytes[40], bytes[80]]).toEqual([120, 1, 2, 9]);
    expect(new Uint8Array((await store.get('k2'))!.audio)[0]).toBe(2);
  });

  test('a failed native write leaves the section loose and packable later', async () => {
    await cacheSection(3, ['k1', 'k2']);
    packFs.failWrites = true;
    expect(await store.compact()).toBe(0);
    expect(await packFs.list()).toEqual([]);
    expect(new Uint8Array((await store.get('k1'))!.audio)[0]).toBe(1);

    packFs.failWrites = false;
    expect(await store.compact()).toBe(1);
  });
});

// "*Yes*, she said." is spoken in two parts, each with its own audio, under
// one manifest sentence: the parts before its last are recorded with it.
describe('SqliteTTSCacheStore and a sentence a tag splits (#9176)', () => {
  let db: NodeDatabaseService;
  let packFs: FakePackFs;
  let store: SqliteTTSCacheStore;
  let clock: { t: number };

  const storeOver = (budgetBytes: number) =>
    new SqliteTTSCacheStore(db, { budgetBytes, now: () => clock.t++, packFs });

  beforeEach(async () => {
    db = await NodeDatabaseService.open(':memory:');
    packFs = new FakePackFs();
    clock = { t: 1_000 };
    store = storeOver(1024 * 1024);
  });

  // Section 1: a split sentence (parts 'yes' and 'said') then 'next'.
  const cacheSplitSection = async (target = store) => {
    await target.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await target.put('yes', sentence(1));
    await target.put('said', sentence(2));
    await target.recordMarkKey(1, 0, 'said', ['yes']);
    await target.put('next', sentence(3));
    await target.recordMarkKey(1, 1, 'next');
  };
  const packNames = async () => (await packFs.list()).filter((n) => n.endsWith('.mp3'));

  test('a pack holds every part, in reading order, and plays them on another device', async () => {
    await cacheSplitSection();
    expect(await store.compact()).toBe(1);

    const [pack] = await packNames();
    const bytes = packFs.files.get(pack!)!;
    expect([bytes.length, bytes[0], bytes[40], bytes[80]]).toEqual([120, 1, 2, 3]);
    const sidecar = (await packFs.readSidecar(packSidecarName(pack!)))!;
    expect(sidecar.entries.map((entry) => [entry.key, entry.offset])).toEqual([
      ['yes', 0],
      ['said', 40],
      ['next', 80],
    ]);

    const other = new SqliteTTSCacheStore(await NodeDatabaseService.open(':memory:'), {
      budgetBytes: 1024 * 1024,
      packFs: new FakePackFs(),
    });
    expect(await other.importPack(bytes.slice().buffer as ArrayBuffer, sidecar)).toBe(true);
    expect(new Uint8Array((await other.get('yes'))!.audio)[0]).toBe(1);
  });

  test('a section packs only once every part is stored', async () => {
    await store.registerSectionMarks(1, toMarks(['m1']));
    await store.put('said', sentence(2));
    await store.recordMarkKey(1, 0, 'said', ['yes']);
    expect(await store.compact()).toBe(0);

    await store.put('yes', sentence(1));
    expect(await store.compact()).toBe(1);
  });

  test('a chapter being downloaded keeps every part through eviction', async () => {
    const tight = storeOver(100);
    await tight.beginDownloadSections([1]);
    await cacheSplitSection(tight);

    await tight.put('warm', sentence(9));

    expect(await tight.get('yes')).not.toBeNull();
    expect(await tight.get('said')).not.toBeNull();
  });

  test('a part another pack took over stays readable when that pack is evicted', async () => {
    await store.beginDownloadSections([1]);
    await cacheSplitSection();
    expect(await store.compact()).toBe(1);
    await store.completeDownloadSections([1]);
    // Listening packs 'yes' again in section 2, which takes its entry over.
    await store.registerSectionMarks(2, toMarks(['n1', 'n2']));
    await store.recordMarkKey(2, 0, 'yes');
    await store.put('other', sentence(4));
    await store.recordMarkKey(2, 1, 'other');
    expect(await store.compact()).toBe(1);

    await storeOver(150).put('oversize', sentence(9, 40));

    expect(await packNames()).toHaveLength(1);
    expect(await store.get('other')).toBeNull();
    const yes = await store.get('yes');
    expect(yes).not.toBeNull();
    expect(new Uint8Array(yes!.audio)[0]).toBe(1);
  });

  test('a renumbered section keeps every part with its sentence', async () => {
    await store.registerSectionMarks(1, toMarks(['****', 'm1', 'm2']));
    await store.put('yes', sentence(1));
    await store.put('said', sentence(2));
    await store.recordMarkKey(1, 1, 'said', ['yes']);
    await store.put('next', sentence(3));
    await store.recordMarkKey(1, 2, 'next');

    // The separator is no longer listed: each sentence moves up one.
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    expect(await store.compact()).toBe(1);

    const sidecar = (await packFs.readSidecar(packSidecarName((await packNames())[0]!)))!;
    expect(sidecar.entries.map((entry) => entry.key)).toEqual(['yes', 'said', 'next']);
  });

  test('a sentence recorded again in one part packs without its old parts', async () => {
    await cacheSplitSection();
    await store.put('whole', sentence(5));
    await store.recordMarkKey(1, 0, 'whole');
    expect(await store.compact()).toBe(1);

    const sidecar = (await packFs.readSidecar(packSidecarName((await packNames())[0]!)))!;
    expect(sidecar.entries.map((entry) => entry.key)).toEqual(['whole', 'next']);
  });

  test("a pack built before a sentence's earlier parts were recorded is built again with them", async () => {
    // A downloaded chapter, recorded and packed before earlier parts were
    // recorded: the last part only.
    await store.beginDownloadSections([1]);
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await store.put('said', sentence(2));
    await store.recordMarkKey(1, 0, 'said');
    await store.put('next', sentence(3));
    await store.recordMarkKey(1, 1, 'next');
    expect(await store.compact()).toBe(1);

    await store.put('yes', sentence(1));
    await store.recordMarkKey(1, 0, 'said', ['yes']);
    // Until the new pack exists, the chapter keeps the one it has.
    await storeOver(100).put('other', sentence(9, 10));
    const said = await store.get('said');
    expect(said).not.toBeNull();
    expect(new Uint8Array(said!.audio)[0]).toBe(2);
    expect(await store.compact()).toBe(1);

    const sidecars = await Promise.all(
      (await packNames()).map((name) => packFs.readSidecar(packSidecarName(name))),
    );
    expect(sidecars.map((sidecar) => sidecar!.entries.map((entry) => entry.key))).toContainEqual([
      'yes',
      'said',
      'next',
    ]);
    expect((await store.getSectionStatuses()).get(1)?.packed).toBe(true);
    // The pack it replaces is no longer the chapter's, so it isn't kept.
    const tight = storeOver(130);
    await tight.put('other', sentence(9, 10));
    const [kept] = await packNames();
    const keptSidecar = (await packFs.readSidecar(packSidecarName(kept!)))!;
    expect(keptSidecar.entries.map((entry) => entry.key)).toEqual(['yes', 'said', 'next']);
  });

  test('a synced pack with every part replaces one built without them', async () => {
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await store.put('said', sentence(2));
    await store.recordMarkKey(1, 0, 'said');
    await store.put('next', sentence(3));
    await store.recordMarkKey(1, 1, 'next');
    expect(await store.compact()).toBe(1);
    // Another device packed the chapter with every part.
    const otherFs = new FakePackFs();
    const other = new SqliteTTSCacheStore(await NodeDatabaseService.open(':memory:'), {
      budgetBytes: 1024 * 1024,
      packFs: otherFs,
    });
    await cacheSplitSection(other);
    expect(await other.compact()).toBe(1);
    const [synced] = (await otherFs.list()).filter((name) => name.endsWith('.mp3'));
    const sidecar = (await otherFs.readSidecar(packSidecarName(synced!)))!;
    await store.importPack(otherFs.files.get(synced!)!.slice().buffer as ArrayBuffer, sidecar);

    await store.recordMarkKey(1, 0, 'said', ['yes']);

    expect(await store.compact()).toBe(0);
    const packs = await db.select<{ fingerprint: string }>(
      'SELECT fingerprint FROM packs ORDER BY id',
    );
    expect(packs.map((pack) => pack.fingerprint.split('-')[0])).toEqual(['replaced', 'imported']);
  });

  test('a part recorded while the pack is written is packed next time', async () => {
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await store.put('said', sentence(2));
    await store.recordMarkKey(1, 0, 'said');
    await store.put('next', sentence(3));
    await store.recordMarkKey(1, 1, 'next');
    const write = packFs.write.bind(packFs);
    let recorded = false;
    packFs.write = async (name, data) => {
      if (!recorded) {
        recorded = true;
        await store.put('yes', sentence(1));
        await store.recordMarkKey(1, 0, 'said', ['yes']);
      }
      await write(name, data);
    };
    expect(await store.compact()).toBe(1);

    expect(await store.compact()).toBe(1);

    const sidecars = await Promise.all(
      (await packNames()).map((name) => packFs.readSidecar(packSidecarName(name))),
    );
    expect(sidecars.map((sidecar) => sidecar!.entries.map((entry) => entry.key))).toContainEqual([
      'yes',
      'said',
      'next',
    ]);
  });

  test('a pack marked outdated is current again once the keys are its own again', async () => {
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await store.put('said', sentence(2));
    await store.recordMarkKey(1, 0, 'said');
    await store.put('next', sentence(3));
    await store.recordMarkKey(1, 1, 'next');
    expect(await store.compact()).toBe(1);
    await store.put('yes', sentence(1));
    await store.recordMarkKey(1, 0, 'said', ['yes']);
    // Recorded again in its last part only: the keys are the pack's again.
    await store.recordMarkKey(1, 0, 'said');

    expect(await store.compact()).toBe(0);

    const packs = await db.select<{ outdated: number }>('SELECT outdated FROM packs');
    expect(packs.map((pack) => pack.outdated)).toEqual([0]);
  });

  test('a manifest registered again while its pack is written keeps the pack that holds it', async () => {
    await cacheSplitSection();
    expect(await store.compact()).toBe(1);
    await store.registerSectionMarks(1, toMarks(['m1', 'm2', 'm3']));
    await store.put('more', sentence(4));
    await store.recordMarkKey(1, 2, 'more');
    const write = packFs.write.bind(packFs);
    let registered = false;
    packFs.write = async (name, data) => {
      if (!registered) {
        registered = true;
        await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
      }
      await write(name, data);
    };

    expect(await store.compact()).toBe(1);

    expect((await store.getSectionStatuses()).get(1)?.packed).toBe(true);
  });

  test('a sentence registered while its section is packed leaves it unpacked until recorded', async () => {
    await cacheSplitSection();
    const write = packFs.write.bind(packFs);
    let registered = false;
    packFs.write = async (name, data) => {
      if (!registered) {
        registered = true;
        await store.registerSectionMarks(1, toMarks(['m1', 'm2', 'm3']));
      }
      await write(name, data);
    };
    expect(await store.compact()).toBe(1);
    expect((await store.getSectionStatuses()).get(1)?.packed).toBe(false);

    await store.put('more', sentence(4));
    await store.recordMarkKey(1, 2, 'more');

    expect(await store.compact()).toBe(1);
    expect((await store.getSectionStatuses()).get(1)?.packed).toBe(true);
  });

  test('a part recorded without its audio while the pack is written is packed once stored', async () => {
    await store.registerSectionMarks(1, toMarks(['m1', 'm2']));
    await store.put('said', sentence(2));
    await store.recordMarkKey(1, 0, 'said');
    await store.put('next', sentence(3));
    await store.recordMarkKey(1, 1, 'next');
    const write = packFs.write.bind(packFs);
    let recorded = false;
    packFs.write = async (name, data) => {
      if (!recorded) {
        recorded = true;
        await store.recordMarkKey(1, 0, 'said', ['yes']);
      }
      await write(name, data);
    };
    expect(await store.compact()).toBe(1);

    await store.put('yes', sentence(1));
    await store.recordMarkKey(1, 0, 'said', ['yes']);

    expect(await store.compact()).toBe(1);
  });

  test('recording the same parts again builds no new pack', async () => {
    await cacheSplitSection();
    expect(await store.compact()).toBe(1);

    await store.recordMarkKey(1, 0, 'said', ['yes']);

    expect(await store.compact()).toBe(0);
    expect(await packNames()).toHaveLength(1);
  });

  test('Clear downloads removes every part of a chapter still downloading', async () => {
    await store.beginDownloadSections([1]);
    await cacheSplitSection();

    await store.clearDownloads();

    expect(await store.get('yes')).toBeNull();
    expect(await store.get('said')).toBeNull();
  });
});
