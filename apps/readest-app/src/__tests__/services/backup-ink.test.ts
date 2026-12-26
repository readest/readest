// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { createBackupZip, restoreFromBackupZip } from '@/services/backupService';
import { packInkNotes } from '@/services/handwriting/inkFile';
import type { Book, BookNote } from '@/types/book';
import type { AppService } from '@/types/system';

vi.mock('@/utils/zip', async () => {
  const { configure } = await import('@zip.js/zip.js');
  return {
    configureZip: async () => configure({ useWebWorkers: false, useCompressionStream: false }),
  };
});

const HASH = '1111111111111111111111111111aaaa';
const book = { hash: HASH, title: 'a', format: 'EPUB', createdAt: 1, updatedAt: 1 } as Book;

const drawing = (stroke: string, t: number): BookNote => ({
  id: 'ink-1',
  type: 'ink',
  cfi: 'epubcfi(/6/8!/4/2)',
  note: '',
  ink: [{ id: stroke, color: '#000', width: 0.004, points: [[0.1, 0.2]], t }],
  inkMeta: {},
  createdAt: 1,
  updatedAt: t,
});

const makeAppService = (files: Record<string, string>) =>
  ({
    loadLibraryBooks: async () => [structuredClone(book)],
    saveLibraryBooks: async () => {},
    loadSettings: async () => ({}),
    saveSettings: async () => {},
    resolveFilePath: async () => '/data/Books',
    readDirectory: async () =>
      Object.keys(files).map((path) => ({ path, size: files[path]!.length })),
    readFile: async (path: string, _base: string, mode: string) => {
      const text = files[path.replace('/data/Books/', '')]!;
      return mode === 'text' ? text : new TextEncoder().encode(text).buffer;
    },
    writeFile: async (path: string, _base: string, content: string) => {
      files[path] = content;
    },
    exists: async () => true,
    createDir: async () => {},
  }) as unknown as AppService;

afterEach(() => {
  vi.restoreAllMocks();
});

it('merges the drawings of a backup into those of a book in the library', async () => {
  vi.spyOn(StatisticsDb, 'open').mockRejectedValue(new Error('no statistics.db'));
  const backup = {
    [`${HASH}/config.json`]: '{"booknotes":[]}',
    [`${HASH}/ink.json`]: packInkNotes([drawing('s1', 10)]),
  };
  const zip = await createBackupZip(makeAppService(backup), { includeSettings: false });
  const own = packInkNotes([drawing('s2', 20)]);
  const files: Record<string, string> = {
    [`${HASH}/config.json`]: '{"booknotes":[]}',
    [`${HASH}/ink.json`]: own,
  };

  await restoreFromBackupZip(makeAppService(files), new Blob([zip]));

  // The book's own file stays, and opening the book merges the two.
  expect(files[`${HASH}/ink.json`]).toBe(own);
  expect(JSON.parse(files[`${HASH}/config.json`]!).booknotes).toEqual([drawing('s1', 10)]);
});

it('restores the drawings of a backup without the config of their book', async () => {
  vi.spyOn(StatisticsDb, 'open').mockRejectedValue(new Error('no statistics.db'));
  const backup = { [`${HASH}/ink.json`]: packInkNotes([drawing('s1', 10)]) };
  const zip = await createBackupZip(makeAppService(backup), { includeSettings: false });
  const own = packInkNotes([drawing('s2', 20)]);
  const files: Record<string, string> = {
    [`${HASH}/config.json`]: '{"progress":[3,9],"booknotes":[]}',
    [`${HASH}/ink.json`]: own,
  };

  await restoreFromBackupZip(makeAppService(files), new Blob([zip]));

  expect(files[`${HASH}/ink.json`]).toBe(own);
  const config = JSON.parse(files[`${HASH}/config.json`]!);
  expect(config).toMatchObject({ progress: [3, 9], booknotes: [drawing('s1', 10)] });
});

// The app keeps a drawings file it can't read, so a backup can hold one.
it.each([
  ['with damaged points', (zip: Blob) => zip],
  [
    'that does not unzip',
    async (zip: Blob) => {
      const bytes = new Uint8Array(await zip.arrayBuffer());
      // The entry's own header, 30 bytes before its name.
      const name = new TextDecoder('latin1').decode(bytes).indexOf(`${HASH}/ink.json`);
      bytes[name - 30] = 0;
      return new Blob([bytes]);
    },
  ],
])('restores the rest of a backup with a drawings file %s', async (_name, damage) => {
  vi.spyOn(StatisticsDb, 'open').mockRejectedValue(new Error('no statistics.db'));
  const highlight = { ...drawing('s1', 10), id: 'h1', type: 'annotation', ink: undefined };
  const backup = {
    [`${HASH}/config.json`]: JSON.stringify({ booknotes: [highlight] }),
    [`${HASH}/ink.json`]: packInkNotes([drawing('s1', 10)]).replace(/"2[^"]+"/, '"2g"'),
  };
  const zip = await createBackupZip(makeAppService(backup), { includeSettings: false });
  const files: Record<string, string> = { [`${HASH}/config.json`]: '{"booknotes":[]}' };

  await restoreFromBackupZip(makeAppService(files), await damage(new Blob([zip])));

  const { booknotes } = JSON.parse(files[`${HASH}/config.json`]!);
  expect(booknotes.map(({ id }: BookNote) => id)).toEqual(['h1']);
});
