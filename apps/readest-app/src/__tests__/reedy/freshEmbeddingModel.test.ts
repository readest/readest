/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockEmbeddingModelV3 } from 'ai/test';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { ReedyDb } from '@/services/reedy/db/ReedyDb';
import { BookIndexer } from '@/services/reedy/retrieval/BookIndexer';
import { BookRetriever } from '@/services/reedy/retrieval/BookRetriever';
import { createReedyModels } from '@/services/reedy/models/registry';
import { ReedyBackend } from '@/services/ai/adapters/ReedyBackend';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';
import type { EmbeddingModel } from '@/services/reedy/models/EmbeddingModel';
import type { BookDoc, SectionItem } from '@/libs/document';
import type { AppService } from '@/types/system';

// The provider adapters learn the vector width from their first response:
// reading `dim` before any embed() throws. These tests drive the real
// adapters over a mocked provider, starting from a freshly built model.
const DIM = 3;
let failEmbeds = false;

vi.mock('@/services/ai/providers', () => ({
  getAIProvider: () => ({
    getModel: () => ({}),
    getEmbeddingModel: () =>
      new MockEmbeddingModelV3({
        doEmbed: async ({ values }) => {
          if (failEmbeds) throw new Error('embedding endpoint unreachable');
          return {
            embeddings: values.map((v) => [v.length, 1, 0.5]),
            warnings: [],
          };
        },
      }),
  }),
}));

// ReedyBackend uses the app's local RAG embedding model, not the chat
// provider's embedding model, so the provider mock above does not reach it.
const localEmbeddingMock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/services/ai/rag/LocalEmbeddingModel', () => ({
  createLocalEmbeddingModel: localEmbeddingMock.create,
}));

const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true, provider: 'ollama' };

function book(): BookDoc {
  const html = '<p>The Cheshire Cat grins at Alice from a branch.</p>';
  const section: SectionItem = {
    id: 's0',
    cfi: '',
    size: html.length,
    linear: 'yes',
    async createDocument() {
      return new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');
    },
  };
  return {
    metadata: { title: 'T', author: 'A', language: 'en' },
    rendition: {},
    dir: 'ltr',
    sections: [section],
    splitTOCHref: () => [],
    async getCover() {
      return null;
    },
  };
}

describe('a freshly built embedding model', () => {
  let svc: NodeDatabaseService;
  let reedy: ReedyDb;

  beforeEach(async () => {
    failEmbeds = false;
    localEmbeddingMock.create.mockReturnValue({
      id: 'local-test-embedding',
      dim: DIM,
      async embed(texts: string[]) {
        return texts.map((v) => [v.length, 1, 0.5]);
      },
    });
    svc = await NodeDatabaseService.open(':memory:', { experimental: ['index_method'] });
    await migrate(svc, getMigrations('reedy'));
    reedy = new ReedyDb(svc);
  });

  afterEach(async () => {
    await svc.close();
  });

  it('indexes a book through the agent runtime model', async () => {
    const { embedding } = createReedyModels(settings);

    await expect(
      new BookIndexer(reedy).indexBook(book(), 'bk', embedding),
    ).resolves.toBeUndefined();

    const meta = await reedy.getBookMeta('bk');
    expect(meta?.indexingStatus).toBe('indexed');
    expect(meta?.embeddingDim).toBe(DIM);
    expect(meta?.chunkCount).toBeGreaterThan(0);
  });

  it('indexes a book through ReedyBackend on its first run', async () => {
    const appService = { openDatabase: async () => svc } as unknown as AppService;
    const backend = new ReedyBackend(appService, settings);

    await expect(backend.indexBook(book(), 'bk')).resolves.toBeUndefined();

    expect(await backend.isIndexed('bk')).toBe(true);
    expect((await reedy.getBookMeta('bk'))?.embeddingDim).toBe(DIM);
    // Write the queued metrics before afterEach closes the database.
    await backend.getMetrics().flush();
  });

  it('falls back to full-text search when its first query embedding fails', async () => {
    const fresh = createReedyModels(settings).embedding;
    // Index with a model that already knows its width, under the same id.
    const indexingModel: EmbeddingModel = {
      id: fresh.id,
      dim: DIM,
      async embed(texts) {
        return texts.map((t) => [t.length, 1, 0.5]);
      },
    };
    await new BookIndexer(reedy).indexBook(book(), 'bk', indexingModel);

    failEmbeds = true;
    const search = new BookRetriever(reedy).search({
      bookHash: 'bk',
      query: 'Cheshire',
      k: 3,
      activeEmbeddingModel: fresh,
    });

    await expect(search).resolves.toMatchObject({ status: 'degraded' });
    expect((await search).passages.map((p) => p.text).join(' ')).toContain('Cheshire Cat');
  });
});
