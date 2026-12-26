// @vitest-environment node
// A new volume opens in the page fit and direction its series was last read in
// (#9246), so neither has to be set again for every chapter.
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { Book, BookConfig, ViewSettings } from '@/types/book';

vi.mock('@/libs/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/document')>()),
  DocumentLoader: vi.fn(),
}));

import { DocumentLoader } from '@/libs/document';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';

const DEFAULTS = { zoomMode: 'fit-page', writingMode: 'auto', zoomLevel: 100 };

const volume = (hash: string, overrides: Partial<Book> = {}, series = 'Harbour Stories'): Book => ({
  hash,
  format: 'CBZ',
  title: hash,
  author: '',
  createdAt: 1,
  updatedAt: 1,
  downloadedAt: 1,
  metadata: { title: hash, author: '', language: 'en', series },
  ...overrides,
});
const read = (updatedAt: number): Partial<Book> => ({ progress: [3, 9], updatedAt });

// Opens `new` in a library with the other volumes, each with its saved settings.
const open = async (
  others: Book[],
  saved: Record<string, { location?: string; viewSettings: Partial<ViewSettings> }>,
  { layout = 'pre-paginated', book = volume('new') } = {},
) => {
  vi.mocked(DocumentLoader).mockImplementation(function () {
    const bookDoc = { metadata: { title: 'new' }, rendition: { layout }, sections: [] };
    return { open: async () => ({ book: bookDoc, format: book.format }) };
  } as never);
  useLibraryStore.getState().setLibrary([book, ...others]);
  const appService = {
    loadBookContent: async () => ({ file: new File([], 'new.cbz') }),
    resolveNativeBookFilePath: async () => null,
    loadBookNav: async () => null,
    saveBookNav: async () => {},
    getBookFileStamp: async () => undefined,
    loadBookConfig: async ({ hash }: Book) => ({
      updatedAt: 0,
      ...saved[hash],
      viewSettings: { ...DEFAULTS, ...saved[hash]?.viewSettings },
    }),
  };
  await useReaderStore
    .getState()
    .initViewState({ getAppService: async () => appService } as never, 'new', 'new-1');
  const { zoomMode, writingMode, zoomLevel } = useReaderStore.getState().getViewSettings('new-1')!;
  const config = useBookDataStore.getState().booksData['new']!.config as BookConfig;
  expect(config.viewSettings).toMatchObject({ zoomMode, writingMode, zoomLevel });
  return { zoomMode, writingMode, zoomLevel };
};

const tall = {
  location: 'cfi',
  viewSettings: { zoomMode: 'fit-height', writingMode: 'horizontal-rl', zoomLevel: 150 } as const,
};
const followed = { zoomMode: 'fit-height', writingMode: 'horizontal-rl', zoomLevel: 100 };

describe('opening a new volume of a series', () => {
  beforeEach(() => useBookDataStore.setState({ booksData: {} }));

  test('takes the fit and the direction of the volume read last, not its zoom', async () => {
    const wide = { location: 'cfi', viewSettings: { zoomMode: 'fit-width' } as const };
    const others = [volume('one', read(5)), volume('two', read(9)), volume('three')];
    expect(await open(others, { one: wide, two: tall, three: wide })).toEqual(followed);
  });

  test('leaves a volume opened before as it was', async () => {
    const own = { location: 'cfi', viewSettings: {} };
    expect(await open([volume('one', read(5))], { new: own, one: tall })).toEqual(DEFAULTS);
  });

  test("opens although another volume's settings can't be read", async () => {
    const others = [volume('one', read(5)), volume('two', read(9))];
    const failed = Object.defineProperty({ one: tall }, 'two', {
      get: () => {
        throw new Error('cannot be read');
      },
    });
    expect(await open(others, failed)).toEqual(followed);
  });

  test('ignores other series, other formats, deleted books and reflowable books', async () => {
    const others = [
      volume('one', read(5), 'Another Series'),
      volume('two', { ...read(5), format: 'PDF' }),
      volume('three', { ...read(5), deletedAt: 6 }),
    ];
    expect(await open(others, { one: tall, two: tall, three: tall })).toEqual(DEFAULTS);

    useBookDataStore.setState({ booksData: {} });
    const novel = { layout: 'reflowable', book: volume('new', { format: 'EPUB' }) };
    const first = volume('one', { ...read(5), format: 'EPUB' });
    expect(await open([first], { one: tall }, novel)).toEqual(DEFAULTS);
  });
});
