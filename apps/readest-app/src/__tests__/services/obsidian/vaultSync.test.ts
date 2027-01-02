// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { syncBookToVault, toVaultHighlights } from '@/services/obsidian/vaultSync';
import type { VaultHighlight } from '@/services/obsidian/vaultNote';
import type { Book, BookNote } from '@/types/book';
import type { AppService } from '@/types/system';

const FOLDER = '/vault/Readest';
const book = { hash: 'h1', title: 'Dune', author: 'Frank Herbert' } as Book;

const highlight = (id: string, patch: Partial<VaultHighlight> = {}): VaultHighlight => ({
  id,
  text: `${id} text`,
  note: '',
  color: 'yellow',
  chapter: null,
  url: `https://example.com/${id}`,
  createdAt: 0,
  deleted: false,
  ...patch,
});

const memoryAppService = () => {
  const files = new Map<string, string>();
  const key = (path: string, base: string) => `${base}:${path}`;
  return {
    exists: async (path: string, base: string) => files.has(key(path, base)),
    readFile: async (path: string, base: string) => {
      const text = files.get(key(path, base));
      if (text === undefined) throw new Error(`missing ${path}`);
      return text;
    },
    writeFile: async (path: string, base: string, text: string) => {
      files.set(key(path, base), text);
    },
    readDirectory: async (folder: string, base: string) => {
      const prefix = key(`${folder}/`, base);
      return [...files.entries()]
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, text]) => ({ path: path.slice(prefix.length), size: text.length }));
    },
    createDir: async () => {},
    copyFile: async () => {},
  } as unknown as AppService;
};

describe('syncBookToVault', () => {
  it('reports how many highlights it changed in the vault', async () => {
    const appService = memoryAppService();

    expect(
      await syncBookToVault(appService, FOLDER, book, undefined, [
        highlight('a1'),
        highlight('a2'),
      ]),
    ).toBe(2);
    expect(
      await syncBookToVault(appService, FOLDER, book, undefined, [
        highlight('a1'),
        highlight('a2'),
      ]),
    ).toBe(0);
  });

  it('follows a renamed note when another book takes its old path', async () => {
    const app = memoryAppService();
    const oldPath = `${FOLDER}/Dune.md`;
    const renamed = `${FOLDER}/Renamed.md`;
    await syncBookToVault(app, FOLDER, book, [1, 10], [highlight('a1')]);
    await app.writeFile(renamed, 'None', await app.readFile(oldPath, 'None', 'text'));
    const other = '---\nreadest_book_id: h2\nprogress: 60\n---\n\nAnother book\n';
    await app.writeFile(oldPath, 'None', other);

    await syncBookToVault(app, FOLDER, book, [2, 10], [highlight('a1'), highlight('a2')]);

    expect(await app.readFile(oldPath, 'None', 'text')).toBe(other);
    const updated = await app.readFile(renamed, 'None', 'text');
    expect(updated).toContain('progress: 20');
    expect(updated).toContain('^rd-a1');
    expect(updated).toContain('^rd-a2');
  });

  it('creates a separate note if the cached file only mentions the book ID in its body', async () => {
    const app = memoryAppService();
    const path = `${FOLDER}/Dune.md`;
    await syncBookToVault(app, FOLDER, book, undefined, [highlight('a1')]);
    const other = '---\n---\nMy example\n\nreadest_book_id: h1\n\n---\n';
    await app.writeFile(path, 'None', other);

    await syncBookToVault(app, FOLDER, book, undefined, [highlight('a1'), highlight('a2')]);

    expect(await app.readFile(path, 'None', 'text')).toBe(other);
    const created = await app.readFile(`${FOLDER}/Dune 2.md`, 'None', 'text');
    expect(created).toContain('^rd-a1');
    expect(created).toContain('^rd-a2');
  });

  it('keeps syncing a cached note after a comment is added to the book ID', async () => {
    const app = memoryAppService();
    const path = `${FOLDER}/Dune.md`;
    await syncBookToVault(app, FOLDER, book, [1, 10], [highlight('a1')]);
    const note = (await app.readFile(path, 'None', 'text')) as string;
    await app.writeFile(
      path,
      'None',
      note.replace('readest_book_id: h1', 'readest_book_id: h1 # ID'),
    );

    await syncBookToVault(app, FOLDER, book, [2, 10], [highlight('a1')]);
    expect(await app.readFile(path, 'None', 'text')).toContain('progress: 20');
  });

  it('keeps syncing a cached note after its book ID is removed', async () => {
    const app = memoryAppService();
    const path = `${FOLDER}/Dune.md`;
    await syncBookToVault(app, FOLDER, book, [1, 10], [highlight('a1')]);
    const note = (await app.readFile(path, 'None', 'text')) as string;
    await app.writeFile(path, 'None', note.replace('readest_book_id: h1\n', ''));

    await syncBookToVault(app, FOLDER, book, [2, 10], [highlight('a1'), highlight('a2')]);

    expect(await app.exists(`${FOLDER}/Dune 2.md`, 'None')).toBe(false);
    const updated = await app.readFile(path, 'None', 'text');
    expect(updated).toContain('progress: 20');
    expect(updated).toContain('^rd-a2');
  });

  it('adds a highlight that went to the wrong note to the renamed one', async () => {
    const app = memoryAppService();
    const oldPath = `${FOLDER}/Dune.md`;
    const renamed = `${FOLDER}/Renamed.md`;
    const highlights = [highlight('a1'), highlight('a2'), highlight('a3')];
    await syncBookToVault(app, FOLDER, book, undefined, highlights.slice(0, 1));
    await app.writeFile(renamed, 'None', await app.readFile(oldPath, 'None', 'text'));
    await syncBookToVault(app, FOLDER, book, undefined, highlights);
    // An older version wrote a2 here; the user deleted a3 from the book's note.
    const other = '---\nreadest_book_id: h2\n---\n\n> [!quote|yellow] a2\n\n^rd-a2\n';
    await app.writeFile(oldPath, 'None', other);

    await syncBookToVault(app, FOLDER, book, undefined, highlights);

    expect(await app.readFile(oldPath, 'None', 'text')).toBe(other);
    const updated = await app.readFile(renamed, 'None', 'text');
    expect(updated).toContain('^rd-a2');
    expect(updated).not.toContain('^rd-a3');
  });

  it('reports nothing for a book with no highlights', async () => {
    expect(await syncBookToVault(memoryAppService(), FOLDER, book, undefined, [])).toBe(0);
  });
});

describe('toVaultHighlights', () => {
  it('carries when each highlight was made', () => {
    const createdAt = new Date(2026, 10, 4, 9, 15).getTime();
    const note = {
      id: 'n1',
      type: 'annotation',
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
      text: 'quoted',
      note: '',
      createdAt,
      updatedAt: createdAt,
    } as BookNote;
    expect(toVaultHighlights('h1', [note], () => null)[0]!.createdAt).toBe(createdAt);
  });
});
