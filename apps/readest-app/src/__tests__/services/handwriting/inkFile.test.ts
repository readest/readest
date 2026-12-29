// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadBookConfig, saveBookConfig } from '@/services/bookService';
import { DEFAULT_VIEW_CONFIG } from '@/services/constants';
import { packInkNotes, unpackInkNotes } from '@/services/handwriting/inkFile';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';
import type { Book, BookConfig, BookNote } from '@/types/book';
import type { FileSystem } from '@/types/system';
import type { SystemSettings } from '@/types/settings';

const stroke = (id: string, points: InkPoint[], rest: Partial<InkStroke> = {}): InkStroke => ({
  id,
  color: '#1a1a1a',
  width: 0.004,
  points,
  ...rest,
});

const drawing = (id: string, ink: InkStroke[], updatedAt = 10): BookNote => ({
  id,
  type: 'ink',
  cfi: 'epubcfi(/6/8!/4/2)',
  note: '',
  ink,
  inkMeta: {},
  createdAt: 1,
  updatedAt,
});

const highlight: BookNote = {
  id: 'h1',
  type: 'annotation',
  cfi: 'epubcfi(/6/8!/4/2)',
  note: 'mine',
  createdAt: 1,
  updatedAt: 1,
};

describe('the ink file format', () => {
  it('gives back every point as stored, with and without pressure', () => {
    const notes = [
      drawing('ink-1', [
        stroke('a', [
          [0.1234, 0.5, 0.31],
          [0.1229, 1.0001, 0.3],
          [-3.25, 12.0001, 1],
        ]),
        stroke('b', [[0.5, 0.25]], { tool: 'marker', anchor: 'epubcfi(/6/8!/4/2/1:3)', t: 7 }),
      ]),
    ];
    const text = packInkNotes(notes);
    expect(unpackInkNotes(text)).toEqual(notes);
    expect(text, 'the points packed').not.toContain('0.1234');
  });

  it('keeps points it could not give back exactly as they are', () => {
    const odd = [
      stroke('full precision', [[0.123456789, 0.5]]),
      stroke('pressure on some', [
        [0.1, 0.1, 0.5],
        [0.2, 0.2],
      ]),
      stroke('far off', [[900000.5, 0]]),
      stroke('none', []),
    ];
    expect(unpackInkNotes(packInkNotes([drawing('ink-1', odd)]))[0]!.ink).toEqual(odd);
  });

  // Read as fewer or other points, the next save would write those over the file.
  it.each([
    ['cut off within a number', '2g'],
    ['cut off within a point', '2CEC'],
    ['cut off before the first point', '2'],
    ['with a character that is no digit', '2C*'],
    ['without its number of values', 'CE'],
    ['with a number too long to be one', '2ggggggggCE'],
  ])('takes points %s for damaged', (_name, points) => {
    const text = packInkNotes([drawing('ink-1', [stroke('a', [[0.5, 0.25]])])]);
    const damaged = text.replace(/"points":"[^"]+"/, `"points":"${points}"`);
    expect(damaged).not.toBe(text);
    expect(() => unpackInkNotes(damaged)).toThrow('Damaged');
  });

  it.each([
    'null',
    '[[0.1,0.2],null]',
  ])('takes points %s for damaged, which could not be saved again', (points) => {
    const text = packInkNotes([drawing('ink-1', [stroke('a', [])])]);
    const damaged = text.replace('"points":[]', `"points":${points}`);
    expect(damaged).not.toBe(text);
    expect(() => unpackInkNotes(damaged)).toThrow('Damaged');
  });
});

const book = { hash: 'h', format: 'EPUB' } as Book;
const settings = { globalViewSettings: { ...DEFAULT_VIEW_CONFIG } } as unknown as SystemSettings;

