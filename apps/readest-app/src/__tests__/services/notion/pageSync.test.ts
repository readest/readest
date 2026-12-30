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
  in_trash?: boolean;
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
    const [, kind, id, part] = /^\/api\/notion\/(\w+)\/?([^/?]*)\/?(\w*)/.exec(url)!;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const page = pages.find((entry) => entry.id === id);
    if (kind === 'data_sources') {
      const title = body.filter.title.equals;
      const results = pages.filter((entry) => entry.title === title && !entry.in_trash);
      return json({ results, has_more: false });
    }
    if (kind === 'pages' && init.method === 'POST') {
      const created: Page = { id: `page-${pages.length + 1}`, title: titleOf(body), blocks: [] };
      pages.push(created);
      addBlocks(created, body.children);
      return json({ id: created.id });
    }
    if (kind === 'pages') {
      if (init.method === 'PATCH') page!.title = titleOf(body);
      return json(page);
    }
    if (init.method === 'PATCH' && !part) {
      Object.assign(pages.flatMap((entry) => entry.blocks).find((block) => block.id === id)!, body);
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

let db: NodeDatabaseService;
let otherDb: NodeDatabaseService;
let notion: ReturnType<typeof makeNotion>;

beforeEach(async () => {
  db = await NodeDatabaseService.open(':memory:');
  otherDb = await NodeDatabaseService.open(':memory:');
  for (const each of [db, otherDb]) await migrate(each, getMigrations('notion-sync'));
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
  await otherDb.close();
});

const sync = (
  hash: string,
  title: string,
  notes: BookNote[],
  replacedHashes?: string[],
  database = db,
) => {
  const appService = { openDatabase: async () => database } as unknown as AppService;
  const client = new NotionClient(SETTINGS, new NotionSyncStore(appService));
  return client.syncBookNotes(hash, title, notes, () => 'Chapter', replacedHashes);
};
const quotes = (page: Page) =>
  [...JSON.stringify(page.blocks).matchAll(/"content":"(text of [^"]+)"/g)].map(([, text]) => text);

describe('the Notion page of a book whose file was replaced', () => {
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

  test('is not taken up again from the trash', async () => {
    await sync('v1', 'A Book', [makeNote('a')]);
    notion.pages[0]!.in_trash = true;

    await sync('v2', 'A Book', [makeNote('a')], ['v1']);

    expect(notion.pages.map((page) => !!page.in_trash)).toEqual([true, false]);
    expect(quotes(notion.pages[1]!)).toEqual(['text of a']);
  });

  // Another device gets the new version from the library sync, which doesn't
  // tell it what that one replaced. It finds the page by the link on it.
  test('is found by a device that knows only the new version', async () => {
    await sync('v1', 'A Book', [makeNote('a')]);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (init.method === 'PATCH') throw new TypeError('Failed to fetch');
      return notion.fetch(url, init);
    });
    expect((await sync('v3', 'A Book', [makeNote('a')], ['v1', 'v2'])).success).toBe(false);
    vi.stubGlobal('fetch', notion.fetch);
    await sync('v3', 'A Book', [makeNote('a')], ['v1', 'v2']);

    await sync('v3', 'A Book', [makeNote('a'), makeNote('b')], undefined, otherDb);

    expect(notion.pages).toHaveLength(1);
    expect(quotes(notion.pages[0]!)).toEqual(['text of a', 'text of b']);
  });

  test('is found by a device that still has the old version', async () => {
    await sync('v1', 'A Book', [makeNote('a')]);
    await sync('v2', 'A Book', [makeNote('a')], ['v1']);

    await sync('v1', 'A Book', [makeNote('a'), makeNote('b')], undefined, otherDb);

    expect(notion.pages).toHaveLength(1);
    expect(quotes(notion.pages[0]!)).toEqual(['text of a', 'text of b']);
  });

  test('gets a note once when the answer to adding it was lost', async () => {
    await sync('v1', 'A Book', [makeNote('a')]);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const response = await notion.fetch(url, init);
      if (init.method === 'PATCH') throw new TypeError('Failed to fetch');
      return response;
    });
    const notes = [makeNote('a'), makeNote('b')];
    expect((await sync('v1', 'A Book', notes)).success).toBe(false);
    vi.stubGlobal('fetch', notion.fetch);

    await sync('v2', 'A Book', notes, ['v1']);

    expect(quotes(notion.pages[0]!)).toEqual(['text of a', 'text of b']);
  });

  test('is still the page of a window left open on the old version', async () => {
    await sync('v1', 'A Book', [makeNote('a')]);
    await sync('v2', 'A Book, revised', [makeNote('a')], ['v1']);

    expect(await sync('v1', 'A Book', [makeNote('a'), makeNote('b')])).toMatchObject({
      success: true,
      inserted: 1,
    });
    expect(quotes(notion.pages[0]!)).toEqual(['text of a', 'text of b']);
    await sync('v2', 'A Book, revised', [makeNote('a'), makeNote('b')], ['v1']);

    expect(notion.pages.map((page) => page.title)).toEqual(['A Book, revised']);
    expect(quotes(notion.pages[0]!)).toEqual(['text of a', 'text of b']);
  });
});

