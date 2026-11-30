// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLibraryBooks, saveLibraryBooks } from '@/services/libraryService';
import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';

const userA = 'account-a';
const userB = 'account-b';
const book = (hash: string, title: string): Book => ({
  hash,
  title,
  author: '',
  format: 'CBZ',
  createdAt: 1,
  updatedAt: 1,
});
const shared = book('a'.repeat(32), 'Local import');
const archiveA = book('oae5273795c15fc42ed01301b1017e6ed3' + '1'.repeat(32), 'Account A comic');
const archiveB = book('oa25670cb70b76e5d95c6d30a6acd98ea7' + '1'.repeat(32), 'Account B comic');

function libraryFile(books: Book[]) {
  let contents = JSON.stringify(books);
  const fs = {
    exists: vi.fn(async () => true),
    readFile: vi.fn(async () => contents),
    writeFile: vi.fn(async (_path, _base, data: string) => {
      contents = data;
    }),
  } as unknown as FileSystem;
  return { fs, read: (): Book[] => JSON.parse(contents) };
}

afterEach(() => localStorage.removeItem('user'));

describe('streamed OPDS library ownership', () => {
  it('shows each account its own streamed books and keeps local imports visible', async () => {
    const { fs } = libraryFile([archiveA, archiveB, shared]);
    const generateCover = vi.fn(async () => '');

    localStorage.setItem('user', JSON.stringify({ id: userA }));
    expect((await loadLibraryBooks(fs, generateCover)).map(({ title }) => title)).toEqual([
      'Account A comic',
      'Local import',
    ]);

    localStorage.setItem('user', JSON.stringify({ id: userB }));
    expect((await loadLibraryBooks(fs, generateCover)).map(({ title }) => title)).toEqual([
      'Account B comic',
      'Local import',
    ]);
  });

  it('preserves another account’s archive even during replacement', async () => {
    const file = libraryFile([archiveA, archiveB, shared]);
    localStorage.setItem('user', JSON.stringify({ id: userA }));

    await saveLibraryBooks(file.fs, [shared], { replace: true });

    expect(
      file
        .read()
        .map(({ title }) => title)
        .sort(),
    ).toEqual(['Account B comic', 'Local import']);
  });
});
