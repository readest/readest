import { expect, test, vi } from 'vitest';
import { embedMany } from 'ai';
import { aiStore } from '@/services/ai/storage/aiStore';
import { indexBook } from '@/services/ai/ragService';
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