describe('a note that two devices have', () => {
  const note = makeNote('a');
  const edited = makeNote('a', { note: 'edited', updatedAt: note.updatedAt + 1 });
  const syncA = (...notes: BookNote[]) => sync('v1', 'A Book', notes);
  const syncB = (...notes: BookNote[]) => sync('v1', 'A Book', notes, undefined, otherDb);
  const count = (text: string) => JSON.stringify(notion.pages[0]!.blocks).split(text).length - 1;

  beforeEach(async () => {
    await syncA(note, makeNote('b'));
    await syncB(note, makeNote('b'));
  });

  test('is on the page once after an edit on one of them', async () => {
    await syncA(edited, makeNote('b'));
    const result = await syncB(edited, makeNote('b'));

    expect(quotes(notion.pages[0]!)).toEqual(['text of b', 'text of a']);
    expect(count('edited')).toBe(1);
    expect(result).toMatchObject({ success: true, updated: 0, skipped: 2 });
  });

  test('has the last edit after one on each', async () => {
    await syncA(edited, makeNote('b'));
    await syncB(makeNote('a', { note: 'again' }), makeNote('b'));

    expect(quotes(notion.pages[0]!)).toEqual(['text of b', 'text of a']);
    expect([count('edited'), count('again')]).toEqual([0, 1]);
  });

  test('leaves the page when one edits it and the other deletes it', async () => {
    await syncA(edited, makeNote('b'));
    await syncB(makeNote('a', { deletedAt: 1 }), makeNote('b'));

    expect(quotes(notion.pages[0]!)).toEqual(['text of b']);
  });

  // The page doesn't say which blocks are a note's: a paragraph typed in one shifts the rest.
  test('leaves a paragraph typed in it when it is edited', async () => {
    const page = notion.pages[0]!;
    const quote = page.blocks.findIndex((block) => JSON.stringify(block).includes('text of a'));
    const content = 'typed by hand';
    const typed = {
      id: 'typed',
      type: 'paragraph',
      paragraph: { rich_text: [{ text: { content } }] },
    };
    page.blocks.splice(quote, 0, typed);

    await syncA(edited, makeNote('b'));
    expect(quotes(page)).toEqual(['text of b', 'text of a']);
    expect(count('typed by hand')).toBe(1);

    await syncB(edited, makeNote('b'));
    expect(quotes(page)).toEqual(['text of b', 'text of a']);
    expect(count('typed by hand')).toBe(1);
  });

  test.each([
    ['here', () => syncA(makeNote('a', { note: 'again' }), makeNote('b'))],
    ['on the other device', () => syncB(makeNote('a', { note: 'again' }), makeNote('b'))],
  ])('leaves nothing behind when clean-up stopped before an edit %s', async (_name, editAgain) => {
    let deleted = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (init.method === 'DELETE' && ++deleted > 1) throw new TypeError('Failed to fetch');
      return notion.fetch(url, init);
    });
    expect((await syncA(edited, makeNote('b'))).success).toBe(false);
    vi.stubGlobal('fetch', notion.fetch);
    expect(quotes(notion.pages[0]!)).toHaveLength(3);

    await editAgain();
    expect(quotes(notion.pages[0]!)).toEqual(['text of b', 'text of a']);
    expect([count('edited'), count('again')]).toEqual([0, 1]);
  });

  // Notion takes 100 blocks a request: a sync of many notes can break off inside one.
  describe('after a sync that broke off inside it', () => {
    const others = Array.from({ length: 24 }, (_, index) =>
      makeNote(`n${index}`, { note: index < 2 ? 'long' : '' }),
    );
    const breakOff = async () => {
      let appended = 0;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        if (init.method === 'PATCH' && ++appended > 1) throw new TypeError('Failed to fetch');
        return notion.fetch(url, init);
      });
      expect((await syncA(...others, edited)).success).toBe(false);
      vi.stubGlobal('fetch', notion.fetch);
    };
    /** The blocks of the note on the page, from its divider to the next one's. */
    const blocksOfNote = () => {
      const types = (notion.pages[0]!.blocks as unknown as { type: string }[]).map(
        (block) => block.type,
      );
      const start = notion.pages[0]!.blocks.findIndex((block) =>
        JSON.stringify(block).includes('text of a'),
      );
      return types.slice(types.lastIndexOf('divider', start));
    };

    const whole = ['divider', 'paragraph', 'heading_3', 'quote', 'callout'];
    const times = () => quotes(notion.pages[0]!).filter((text) => text === 'text of a').length;

    test('is finished', async () => {
      await breakOff();
      const begun = notion.pages[0]!.blocks.slice(-2);
      await syncA(...others, edited);

      expect([times(), count('edited'), blocksOfNote()]).toEqual([1, 1, whole]);
      expect(notion.pages[0]!.blocks).toEqual(expect.arrayContaining(begun));
    });

    test.each([
      ['the same edit was synced', () => syncB(edited, makeNote('b'))],
      ['it was deleted', () => syncB(makeNote('a', { deletedAt: 1 }), makeNote('b'))],
    ])('is there once and whole when on the other device %s', async (_name, syncOther) => {
      await breakOff();
      await syncOther();
      await syncA(...others, edited);

      expect([times(), count('edited'), blocksOfNote()]).toEqual([1, 1, whole]);
    });
  });

  test('is replaced when its link was taken off the page', async () => {
    for (const block of notion.pages[0]!.blocks as Record<string, unknown>[]) {
      const value = block[block['type'] as string] as { rich_text?: { text: object }[] };
      if (JSON.stringify(value).includes('text of a')) continue;
      for (const item of value.rich_text ?? []) item.text = { ...item.text, link: null };
    }
    await syncA(edited, makeNote('b'));

    expect(quotes(notion.pages[0]!)).toEqual(['text of b', 'text of a']);
  });

  test('is not looked up on the page while nothing changed', async () => {
    const fetch = vi.fn(notion.fetch);
    vi.stubGlobal('fetch', fetch);
    await syncB(note, makeNote('b'), makeNote('c', { deletedAt: 1 }));

    expect(fetch).not.toHaveBeenCalled();
  });
});
