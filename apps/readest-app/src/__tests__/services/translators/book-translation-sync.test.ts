import { expect, test, vi } from 'vitest';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { createBookTranslationSync } from '@/services/translators/bookTranslationSync';

const createDestination = () => {
  const files = new Map<string, ArrayBuffer>();
  const scope = (book: string, kind: string) => [book, kind].join('/') + '/';
  const destination = {
    id: 'webdav',
    list: vi.fn(
      async (book: string, kind: string) =>
        new Set(
          [...files.keys()]
            .filter((key) => key.startsWith(scope(book, kind)))
            .map((key) => key.split('/').at(-1)!),
        ),
    ),
    read: vi.fn(
      async (book: string, kind: string, name: string) =>
        files.get(scope(book, kind) + name) ?? null,
    ),
    write: vi.fn(async (book: string, kind: string, name: string, body: ArrayBuffer) => {
      files.set(scope(book, kind) + name, body);
    }),
  } satisfies BookDataDestination;
  return { destination, files };
};

test('reuses a translation from a second device without uploading its source text', async () => {
  const { destination, files } = createDestination();
  const available = async () => [destination];
  const deviceA = createBookTranslationSync('book-a', available);
  const request = 'provider:en:fr:Hello from the book';
  await deviceA.write(request, 'Bonjour du livre');
  const [file] = files.values();
  expect(new TextDecoder().decode(file!)).not.toContain('Hello from the book');
  const deviceB = createBookTranslationSync('book-a', available);
  expect(await deviceB.read(request)).toBe('Bonjour du livre');
  await deviceB.write(request, 'Another translation');
  expect(destination.write).toHaveBeenCalledTimes(1);
  expect(await createBookTranslationSync('book-b', available).read(request)).toBeNull();
  expect(await deviceB.read('another-model:en:fr:Hello from the book')).toBeNull();
});

test('ignores corrupt files and falls back to other configured destinations', async () => {
  const first = createDestination();
  const second = createDestination();
  const destinations = async () => [first.destination, second.destination];
  const deviceA = createBookTranslationSync('book-a', destinations);
  await deviceA.write('key', 'translation');
  first.destination.read.mockResolvedValueOnce(
    new TextEncoder().encode('"bad bytes"').buffer as ArrayBuffer,
  );
  const deviceB = createBookTranslationSync('book-a', destinations);
  expect(await deviceB.read('key')).toBe('translation');
  expect(second.destination.read).toHaveBeenCalledTimes(1);
});

test('finds a saved translation even when another destination never lists', async () => {
  vi.useFakeTimers();
  try {
    const stalled = createDestination();
    const healthy = createDestination();
    await createBookTranslationSync('book', async () => [healthy.destination]).write(
      'key',
      'translation',
    );
    stalled.destination.list.mockReturnValue(new Promise(() => {}));
    const sync = createBookTranslationSync('book', async () => [
      stalled.destination,
      healthy.destination,
    ]);
    const found = sync.read('key');
    const missing = sync.read('missing');
    await vi.advanceTimersByTimeAsync(100);
    expect(await Promise.race([found, Promise.resolve('still waiting')])).toBe('translation');
    await vi.advanceTimersByTimeAsync(2000);
    expect(await Promise.race([missing, Promise.resolve('still waiting')])).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('allows a valid translation to replace corrupt bytes under the same name', async () => {
  const { destination, files } = createDestination();
  const available = async () => [destination];
  await createBookTranslationSync('book', available).write('key', 'translation');
  const [name] = files.keys();
  files.set(name!, new TextEncoder().encode('"bad bytes"').buffer as ArrayBuffer);
  const sync = createBookTranslationSync('book', available);
  expect(await sync.read('key')).toBeNull();
  await sync.write('key', 'translation');
  expect(await createBookTranslationSync('book', available).read('key')).toBe('translation');
});

test('falls back when a configured destination rejects its listing', async () => {
  const { destination } = createDestination();
  destination.list.mockRejectedValueOnce(new Error('Offline'));
  const sync = createBookTranslationSync('book', async () => [destination]);
  expect(await sync.read('key')).toBeNull();
  await sync.write('key', 'translation');
  expect(destination.write).not.toHaveBeenCalled();
});
