// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from 'vitest';
import { embed, embedMany } from 'ai';
import { aiStore } from '@/services/ai/storage/aiStore';
import { hybridSearch, indexBook } from '@/services/ai/ragService';
import { AI_RETRY_CONFIGS, AI_TIMEOUTS } from '@/services/ai/utils/retry';
import type { AISettings } from '@/services/ai/types';

vi.mock('ai', () => ({ embed: vi.fn(), embedMany: vi.fn() }));
vi.mock('@/services/ai/providers', () => ({
  getAIProvider: () => ({ getEmbeddingModel: () => ({}) }),
}));
vi.mock('@/services/ai/storage/aiStore', () => ({
  aiStore: {
    isIndexed: vi.fn(async () => false),
    saveChunks: vi.fn(async () => {}),
    saveBM25Index: vi.fn(async () => {}),
    saveMeta: vi.fn(async () => {}),
    hybridSearch: vi.fn(async () => []),
  },
}));

const text = 'The quick brown fox jumps over the lazy dog. '.repeat(5);
const bookDoc = {
  sections: [
    {
      id: 's0',
      size: text.length,
      linear: 'yes',
      createDocument: async () =>
        new DOMParser().parseFromString(`<body><p>${text}</p></body>`, 'text/html'),
    },
  ],
};
const settings = { provider: 'ollama', ollamaEmbeddingModel: 'nomic-embed-text' } as AISettings;

beforeEach(() => {
  vi.clearAllMocks();
});

// tauriFetch cancels from the signal's abort listener and never removes it,
// so aborting a run after its embedding request came back raised "The
// resource id … is invalid".
test('leaves the signal of a finished embedding request alone when the run is aborted', async () => {
  const caller = new AbortController();
  vi.mocked(embedMany).mockImplementation(
    async ({ values }) => ({ embeddings: values.map(() => [1, 0]) }) as never,
  );
  vi.mocked(aiStore.saveChunks).mockImplementationOnce(async () => caller.abort());

  await expect(
    indexBook(bookDoc, 'legacy-book', settings, undefined, caller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(aiStore.saveBM25Index).not.toHaveBeenCalled();
  const { abortSignal } = vi.mocked(embedMany).mock.calls[0]![0];
  expect(abortSignal?.aborted).toBe(false);
});

// ai-sdk-ollama stops on an abort with a plain Error, which the retry backed
// off from for 2 s while the purge waited.
test('stops without a retry backoff when the run is aborted mid-request', async () => {
  vi.useFakeTimers();
  try {
    const caller = new AbortController();
    vi.mocked(embedMany).mockImplementationOnce(async () => {
      caller.abort();
      throw new Error('Embedding generation aborted');
    });
    const settled = vi.fn();
    indexBook(bookDoc, 'legacy-book-2', settings, undefined, caller.signal).catch(settled);
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('aborts a timed-out batch before retrying with a fresh signal', async () => {
  vi.useFakeTimers();
  try {
    const batches = vi.mocked(embedMany);
    batches.mockImplementationOnce(
      ({ abortSignal }) =>
        new Promise((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason));
        }),
    );
    batches.mockImplementationOnce(
      async ({ values }) => ({ embeddings: values.map(() => [1, 0]) }) as never,
    );

    const indexed = indexBook(bookDoc, 'slow-book', settings);
    await vi.advanceTimersByTimeAsync(AI_TIMEOUTS.EMBEDDING_BATCH);
    expect(batches).toHaveBeenCalledTimes(1);
    expect(batches.mock.calls[0]![0].abortSignal?.aborted).toBe(true);

    await vi.advanceTimersByTimeAsync(AI_RETRY_CONFIGS.EMBEDDING.baseDelayMs);
    await indexed;
    expect(batches).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(AI_TIMEOUTS.EMBEDDING_BATCH);
    expect(batches.mock.calls[1]![0].abortSignal?.aborted).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test('retries only the timed-out batch and keeps earlier embeddings in order', async () => {
  vi.useFakeTimers();
  const batches = vi.mocked(embedMany);
  try {
    const book = { sections: Array.from({ length: 17 }, () => bookDoc.sections[0]!) };
    const firstBatchMs = AI_TIMEOUTS.EMBEDDING_BATCH / 2;
    const progress = vi.fn();
    batches.mockImplementation(async ({ values, abortSignal }) => {
      if (batches.mock.calls.length === 1) {
        await new Promise((resolve) => setTimeout(resolve, firstBatchMs));
      } else if (batches.mock.calls.length === 2) {
        return new Promise<never>((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason));
        });
      }
      return { embeddings: values.map((_, i) => [values.length, i]) } as never;
    });

    const indexed = indexBook(book, 'long-book', { ...settings, provider: 'openrouter' }, progress);
    await vi.advanceTimersByTimeAsync(AI_TIMEOUTS.EMBEDDING_BATCH);
    expect(batches.mock.calls.map(([call]) => call.abortSignal?.aborted)).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(firstBatchMs);
    expect(batches.mock.calls.map(([call]) => call.abortSignal?.aborted)).toEqual([false, true]);
    expect(aiStore.saveChunks).not.toHaveBeenCalled();
    expect(progress).toHaveBeenCalledWith({ phase: 'embedding', current: 16, total: 17 });

    await vi.advanceTimersByTimeAsync(AI_RETRY_CONFIGS.EMBEDDING.baseDelayMs);
    await indexed;
    expect(batches.mock.calls.map(([call]) => call.values.length)).toEqual([16, 1, 1]);
    expect(batches.mock.calls[2]![0].abortSignal?.aborted).toBe(false);
    const [chunks] = vi.mocked(aiStore.saveChunks).mock.calls[0]!;
    expect(chunks[15]!.embedding).toEqual([16, 15]);
    expect(chunks[16]!.embedding).toEqual([1, 0]);
  } finally {
    batches.mockReset();
    vi.useRealTimers();
  }
});

test('cancelling an Ollama run aborts only the active input and saves no partial index', async () => {
  const caller = new AbortController();
  const batches = vi.mocked(embedMany);
  batches.mockImplementationOnce(
    async ({ values }) => ({ embeddings: values.map(() => [1]) }) as never,
  );
  batches.mockImplementationOnce(async ({ abortSignal }) => {
    caller.abort();
    throw abortSignal?.reason;
  });
  const book = { sections: Array.from({ length: 3 }, () => bookDoc.sections[0]!) };
  await expect(
    indexBook(book, 'cancel-book', settings, undefined, caller.signal),
  ).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(batches.mock.calls.map(([call]) => call.abortSignal?.aborted)).toEqual([false, true]);
  expect(aiStore.saveChunks).not.toHaveBeenCalled();
});

test('aborts every timed-out query embedding before falling back to BM25', async () => {
  vi.useFakeTimers();
  try {
    // Even a provider that ignores cancellation must not hold up the fallback.
    const queries = vi.mocked(embed).mockImplementation(() => new Promise(() => {}));
    const results = hybridSearch('slow-book', 'fox', settings);
    await vi.runAllTimersAsync();
    await results;
    expect(queries).toHaveBeenCalledTimes(1 + AI_RETRY_CONFIGS.EMBEDDING.maxRetries);
    for (const [{ abortSignal }] of queries.mock.calls) {
      expect(abortSignal?.aborted).toBe(true);
    }
    expect(aiStore.hybridSearch).toHaveBeenCalledWith('slow-book', null, 'fox', 10, undefined);
  } finally {
    vi.mocked(embed).mockReset();
    vi.useRealTimers();
  }
});
