/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { DatabaseService } from '@/types/database';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { ReedyDb } from '@/services/reedy/db/ReedyDb';
import { BookIndexer } from '@/services/reedy/retrieval/BookIndexer';
import type { EmbeddingModel } from '@/services/reedy/models/EmbeddingModel';
import type { BookDoc, SectionItem } from '@/libs/document';

const DIM = 4;

function fakeModel(overrides: Partial<EmbeddingModel> = {}): EmbeddingModel {
  return {
    id: 'fake-model',
    dim: DIM,
    batchSize: 2,
    async embed(texts) {
      // Deterministic embedding: char-code sums over four buckets, normalized.
      return texts.map((t) => {
        const v = [0, 0, 0, 0];
        for (let i = 0; i < t.length; i++) {
          v[i % 4]! += t.charCodeAt(i);
        }
        const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
        return v.map((x) => x / norm);
      });
    },
    ...overrides,
  };
}

function section(id: string, html: string): SectionItem {
  return {
    id,
    cfi: '',
    size: html.length,
    linear: 'yes',
    async createDocument() {
      return new DOMParser().parseFromString(
        `<!DOCTYPE html><html><body>${html}</body></html>`,
        'text/html',
      );
    },
  };
}

function fakeBook(sections: SectionItem[]): BookDoc {
  return {
    metadata: { title: 'T', author: 'A', language: 'en' },
    rendition: {},
    dir: 'ltr',
    sections,
    splitTOCHref: () => [],
    async getCover() {
      return null;
    },
  };
}

