import type { Book, BookConfig, BookNote } from '@/types/book';
import type { FileSystem } from '@/types/system';
import { mergeInkNotes } from './inkMerge';
import type { InkPoint, InkStroke } from './model';

/**
 * A book's drawings on disk: `Books/<hash>/ink.json`, beside the config that
 * every page turn rewrites. In memory, in sync and in exports they stay
 * booknotes with plain points; only this file packs them. An app from before
 * it finds a config without drawings and leaves them alone.
 */
export const INK_FILENAME = 'ink.json';
const inkPath = (book: Pick<Book, 'hash'>) => `${book.hash}/${INK_FILENAME}`;

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VALUES = new Map([...DIGITS].map((digit, i) => [digit, i]));

// Points are stored to these fractions (see roundPoints).
const SCALE = [1e4, 1e4, 100];
// A difference of two, doubled for its sign, has to fit the 32 bits of the shifts.
const MAX_SCALED = 2 ** 28;

/**
 * Points as base64 VLQ, like a source map's: each number is the difference
 * from the point before, five bits a digit. Null when they wouldn't come back
 * the same.
 */
const packPoints = (points: InkPoint[]): string | null => {
  const size = points[0]?.length;
  if (!size) return null;
  const last = [0, 0, 0];
  let out = String(size);
  for (const point of points) {
    if (point.length !== size) return null;
    for (let i = 0; i < size; i++) {
      const scaled = Math.round(point[i]! * SCALE[i]!);
      if (scaled / SCALE[i]! !== point[i] || Math.abs(scaled) > MAX_SCALED) return null;
      const change = scaled - last[i]!;
      last[i] = scaled;
      let left = change < 0 ? -change * 2 - 1 : change * 2;
      do {
        const more = left >>> 5;
        out += DIGITS[(left & 31) | (more ? 32 : 0)];
        left = more;
      } while (left);
    }
  }
  return out;
};

const unpackPoints = (text: string): InkPoint[] => {
  const size = Number(text[0]);
  const last = [0, 0, 0];
  const points: number[][] = [];
  let point: number[] = [];
  let value = 0;
  let shift = 0;
  for (let i = 1; i < text.length; i++) {
    const digit = VALUES.get(text[i]!)!;
    value |= (digit & 31) << shift;
    shift += 5;
    if (digit & 32) continue;
    const axis = point.length;
    last[axis]! += value & 1 ? -(value + 1) / 2 : value / 2;
    point.push(last[axis]! / SCALE[axis]!);
    if (point.length === size) {
      points.push(point);
      point = [];
    }
    value = shift = 0;
  }
  // Damaged text decodes too, but to points that don't pack back to it.
  if (packPoints(points as InkPoint[]) !== text) throw new Error('Damaged points');
  return points as InkPoint[];
};

// Strokes and notes never change in place, so each is packed once.
const packedStrokes = new WeakMap<InkStroke, string>();
const packStroke = (stroke: InkStroke) => {
  let packed = packedStrokes.get(stroke);
  if (packed === undefined) {
    packed = JSON.stringify({ ...stroke, points: packPoints(stroke.points) ?? stroke.points });
    packedStrokes.set(stroke, packed);
  }
  return packed;
};

export const packInkNotes = (notes: BookNote[]) => {
  const packed = notes.map(({ ink = [], ...note }) => {
    const fields = JSON.stringify(note).slice(0, -1);
    return `${fields},"ink":[${ink.map(packStroke).join(',')}]}`;
  });
  return `{"version":1,"notes":[${packed.join(',')}]}`;
};

export const unpackInkNotes = (text: string): BookNote[] => {
  const { notes } = JSON.parse(text) as { notes: BookNote[] };
  return notes.map((note) => ({
    ...note,
    ink: note.ink!.map((stroke) => {
      const points =
        typeof stroke.points === 'string' ? unpackPoints(stroke.points) : stroke.points;
      if (!Array.isArray(points) || !points.every(Array.isArray)) throw new Error('Damaged points');
      return { ...stroke, points };
    }),
  }));
};

const isInk = (note: BookNote) => note.type === 'ink';

/** The drawings each file held when last read or written; null for one that can't be read. */
const onDisk = new WeakMap<FileSystem, Map<string, BookNote[] | null>>();
const onDiskOf = (fs: FileSystem) => {
  if (!onDisk.has(fs)) onDisk.set(fs, new Map());
  return onDisk.get(fs)!;
};

/**
 * A config with drawings kept apart from it put back in. It has some itself
 * when an app from before their file saved it.
 */
export const joinInk = <T extends Partial<BookConfig>>(config: T, ink: BookNote[]): T => {
  if (!ink.length) return config;
  const booknotes = new Map((config.booknotes ?? []).map((note) => [note.id, note]));
  for (const note of ink) {
    const other = booknotes.get(note.id);
    booknotes.set(note.id, other ? mergeInkNotes(other, note) : note);
  }
  return { ...config, booknotes: [...booknotes.values()] };
};

/** A config read from disk with the book's drawings. */
export const withStoredInk = async <T extends Partial<BookConfig>>(
  fs: FileSystem,
  book: Pick<Book, 'hash'>,
  config: T,
): Promise<T> => {
  const path = inkPath(book);
  const known = onDiskOf(fs);
  known.delete(path);
  if (!(await fs.exists(path, 'Books'))) return config;
  // A read that fails is an error, as it is for the config beside it.
  const text = (await fs.readFile(path, 'Books', 'text')) as string;
  let stored: BookNote[];
  try {
    stored = unpackInkNotes(text);
  } catch (error) {
    console.warn('Failed to read the drawings of a book:', path, error);
    known.set(path, null);
    return config;
  }
  known.set(path, stored);
  return joinInk(config, stored);
};

/** Whether a book has a file of drawings on disk that nothing could be made of. */
export const hasUnreadInk = (fs: FileSystem, book: Pick<Book, 'hash'>) =>
  onDiskOf(fs).get(inkPath(book)) === null;

/**
 * Writes the drawings of a config to their file, if any changed or it is gone,
 * and returns what is left for the config's own. They stay in the config while
 * the file can't be read, for it may hold others.
 */
export const storeInk = async <T extends Partial<BookConfig>>(
  fs: FileSystem,
  book: Pick<Book, 'hash'>,
  config: T,
): Promise<T> => {
  if (!config.booknotes?.some(isInk)) return config;
  const path = inkPath(book);
  const known = onDiskOf(fs);
  // Never overwrite drawings this config was put together without.
  if (!known.has(path)) config = await withStoredInk(fs, book, config);
  const stored = known.get(path);
  if (stored === null) return config;
  const ink = config.booknotes!.filter(isInk);
  if (
    stored?.length !== ink.length ||
    ink.some((note, i) => note !== stored[i]) ||
    // Gone when another window imported a newer version of the book.
    !(await fs.exists(path, 'Books'))
  ) {
    await fs.writeFile(path, 'Books', packInkNotes(ink), { atomic: true, remakeDir: true });
    known.set(path, ink);
  }
  return { ...config, booknotes: config.booknotes!.filter((note) => !isInk(note)) };
};
