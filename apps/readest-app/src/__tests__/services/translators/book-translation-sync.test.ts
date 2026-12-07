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
  const deviceA = createBookTranslationSync('book-a', Promise.resolve([destination]));
  const request = 'provider:en:fr:Hello from the book';
  await deviceA.write(request, 'Bonjour du livre');
  const [file] = files.values();
  expect(new TextDecoder().decode(file!)).not.toContain('Hello from the book');
  const deviceB = createBookTranslationSync('book-a', Promise.resolve([destination]));
  expect(await deviceB.read(request)).toBe('Bonjour du livre');
  await deviceB.write(request, 'Another translation');
  expect(destination.write).toHaveBeenCalledTimes(1);
  expect(
    await createBookTranslationSync('book-b', Promise.resolve([destination])).read(request),
  ).toBeNull();
  expect(await deviceB.read('another-model:en:fr:Hello from the book')).toBeNull();
});

test('ignores corrupt files and falls back to other configured destinations', async () => {
  const first = createDestination();
  const second = createDestination();
  const destinations = Promise.resolve([first.destination, second.destination]);
  const deviceA = createBookTranslationSync('book-a', destinations);
  await deviceA.write('key', 'translation');
  first.destination.read.mockResolvedValueOnce(
    new TextEncoder().encode('"bad bytes"').buffer as ArrayBuffer,
  );
  const deviceB = createBookTranslationSync('book-a', destinations);
  expect(await deviceB.read('key')).toBe('translation');
  expect(second.destination.read).toHaveBeenCalledTimes(1);
});
