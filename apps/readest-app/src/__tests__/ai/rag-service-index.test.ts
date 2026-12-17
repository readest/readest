import { beforeEach, expect, test, vi } from 'vitest';
import { aiStore } from '@/services/ai/storage/aiStore';
import { indexBook } from '@/services/ai/ragService';
import type { AISettings } from '@/services/ai/types';

const aiStoreMock = vi.hoisted(() => ({
  isIndexed: vi.fn(),
  saveChunks: vi.fn(),
  saveBM25Index: vi.fn(),
  saveMeta: vi.fn(),
}));
const embeddingModelMock = vi.hoisted(() => ({
  prepare: vi.fn(),
  embed: vi.fn(),
}));
const createLocalEmbeddingModelMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/ai/storage/aiStore', () => ({ aiStore: aiStoreMock }));
vi.mock('@/services/ai/rag/LocalEmbeddingModel', () => ({
  createLocalEmbeddingModel: createLocalEmbeddingModelMock,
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
  aiStoreMock.isIndexed.mockResolvedValue(false);
  aiStoreMock.saveChunks.mockResolvedValue(undefined);
  aiStoreMock.saveBM25Index.mockResolvedValue(undefined);
  aiStoreMock.saveMeta.mockResolvedValue(undefined);
  embeddingModelMock.prepare.mockResolvedValue(undefined);
  embeddingModelMock.embed.mockResolvedValue([[1, 0]]);
  createLocalEmbeddingModelMock.mockReturnValue({
    id: 'fake-local-embedding',
    dim: 2,
    batchSize: 16,
    prepare: embeddingModelMock.prepare,
    embed: embeddingModelMock.embed,
  });
});

test('stops writing the index when the run is aborted after embedding', async () => {
  const caller = new AbortController();
  vi.mocked(aiStore.saveChunks).mockImplementationOnce(async () => caller.abort());

  await expect(
    indexBook(bookDoc, 'legacy-book', settings, undefined, caller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(aiStore.saveBM25Index).not.toHaveBeenCalled();
});

// The local embedding engine can stop on an abort with a plain Error, which
// the retry backed off from while the purge waited.
test('stops without a retry backoff when the run is aborted mid-request', async () => {
  vi.useFakeTimers();
  try {
    const caller = new AbortController();
    vi.mocked(embeddingModelMock.embed).mockImplementationOnce(async () => {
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
