// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { migrate } from '@/services/database/migrate';
import { getMigrations } from '@/services/database/migrations';
import { NodeDatabaseService } from '@/services/database/nodeDatabaseService';
import { NotionClient } from '@/services/notion/NotionClient';
import { NotionSyncStore } from '@/services/notion/NotionSyncStore';
import type { BookNote } from '@/types/book';
import type { NotionSettings } from '@/types/settings';
import type { AppService } from '@/types/system';

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => false }));
vi.mock('@/utils/access', () => ({ getAccessToken: async () => 'readest-jwt' }));

const TARGET_ID = '1234567890abcdef1234567890abcdef';
const SETTINGS: NotionSettings = {
  enabled: true,
  accessToken: 'secret_test',
  databaseId: TARGET_ID,
  lastSyncedAt: 0,
};

const makeNote = (id: string, overrides: Partial<BookNote> = {}): BookNote => ({
  id,
  type: 'annotation',
  cfi: 'epubcfi(/6/2!/4)',
  text: `text of ${id}`,
  note: '',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  ...overrides,
});

interface Page {
  id: string;
  title: string;
  blocks: { id: string }[];
}

/** A Notion data source, as far as the note sync reads and writes one. */
const makeNotion = () => {
  const pages: Page[] = [];
  let nextId = 0;
  const addBlocks = (page: Page, blocks: object[]) => {
    const added = blocks.map((block) => ({ ...block, id: `block-${nextId++}` }));
    page.blocks.push(...added);
    return added;
  };
  const titleOf = (body: {
    properties: { title: { title: { text: { content: string } }[] } };
  }): string => Object.values(body.properties)[0]!.title[0]!.text.content;

  const fetch = async (url: string, init: RequestInit = {}) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    const [, kind, id] = /^\/api\/notion\/(\w+)\/?([^/?]*)/.exec(url)!;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const page = pages.find((entry) => entry.id === id);
    if (kind === 'data_sources') {
      const title = body.filter.title.equals;
      return json({ results: pages.filter((entry) => entry.title === title), has_more: false });
    }
    if (kind === 'pages' && init.method === 'POST') {
      const created: Page = { id: `page-${pages.length + 1}`, title: titleOf(body), blocks: [] };
      pages.push(created);
      addBlocks(created, body.children);
      return json({ id: created.id });
    }
    if (kind === 'pages') {
      if (init.method === 'PATCH') page!.title = titleOf(body);
      return json({ id });
    }
    if (init.method === 'PATCH') return json({ results: addBlocks(page!, body.children) });
    if (init.method === 'DELETE') {
      for (const entry of pages) entry.blocks = entry.blocks.filter((block) => block.id !== id);
      return json({});
    }
    return json({ results: page!.blocks, has_more: false });
  };
  return { pages, fetch };
};

describe('the Notion page of a book whose file was replaced', () => {
  let db: NodeDatabaseService;
  let notion: ReturnType<typeof makeNotion>;

  beforeEach(async () => {
    db = await NodeDatabaseService.open(':memory:');
    await migrate(db, getMigrations('notion-sync'));
    notion = makeNotion();
    vi.stubGlobal('fetch', notion.fetch);
    vi.spyOn(NotionClient.prototype, 'resolveDataSourceId').mockResolvedValue({
      success: true,
      dataSourceId: TARGET_ID,
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await db.close();
  });

  const sync = (hash: string, title: string, notes: BookNote[], replacedHashes?: string[]) => {
    const appService = { openDatabase: async () => db } as unknown as AppService;
    const client = new NotionClient(SETTINGS, new NotionSyncStore(appService));
    return client.syncBookNotes(hash, title, notes, () => 'Chapter', replacedHashes);
  };
  const quotes = (page: Page) =>
    [...JSON.stringify(page.blocks).matchAll(/"content":"(text of [^"]+)"/g)].map(
      ([, text]) => text,
    );

  test('goes on with the notes of the new version', async () => {
    const notes = [makeNote('a'), makeNote('b')];
    await sync('v1', 'A Book', notes);
    expect(notion.pages).toHaveLength(1);

    const result = await sync('v2', 'A Book, revised', [...notes, makeNote('c')], ['v1']);

    expect(notion.pages.map((page) => page.title)).toEqual(['A Book, revised']);
    expect(quotes(notion.pages[0]!)).toEqual(['text of a', 'text of b', 'text of c']);
    expect(result).toMatchObject({ success: true, inserted: 1, skipped: 2 });
  });

  test('is found again after an update that was never synced', async () => {
    await sync('v1', 'A Book', [makeNote('a')]);
    await sync('v3', 'A Book', [makeNote('a', { note: 'edited' })], ['v1', 'v2']);
    await sync('v4', 'A Book', [makeNote('a', { deletedAt: 1 })], ['v1', 'v2', 'v3']);

    expect(notion.pages).toHaveLength(1);
    expect(quotes(notion.pages[0]!)).toEqual([]);
  });

  test('stays the one the new version already has', async () => {
    await sync('v1', 'A Book', [makeNote('a')]);
    await sync('v2', 'A Book', [makeNote('b')]);
    expect(notion.pages).toHaveLength(2);

    await sync('v2', 'A Book', [makeNote('b'), makeNote('c')], ['v1']);

    expect(notion.pages.map(quotes)).toEqual([['text of a'], ['text of b', 'text of c']]);
  });
});