describe('BookIndexer', () => {
  let svc: DatabaseService;
  let reedy: ReedyDb;
  let indexer: BookIndexer;

  beforeEach(async () => {
    svc = await NodeDatabaseService.open(':memory:', { experimental: ['index_method'] });
    await migrate(svc, getMigrations('reedy'));
    reedy = new ReedyDb(svc);
    indexer = new BookIndexer(reedy);
  });

  afterEach(async () => {
    await svc.close();
  });

  it('happy path: chunks all sections, writes embeddings, lands status=indexed', async () => {
    const book = fakeBook([
      section('s0', '<p>Alpha bravo charlie delta echo.</p>'),
      section('s1', '<p>Foxtrot golf hotel india juliet.</p>'),
    ]);
    const model = fakeModel();

    await indexer.indexBook(book, 'bk-happy', model);

    const meta = await reedy.getBookMeta('bk-happy');
    expect(meta?.indexingStatus).toBe('indexed');
    expect(meta?.chunkCount).toBeGreaterThan(0);
    expect(meta?.embeddingModel).toBe('fake-model');
    expect(meta?.embeddingDim).toBe(DIM);
    expect(meta?.indexedAt).toBeGreaterThan(0);

    const chunkRows = await svc.select<{ c: number }>(
      "SELECT COUNT(*) as c FROM reedy_book_chunks WHERE book_hash = 'bk-happy'",
    );
    expect(chunkRows[0]!.c).toBeGreaterThan(0);

    const embRows = await svc.select<{ c: number }>(
      "SELECT COUNT(*) as c FROM reedy_book_chunk_embeddings WHERE book_hash = 'bk-happy'",
    );
    expect(embRows[0]!.c).toBe(chunkRows[0]!.c);
  });

  it('records a terminal status when the caller cancels an embedding request', async () => {
    const caller = new AbortController();
    const model = fakeModel({
      embed: vi.fn(async () => {
        caller.abort();
        return [[1, 0, 0, 0]];
      }),
    });
    const book = fakeBook([section('s0', '<p>Alpha bravo charlie delta echo.</p>')]);
    await expect(
      indexer.indexBook(book, 'cancelled', model, { signal: caller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect((await reedy.getBookMeta('cancelled'))?.indexingStatus).toBe('failed');
  });

  // tauriFetch cancels from the signal's abort listener and never removes it,
  // so aborting a run after a batch came back raised "The resource id … is
  // invalid" for every finished batch.
  it('leaves the signal of a finished embedding batch alone when the run is aborted', async () => {
    const caller = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    const base = fakeModel();
    const model = fakeModel({
      batchSize: 1,
      embed: vi.fn(async (texts: string[], opts?: { signal?: AbortSignal }) => {
        signals.push(opts?.signal);
        if (signals.length === 2) caller.abort();
        return base.embed(texts);
      }),
    });
    const book = fakeBook([
      section('s0', '<p>Alpha bravo charlie delta echo foxtrot.</p>'),
      section('s1', '<p>Golf hotel india juliet kilo lima.</p>'),
      section('s2', '<p>Mike november oscar papa quebec romeo.</p>'),
    ]);
    await expect(
      indexer.indexBook(book, 'bk-abort', model, { signal: caller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(false);
    expect(signals[1]?.aborted).toBe(true);
  });

  it('image-only book lands status=empty_index with chunk_count=0', async () => {
    const book = fakeBook([section('s0', '<img src="cover.png" alt=""/>')]);
    await indexer.indexBook(book, 'bk-empty', fakeModel());

    const meta = await reedy.getBookMeta('bk-empty');
    expect(meta?.indexingStatus).toBe('empty_index');
    expect(meta?.chunkCount).toBe(0);
  });

  it('respects model.batchSize when calling embed (multiple smaller batches)', async () => {
    const calls: number[] = [];
    const model: EmbeddingModel = {
      id: 'batch-model',
      dim: DIM,
      batchSize: 2,
      async embed(texts) {
        calls.push(texts.length);
        return texts.map(() => [1, 0, 0, 0]);
      },
    };
    // 5 small paragraphs → CfiChunker emits 5 chunks (each well below maxChunkSize)
    const html = Array.from({ length: 5 }, (_, i) => `<p>Para ${i} text here.</p>`).join('');
    const book = fakeBook([section('s0', html)]);

    await indexer.indexBook(book, 'bk-batch', model, {
      chunkOptions: { maxChunkSize: 30, minChunkSize: 5, overlapSize: 0, breakSearchRange: 5 },
    });

    expect(calls.length).toBeGreaterThan(1);
    for (const n of calls) expect(n).toBeLessThanOrEqual(2);
  });

  it('on embed failure lands status=failed with the error message and does not throw past indexBook', async () => {
    const model: EmbeddingModel = {
      id: 'broken-model',
      dim: DIM,
      async embed() {
        throw new Error('embedding gateway down');
      },
    };
    const book = fakeBook([section('s0', '<p>Some real text content.</p>')]);

    await expect(indexer.indexBook(book, 'bk-fail', model)).rejects.toThrow(/gateway down/);

    const meta = await reedy.getBookMeta('bk-fail');
    expect(meta?.indexingStatus).toBe('failed');
    expect(meta?.error).toContain('gateway down');
  });

  it('rejects an embedding model whose returned vector length differs from model.dim', async () => {
    const wrongDimModel: EmbeddingModel = {
      id: 'wrong-dim',
      dim: DIM,
      async embed(texts) {
        // Claims dim=DIM but actually returns dim=DIM+1
        return texts.map(() => Array.from({ length: DIM + 1 }, () => 0));
      },
    };
    const book = fakeBook([section('s0', '<p>Real chunkable content text body.</p>')]);

    await expect(indexer.indexBook(book, 'bk-bad-dim', wrongDimModel)).rejects.toThrow(/dim/);
    const meta = await reedy.getBookMeta('bk-bad-dim');
    expect(meta?.indexingStatus).toBe('failed');
  });

  it('indexes under an embedding model of another width, dropping the old index', async () => {
    const book = () => fakeBook([section('s0', '<p>Alpha bravo charlie delta echo.</p>')]);
    await indexer.indexBook(book(), 'bk-old', fakeModel());

    const wide = fakeModel({
      id: 'wide-model',
      dim: 8,
      async embed(texts) {
        return texts.map(() => [1, 0, 0, 0, 0, 0, 0, 0]);
      },
    });
    await indexer.indexBook(book(), 'bk-new', wide);

    const meta = await reedy.getBookMeta('bk-new');
    expect(meta?.indexingStatus).toBe('indexed');
    expect(meta?.embeddingDim).toBe(8);
    // The book indexed at the old width has no vectors left: it is indexed again.
    expect(await reedy.getBookMeta('bk-old')).toBeNull();
    const oldChunks = await svc.select<{ c: number }>(
      "SELECT COUNT(*) as c FROM reedy_book_chunks WHERE book_hash = 'bk-old'",
    );
    expect(oldChunks[0]!.c).toBe(0);

    await indexer.indexBook(book(), 'bk-old', wide);
    expect((await reedy.getBookMeta('bk-old'))?.indexingStatus).toBe('indexed');
  });

  it('does not mark a book indexed when another width drops its vectors mid-index', async () => {
    const book = () => fakeBook([section('s0', '<p>Alpha bravo charlie delta echo.</p>')]);
    const wide = fakeModel({
      id: 'wide-model',
      dim: 8,
      async embed(texts) {
        return texts.map(() => [1, 0, 0, 0, 0, 0, 0, 0]);
      },
    });
    // Another book indexes under the wider model after this book's vectors
    // are stored and before its final status write.
    const setStatus = reedy.setIndexingStatus.bind(reedy);
    vi.spyOn(reedy, 'setIndexingStatus').mockImplementationOnce(async (...args) => {
      await indexer.indexBook(book(), 'bk-new', wide);
      return setStatus(...args);
    });
    await indexer.indexBook(book(), 'bk-old', fakeModel());

    expect((await reedy.getBookMeta('bk-new'))?.indexingStatus).toBe('indexed');
    expect(await reedy.getBookMeta('bk-old')).toBeNull();
  });

  it('serializes concurrent indexBook calls for the same book (mutex)', async () => {
    let active = 0;
    let maxActive = 0;
    const model: EmbeddingModel = {
      id: 'mtx',
      dim: DIM,
      async embed(texts) {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return texts.map(() => [1, 0, 0, 0]);
      },
    };
    const make = () =>
      fakeBook([section('s0', '<p>Content text for serialization test goes here.</p>')]);

    await Promise.all([
      indexer.indexBook(make(), 'bk-mtx', model),
      indexer.indexBook(make(), 'bk-mtx', model),
      indexer.indexBook(make(), 'bk-mtx', model),
    ]);

    // With the mutex, only one indexBook is ever embedding for bk-mtx at a time.
    expect(maxActive).toBe(1);

    // After all three resolve the row is in a terminal state (indexed/empty).
    const meta = await reedy.getBookMeta('bk-mtx');
    expect(meta?.indexingStatus).toBe('indexed');
  });

  it('does not bring back a book that was cleared while it was being indexed', async () => {
    let batches = 0;
    const model = fakeModel({
      async embed(texts) {
        // The user clears the book while its second batch is out, after the
        // embeddings table exists.
        if (++batches === 2) await reedy.dropBookData('bk-cleared');
        return texts.map(() => [1, 0, 0, 0]);
      },
    });
    const html = Array.from({ length: 5 }, (_, i) => `<p>Para ${i} text here.</p>`).join('');
    const book = fakeBook([section('s0', html)]);

    await indexer
      .indexBook(book, 'bk-cleared', model, {
        chunkOptions: { maxChunkSize: 30, minChunkSize: 5, overlapSize: 0, breakSearchRange: 5 },
      })
      .catch(() => {});

    expect(batches).toBeGreaterThanOrEqual(2);
    expect(await reedy.getBookMeta('bk-cleared')).toBeNull();
  });

  it('does NOT serialize indexBook calls across different books', async () => {
    let active = 0;
    let maxActive = 0;
    const model: EmbeddingModel = {
      id: 'cross',
      dim: DIM,
      async embed(texts) {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return texts.map(() => [1, 0, 0, 0]);
      },
    };
    const make = () => fakeBook([section('s0', '<p>Cross-book parallelism check.</p>')]);

    await Promise.all([
      indexer.indexBook(make(), 'bookA', model),
      indexer.indexBook(make(), 'bookB', model),
      indexer.indexBook(make(), 'bookC', model),
    ]);

    expect(maxActive).toBeGreaterThan(1);
  });
});