describe('a book with drawings on disk', () => {
  let files: Map<string, string>;
  let fs: FileSystem;
  const writeFile = vi.fn();
  const readFile = vi.fn();

  beforeEach(() => {
    files = new Map();
    readFile.mockReset();
    readFile.mockImplementation(async (path: string) => {
      if (!files.has(path)) throw new Error(`no ${path}`);
      return files.get(path);
    });
    writeFile.mockReset();
    writeFile.mockImplementation(async (path: string, _base: string, content: string) => {
      files.set(path, content);
    });
    fs = {
      exists: async (path: string) => files.has(path),
      readFile,
      writeFile,
      createDir: async () => {},
    } as unknown as FileSystem;
  });

  const writes = () => writeFile.mock.calls.map(([path]) => path);
  const save = (config: BookConfig) => saveBookConfig(fs, book, config, settings);
  const load = () => loadBookConfig(fs, book, settings);
  const a = drawing('ink-1', [stroke('a', [[0.1, 0.2, 0.5]])]);

  it('keeps them in a file of their own', async () => {
    await save({ updatedAt: 1, booknotes: [highlight, a] } as BookConfig);
    expect(JSON.parse(files.get('h/config.json')!).booknotes).toEqual([highlight]);
    expect(files.has('h/ink.json')).toBe(true);
    expect((await load()).booknotes).toEqual([highlight, a]);
  });

  it('moves the ones an older app left in the config, and merges ones it added since', async () => {
    files.set('h/config.json', JSON.stringify({ updatedAt: 1, booknotes: [a, highlight] }));
    await save(await load());
    expect(files.get('h/config.json')).not.toContain('ink-1');

    const more = drawing('ink-1', [stroke('b', [[0.3, 0.3]], { t: 20 })], 20);
    files.set('h/config.json', JSON.stringify({ updatedAt: 1, booknotes: [more] }));
    const [merged] = (await load()).booknotes!;
    expect(merged!.ink!.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('writes the file only when a drawing changed, not on each page turn', async () => {
    await save({ updatedAt: 1, booknotes: [a] } as BookConfig);
    const config = await load();
    writeFile.mockClear();
    await save({ ...config, updatedAt: 2 });
    expect(writes()).toEqual(['h/config.json']);
    await save({ ...config, booknotes: [...config.booknotes!, drawing('ink-2', a.ink!)] });
    expect(writes()).toEqual(['h/config.json', 'h/ink.json', 'h/config.json']);
  });

  it('never takes drawings it was not given for deleted', async () => {
    await save({ updatedAt: 1, booknotes: [a] } as BookConfig);
    await save({ updatedAt: 2 } as BookConfig);
    expect((await load()).booknotes).toEqual([a]);
  });

  it('keeps drawings on disk that a config saved over them was made without', async () => {
    await save({ updatedAt: 1, booknotes: [a] } as BookConfig);
    const other = drawing('ink-2', [stroke('z', [[0.5, 0.5]])]);
    fs = { ...fs };
    await save({ updatedAt: 2, booknotes: [other] } as BookConfig);
    expect((await load()).booknotes!.map((n) => n.id).sort()).toEqual(['ink-1', 'ink-2']);
  });

  it('leaves a file it cannot read alone, and keeps new drawings beside it', async () => {
    files.set('h/ink.json', '{"version":1,"notes":[{"id":"ink-0"');
    const config = await load();
    expect(config.booknotes ?? []).toEqual([]);
    await save({ ...config, booknotes: [a] });
    expect(files.get('h/ink.json')).toBe('{"version":1,"notes":[{"id":"ink-0"');
    expect((await load()).booknotes).toEqual([a]);
  });

  it('leaves a file with damaged points alone too', async () => {
    await save({ booknotes: [a] } as unknown as BookConfig);
    const damaged = files.get('h/ink.json')!.replace(/"points":"[^"]+"/, '"points":"2g"');
    files.set('h/ink.json', damaged);
    const config = await load();
    expect(config.booknotes ?? []).toEqual([]);
    await save({ ...config, booknotes: [{ ...a, id: 'ink-2' }] });
    expect(files.get('h/ink.json')).toBe(damaged);
  });

  it('takes a read that failed for an error, like the config, not for a book without any', async () => {
    await save({ booknotes: [a] } as unknown as BookConfig);
    readFile.mockImplementation(async (path: string) => {
      if (path === 'h/ink.json') throw new Error('cannot be read');
      return files.get(path);
    });
    await expect(load()).rejects.toThrow('cannot be read');
    readFile.mockImplementation(async (path: string) => files.get(path));
    expect((await load()).booknotes).toEqual([a]);
  });

  it('keeps stored drawings the config was put together without when a write is tried again', async () => {
    await save({ booknotes: [drawing('ink-1', [stroke('a', [])])] } as BookConfig);
    const other = { ...fs } as FileSystem;
    writeFile.mockImplementationOnce(writeFile.getMockImplementation()!);
    writeFile.mockRejectedValueOnce(new Error('busy'));
    const config = { booknotes: [drawing('ink-2', [stroke('b', [])])] } as BookConfig;
    await saveBookConfig(other, book, config, settings);

    expect(
      unpackInkNotes(files.get('h/ink.json')!)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['ink-1', 'ink-2']);
  });

  it('writes the drawings first, so a crash between the two leaves both copies', async () => {
    writeFile.mockImplementation(async (path: string) => {
      expect(path).toBe('h/ink.json');
      throw new Error('disk full');
    });
    files.set('h/config.json', JSON.stringify({ booknotes: [a] }));
    await expect(save({ updatedAt: 1, booknotes: [a] } as BookConfig)).rejects.toThrow('disk full');
    expect((await load()).booknotes).toEqual([a]);
  });
});
