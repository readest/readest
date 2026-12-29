// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  syncBookToVault,
  toVaultHighlights,
  type VaultHighlightWithImages,
} from '@/services/obsidian/vaultSync';
import type { Book, BookNote } from '@/types/book';
import type { AppService } from '@/types/system';

const FOLDER = '/vault/Readest';
const book = { hash: 'h1', title: 'Dune', author: 'Frank Herbert' } as Book;

const highlight = (
  id: string,
  patch: Partial<VaultHighlightWithImages> = {},
): VaultHighlightWithImages => ({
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
  const copies: string[] = [];
  const key = (path: string, base: string) => `${base}:${path}`;
  const service = {
    files,
    copies,
    exists: async (path: string, base: string) => files.has(key(path, base)),
    readFile: async (path: string, base: string) => {
      const text = files.get(key(path, base));
      if (text === undefined) throw new Error(`missing ${path}`);
      return text;
    },
    writeFile: async (path: string, base: string, text: string) => {
      files.set(key(path, base), text);
    },
    readDirectory: async () => [],
    stats: async (path: string, base: string) => ({
      size: files.get(key(path, base))?.length ?? 0,
    }),
    createDir: async () => {},
    copyFile: async (src: string, srcBase: string, dst: string, dstBase: string) => {
      copies.push(`${srcBase}:${src} -> ${dstBase}:${dst}`);
      files.set(key(dst, dstBase), files.get(key(src, srcBase)) ?? '');
    },
  };
  return service as unknown as AppService & typeof service;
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

  it('copies note images into the vault and embeds them, once', async () => {
    const appService = memoryAppService();
    appService.files.set('Images:note-images/abc123/chart.jpg', 'jpeg-bytes');
    const withImage = highlight('a1', {
      note: 'see ![](attachment:img1)',
      attachments: [
        {
          id: 'img1',
          contentId: 'abc123',
          filename: 'chart.jpg',
          mimeType: 'image/jpeg',
          byteSize: 10,
          createdAt: 0,
        },
      ],
    });

    expect(await syncBookToVault(appService, FOLDER, book, undefined, [withImage])).toBe(1);
    const vaultNote = appService.files.get(`None:${FOLDER}/Dune.md`)!;
    expect(vaultNote).toContain('![[readest-abc123.jpg]]');
    expect(vaultNote).not.toContain('attachment:');
    expect(appService.copies).toEqual([
      `Images:note-images/abc123/chart.jpg -> None:${FOLDER}/readest-images/readest-abc123.jpg`,
    ]);

    // Repeat sync: no rewrite, no duplicate copy.
    expect(await syncBookToVault(appService, FOLDER, book, undefined, [withImage])).toBe(0);
    expect(appService.copies).toHaveLength(1);
  });

  it('degrades a missing note image file to a placeholder', async () => {
    const appService = memoryAppService();
    const withImage = highlight('a1', {
      note: 'see ![](attachment:img1)',
      attachments: [
        {
          id: 'img1',
          contentId: 'gone',
          filename: 'chart.jpg',
          mimeType: 'image/jpeg',
          byteSize: 10,
          createdAt: 0,
        },
      ],
    });
    await syncBookToVault(appService, FOLDER, book, undefined, [withImage]);
    const vaultNote = appService.files.get(`None:${FOLDER}/Dune.md`)!;
    expect(vaultNote).toContain('[Image]');
    expect(vaultNote).not.toContain('attachment:');
    expect(appService.copies).toHaveLength(0);
  });

  it('replaces an incomplete image copy and uses a wikilink-safe name', async () => {
    const appService = memoryAppService();
    appService.files.set('Images:note-images/abc123/chart#1.jpg', 'jpeg-bytes');
    // A partial file left by a failed copy.
    appService.files.set(`None:${FOLDER}/readest-images/readest-abc123.jpg`, 'jpe');
    const withImage = highlight('a1', {
      note: 'see ![](attachment:img1)',
      attachments: [
        {
          id: 'img1',
          contentId: 'abc123',
          filename: 'chart#1.jpg',
          mimeType: 'image/jpeg',
          byteSize: 10,
          createdAt: 0,
        },
      ],
    });
    await syncBookToVault(appService, FOLDER, book, undefined, [withImage]);
    const vaultNote = appService.files.get(`None:${FOLDER}/Dune.md`)!;
    expect(vaultNote).toContain('![[readest-abc123.jpg]]');
    expect(vaultNote).not.toContain('chart#');
    expect(appService.files.get(`None:${FOLDER}/readest-images/readest-abc123.jpg`)).toBe(
      'jpeg-bytes',
    );
    expect(appService.copies).toHaveLength(1);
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
    const [vaultHighlight] = toVaultHighlights('h1', [note], () => null);
    expect(vaultHighlight!.createdAt).toBe(createdAt);
    expect(vaultHighlight!.url).toMatch(/^readest:\/\/book\/h1\/annotation\/n1\?cfi=/);
    expect(vaultHighlight!.legacyUrl).toMatch(
      /^https:\/\/web\.readest\.com\/o\/book\/h1\/annotation\/n1\?cfi=/,
    );
  });
});
