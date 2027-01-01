// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  canPairAudiobook,
  isAudiobook,
  buildAbsEbookUrl,
  makeAbsCompanionEbookPath,
  makeAbsFilePath,
  parseAbsFilePath,
  splitLibraryOpenIds,
} from '@/utils/audiobook';
import type { Book } from '@/types/book';

describe('audiobook helpers', () => {
  it('builds and parses abs:// file paths round-trip', () => {
    const path = makeAbsFilePath('server-1', 'item-abc');
    expect(path).toBe('abs://server-1/item-abc');
    expect(parseAbsFilePath(path)).toEqual({ serverId: 'server-1', itemId: 'item-abc' });
  });

  it('builds and parses the path of the ebook in an item with audio (#8483)', () => {
    const path = makeAbsCompanionEbookPath('server-1', 'item-abc');
    expect(path).toBe('abs-ebook://server-1/item-abc');
    expect(parseAbsFilePath(path)).toEqual({
      serverId: 'server-1',
      itemId: 'item-abc',
      companion: true,
    });
    expect(parseAbsFilePath(makeAbsFilePath('server-1', 'item-abc'))?.companion).toBeFalsy();
    expect(parseAbsFilePath('abs-ebook://only-server')).toBeNull();
  });

  it('builds an authenticated ABS ebook URL', () => {
    expect(buildAbsEbookUrl({ url: 'https://abs.example/', accessToken: 'a+b&c' }, 'item/1')).toBe(
      'https://abs.example/api/items/item%2F1/ebook?token=a%2Bb%26c',
    );
  });

  it('parseAbsFilePath rejects non-abs paths', () => {
    expect(parseAbsFilePath('/books/x.epub')).toBeNull();
    expect(parseAbsFilePath(undefined)).toBeNull();
    expect(parseAbsFilePath('abs://only-server')).toBeNull();
  });

  it('isAudiobook keys on the ABS format', () => {
    expect(isAudiobook({ format: 'ABS' })).toBe(true);
    expect(isAudiobook({ format: 'EPUB' })).toBe(false);
    expect(
      isAudiobook({
        format: 'ABS',
        metadata: { title: 'Ebook', author: 'A', language: '', absMediaType: 'ebook' },
      }),
    ).toBe(false);
  });

  it('isAudiobook is true for an M4B imported into the library (#9153)', () => {
    expect(isAudiobook({ format: 'M4B' })).toBe(true);
  });

  it.each(['M4A', 'MP3'] as const)('isAudiobook is true for an imported %s (#10219)', (format) => {
    expect(isAudiobook({ format })).toBe(true);
  });
});

describe('splitLibraryOpenIds', () => {
  const books: Record<string, Pick<Book, 'format' | 'metadata'>> = {
    a1: { format: 'ABS' },
    a2: { format: 'ABS' },
    e1: { format: 'EPUB', metadata: undefined },
    e2: { format: 'EPUB', metadata: undefined },
    absEbook: {
      format: 'ABS',
      metadata: { title: 'E', author: 'A', language: '', absMediaType: 'ebook' },
    },
  };
  const lookup = (hash: string) => books[hash];

  it('routes a single audiobook straight to the player', () => {
    expect(splitLibraryOpenIds(['a1'], lookup)).toEqual({
      audiobookHash: 'a1',
      readerIds: [],
      droppedAudiobooks: false,
    });
  });

  it('leaves a single reader book untouched', () => {
    expect(splitLibraryOpenIds(['e1'], lookup)).toEqual({
      audiobookHash: null,
      readerIds: ['e1'],
      droppedAudiobooks: false,
    });
  });

  it('leaves a streamed ABS ebook in the reader ids', () => {
    expect(splitLibraryOpenIds(['absEbook'], lookup)).toEqual({
      audiobookHash: null,
      readerIds: ['absEbook'],
      droppedAudiobooks: false,
    });
  });

  it('drops audiobooks out of a mixed multi-open and flags the drop', () => {
    expect(splitLibraryOpenIds(['e1', 'a1', 'e2'], lookup)).toEqual({
      audiobookHash: null,
      readerIds: ['e1', 'e2'],
      droppedAudiobooks: true,
    });
  });

  it('drops every id when a multi-open is all audiobooks', () => {
    expect(splitLibraryOpenIds(['a1', 'a2'], lookup)).toEqual({
      audiobookHash: null,
      readerIds: [],
      droppedAudiobooks: true,
    });
  });

  it('does not flag a drop when a multi-open has no audiobooks', () => {
    expect(splitLibraryOpenIds(['e1', 'e2'], lookup)).toEqual({
      audiobookHash: null,
      readerIds: ['e1', 'e2'],
      droppedAudiobooks: false,
    });
  });
});

describe('canPairAudiobook', () => {
  const toc = [{ id: 0, label: 'Chapter 1', href: 'ch1.xhtml' }];
  const epubDoc = { toc, rendition: { layout: 'reflowable' } };

  it('allows a reflowable EPUB with a table of contents', () => {
    expect(
      canPairAudiobook({ book: { format: 'EPUB' }, docFormat: 'EPUB', bookDoc: epubDoc }),
    ).toBe(true);
    expect(canPairAudiobook({ book: { format: 'EPUB' }, bookDoc: { toc } })).toBe(true);
  });

  it('allows an EPUB streamed from Audiobookshelf, whose stub format is ABS', () => {
    expect(canPairAudiobook({ book: { format: 'ABS' }, docFormat: 'EPUB', bookDoc: epubDoc })).toBe(
      true,
    );
  });

  it('rejects other formats streamed from Audiobookshelf', () => {
    expect(canPairAudiobook({ book: { format: 'ABS' }, docFormat: 'MOBI', bookDoc: { toc } })).toBe(
      false,
    );
    expect(
      canPairAudiobook({
        book: { format: 'ABS' },
        docFormat: 'PDF',
        bookDoc: { toc, rendition: { layout: 'pre-paginated' } },
      }),
    ).toBe(false);
  });

  it('rejects fixed-layout EPUBs, books without a table of contents, and unloaded books', () => {
    expect(
      canPairAudiobook({
        book: { format: 'EPUB' },
        docFormat: 'EPUB',
        bookDoc: { toc, rendition: { layout: 'pre-paginated' } },
      }),
    ).toBe(false);
    expect(
      canPairAudiobook({ book: { format: 'EPUB' }, docFormat: 'EPUB', bookDoc: { toc: [] } }),
    ).toBe(false);
    expect(canPairAudiobook({ book: { format: 'EPUB' }, docFormat: 'EPUB', bookDoc: null })).toBe(
      false,
    );
    expect(canPairAudiobook(null)).toBe(false);
  });
});
