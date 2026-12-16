import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import { registerOfflineNarrationProvider } from '@/services/audiobook/offlineNarration';
import { loadOverlayRecording } from '@/services/audiobookshelf/overlayRecording';
import { useABSServerStore } from '@/store/absServerStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book, PairedAudiobook } from '@/types/book';
import type { AppService } from '@/types/system';

const getItemExpanded = vi.hoisted(() => vi.fn());
const createBookOrbitClient = vi.hoisted(() => vi.fn());
vi.mock('@/services/audiobookshelf/createClient', () => ({
  createAbsClient: () => ({ getItemExpanded }),
}));
vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient,
}));

const smil = (n: number, seconds: number) =>
  `<smil xmlns="http://www.w3.org/ns/SMIL"><body><par><text src="../Text/ch${n}.xhtml#s1"/><audio src="../Audio/${n}.mp3" clipBegin="0s" clipEnd="${seconds}s"/></par></body></smil>`;

// Two chapters of a read-aloud EPUB, 10 s and 20 s long.
const bookDoc = {
  sections: [1, 2].map((n) => ({ mediaOverlay: { href: `OEBPS/Smil/ch${n}.smil` } })),
  loadText: async (href: string) => (href.includes('ch1') ? smil(1, 10.1) : smil(2, 20.1)),
  loadBlob: vi.fn(),
} as unknown as BookDoc;

const companion = {
  hash: 'h1',
  format: 'ABS',
  filePath: 'abs-ebook://srv1/item1',
  metadata: { absMediaType: 'ebook' },
} as unknown as Book;

const track = {
  index: 1,
  startOffset: 0,
  duration: 30,
  contentUrl: '/file/1',
  mimeType: 'audio/mp4',
  codec: 'aac',
};
const item = (duration = 30) => ({
  id: 'item1',
  mediaType: 'book',
  media: {
    metadata: { title: 'Two Chapters', narrators: ['Jane Reader'] },
    duration,
    tracks: [{ ...track, duration }],
    chapters: [
      { id: 0, start: 0, end: 10, title: 'One' },
      { id: 1, start: 10, end: duration, title: 'Two' },
    ],
  },
});

const load = (book = companion) => loadOverlayRecording({} as AppService, book, bookDoc);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  getItemExpanded.mockReset().mockResolvedValue(item());
  createBookOrbitClient.mockReset().mockReturnValue({});
  registerOfflineNarrationProvider('bookorbit', null);
  useLibraryStore.setState({ library: [], libraryLoaded: true });
  useABSServerStore.setState({ servers: [{ id: 'srv1', name: 'Home', url: 'http://abs.local' }] });
});

describe('loadOverlayRecording', () => {
  it("finds the item's audiobook and where each chapter of the EPUB starts in it", async () => {
    expect(await load()).toEqual({
      href: 'abs://srv1/item1',
      narrator: 'Jane Reader',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: {
        kind: 'audiobookshelf',
        serverId: 'srv1',
        itemId: 'item1',
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/file/1' }],
      },
    });
  });

  it('leaves out an audiobook of another length: the timings belong to a different recording', async () => {
    getItemExpanded.mockResolvedValue(item(60));
    expect(await load()).toBeNull();
  });

  // What Chromium answers; it plays `audio/mp4` only "maybe", whatever is inside.
  const chromium = (type: string) =>
    ['audio/mp4; codecs="mp4a.40.2"', 'audio/mp4; codecs="flac"', 'audio/mpeg'].includes(type)
      ? 'probably'
      : type === 'audio/mp4'
        ? 'maybe'
        : '';
  it.each([
    ['aac', 'audio/mp4', true],
    ['mp3', 'audio/mpeg', true],
    ['flac', 'audio/mp4', true],
    ['alac', 'audio/mp4', false],
    ['ac3', 'audio/mp4', false],
    ['eac3', 'audio/mp4', false],
    ['dts', 'audio/mp4', false],
    ['wmav2', 'audio/x-ms-wma', false],
  ])('streams only what this app can decode: %s in %s', async (codec, mimeType, streams) => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(chromium);
    const playable = item();
    playable.media.tracks = [{ ...track, codec, mimeType }];
    getItemExpanded.mockResolvedValue(playable);
    expect(!!(await load())).toBe(streams);
  });

  it('leaves out AAC where the app has no decoder for it, as on most Linux builds', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type) =>
      type === 'audio/mp4' ? 'maybe' : '',
    );
    expect(await load()).toBeNull();
  });

  it('has none when the server is unreachable or no longer set up', async () => {
    getItemExpanded.mockRejectedValue(new Error('offline'));
    expect(await load()).toBeNull();
    useABSServerStore.setState({ servers: [] });
    expect(await load()).toBeNull();
  });

  it('asks the server only for an ebook that shares its item with an audiobook', async () => {
    expect(await load({ ...companion, filePath: 'abs://srv1/item1' })).toBeNull();
    expect(await load({ hash: 'h2', format: 'EPUB' } as Book)).toBeNull();
    expect(getItemExpanded).not.toHaveBeenCalled();
  });

  it('uses a BookOrbit-paired audiobook for an audio-stripped SMIL EPUB even without chapter mappings', async () => {
    const bookOrbitPaired: PairedAudiobook = {
      version: 1,
      title: 'Two Chapters',
      narrator: 'BookOrbit Narrator',
      files: [{ id: 'bookorbit', name: 'Two Chapters', path: 'bookorbit://8', duration: 30 }],
      chapters: [
        { id: 'c1', fileId: 'bookorbit', label: 'One', start: 0, end: 10 },
        { id: 'c2', fileId: 'bookorbit', label: 'Two', start: 10, end: 30 },
      ],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'bookorbit',
        bookId: 8,
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/assets/1.m4b' }],
      },
    };
    const epubBook = { hash: 'h2', format: 'EPUB' } as Book;

    expect(
      await loadOverlayRecording({} as AppService, epubBook, bookDoc, bookOrbitPaired),
    ).toEqual({
      href: 'bookorbit://8',
      narrator: 'BookOrbit Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: bookOrbitPaired.source,
    });
    expect(getItemExpanded).not.toHaveBeenCalled();
  });

  it('uses a locally-paired single-file M4B audiobook for an audio-stripped SMIL EPUB', async () => {
    const localM4b: PairedAudiobook = {
      version: 1,
      title: 'Two Chapters',
      narrator: 'Local Narrator',
      files: [{ id: 'f0', name: 'book.m4b', path: 'h2/audiobook/book.m4b', duration: 30 }],
      chapters: [
        { id: 'f0:0', fileId: 'f0', label: 'One', start: 0, end: 10 },
        { id: 'f0:1', fileId: 'f0', label: 'Two', start: 10, end: 30 },
      ],
      mappings: [{ ebookChapterId: 'ch1.xhtml', audioChapterId: 'f0:0' }],
      createdAt: 1,
    };
    const epubBook = { hash: 'h2', format: 'EPUB' } as Book;

    expect(await loadOverlayRecording({} as AppService, epubBook, bookDoc, localM4b)).toEqual({
      href: 'h2/audiobook/book.m4b',
      narrator: 'Local Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
    });
  });

  it('uses a locally-paired multi-file audiobook with cumulative track offsets', async () => {
    const localMulti: PairedAudiobook = {
      version: 1,
      narrator: 'Multi Narrator',
      files: [
        { id: 'f0', name: '01.mp3', path: 'h2/audiobook/01.mp3', duration: 10 },
        { id: 'f1', name: '02.mp3', path: 'h2/audiobook/02.mp3', duration: 20 },
      ],
      chapters: [
        { id: 'f0:0', fileId: 'f0', label: 'One', start: 0, end: 10 },
        { id: 'f1:0', fileId: 'f1', label: 'Two', start: 0, end: 20 },
      ],
      mappings: [],
      createdAt: 1,
    };
    const epubBook = { hash: 'h2', format: 'EPUB' } as Book;

    expect(await loadOverlayRecording({} as AppService, epubBook, bookDoc, localMulti)).toEqual({
      href: 'h2/audiobook/01.mp3',
      narrator: 'Multi Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      localTracks: [
        { path: 'h2/audiobook/01.mp3', startOffset: 0, duration: 10 },
        { path: 'h2/audiobook/02.mp3', startOffset: 10, duration: 20 },
      ],
    });
  });

  // Several local files play in the web view, which on standard Linux builds
  // has no AAC: the native player still plays them chapter by chapter there.
  it('leaves out local M4A files the web view has no decoder for', async () => {
    vi.mocked(HTMLMediaElement.prototype.canPlayType).mockImplementation((type) =>
      type.includes('mp4a') ? '' : 'probably',
    );
    const localM4a: PairedAudiobook = {
      version: 1,
      files: [
        { id: 'f0', name: '01.m4a', path: 'h2/audiobook/01.m4a', duration: 10 },
        { id: 'f1', name: '02.m4a', path: 'h2/audiobook/02.m4a', duration: 20 },
      ],
      chapters: [],
      mappings: [],
      createdAt: 1,
    };
    const epubBook = { hash: 'h2', format: 'EPUB' } as Book;

    expect(await loadOverlayRecording({} as AppService, epubBook, bookDoc, localM4a)).toBeNull();
    const mp3s: PairedAudiobook = {
      ...localM4a,
      files: localM4a.files.map((file) => ({ ...file, path: file.path.replace('.m4a', '.mp3') })),
    };
    expect(await loadOverlayRecording({} as AppService, epubBook, bookDoc, mp3s)).not.toBeNull();
  });

  it('takes a paired recording only within the 3-second duration tolerance', async () => {
    const makeLocal = (duration: number): PairedAudiobook => ({
      version: 1,
      files: [{ id: 'f0', name: 'book.m4b', path: 'h2/audiobook/book.m4b', duration }],
      chapters: [{ id: 'f0:0', fileId: 'f0', label: 'One', start: 0, end: duration }],
      mappings: [],
      createdAt: 1,
    });
    const epubBook = { hash: 'h2', format: 'EPUB' } as Book;

    // SMIL total duration is 10.1 + 20.1 = 30.2s; 33.2s is right on the 3s tolerance.
    expect(
      await loadOverlayRecording({} as AppService, epubBook, bookDoc, makeLocal(33.2)),
    ).not.toBeNull();

    // 33.5s is 3.3s off (> 3s).
    expect(
      await loadOverlayRecording({} as AppService, epubBook, bookDoc, makeLocal(33.5)),
    ).toBeNull();
  });

  it('uses live companion fetch when pairedAudiobook points to the same ABS companion item', async () => {
    const sameCompanionPairing: PairedAudiobook = {
      version: 1,
      narrator: 'Stale Narrator',
      files: [{ id: 'abs', name: 'Two Chapters', path: 'abs://srv1/item1', duration: 30 }],
      chapters: [{ id: 'abs:0', fileId: 'abs', label: 'One', start: 0, end: 30 }],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'audiobookshelf',
        serverId: 'srv1',
        itemId: 'item1',
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/file/1' }],
      },
    };
    const result = await loadOverlayRecording(
      {} as AppService,
      companion,
      bookDoc,
      sameCompanionPairing,
    );
    expect(getItemExpanded).toHaveBeenCalledWith('item1');
    expect(result?.narrator).toBe('Jane Reader');
  });

  it('prefers manually re-paired different ABS item over the original ABS companion', async () => {
    const otherAbsPairing: PairedAudiobook = {
      version: 1,
      narrator: 'Re-paired Narrator',
      files: [{ id: 'abs', name: 'Other', path: 'abs://srv1/item2', duration: 30 }],
      chapters: [
        { id: 'abs:0', fileId: 'abs', label: 'One', start: 0, end: 10 },
        { id: 'abs:1', fileId: 'abs', label: 'Two', start: 10, end: 30 },
      ],
      mappings: [],
      createdAt: 2,
      source: {
        kind: 'audiobookshelf',
        serverId: 'srv1',
        itemId: 'item2',
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/file/2' }],
      },
    };
    const result = await loadOverlayRecording(
      {} as AppService,
      companion,
      bookDoc,
      otherAbsPairing,
    );
    expect(getItemExpanded).not.toHaveBeenCalled();
    expect(result).toEqual({
      href: 'abs://srv1/item2',
      narrator: 'Re-paired Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: otherAbsPairing.source,
    });
  });

  it('rejects a recording paired from a deleted Audiobookshelf server', async () => {
    const epubBook = { hash: 'h2', format: 'EPUB' } as Book;
    const manualAbs: PairedAudiobook = {
      version: 1,
      files: [{ id: 'abs', name: 'Book', path: 'abs://srv1/item2', duration: 30 }],
      chapters: [],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'audiobookshelf',
        serverId: 'srv1',
        itemId: 'item2',
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/file/2' }],
      },
    };
    useABSServerStore.setState({
      servers: [{ id: 'srv1', name: 'Home', url: 'http://abs.local', deletedAt: 123 }],
    });
    expect(await loadOverlayRecording({} as AppService, epubBook, bookDoc, manualAbs)).toBeNull();
  });

  it('returns null for a BookOrbit-paired audiobook when BookOrbit is not configured', async () => {
    createBookOrbitClient.mockReturnValue(null);
    const epubBook = { hash: 'h2', format: 'EPUB' } as Book;
    const bookOrbitPairing: PairedAudiobook = {
      version: 1,
      files: [{ id: 'bookorbit', name: 'Two Chapters', path: 'bookorbit://8', duration: 30 }],
      chapters: [
        { id: 'c1', fileId: 'bookorbit', label: 'One', start: 0, end: 10 },
        { id: 'c2', fileId: 'bookorbit', label: 'Two', start: 10, end: 30 },
      ],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'bookorbit',
        bookId: 8,
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/assets/1.m4b' }],
      },
    };
    expect(
      await loadOverlayRecording({} as AppService, epubBook, bookDoc, bookOrbitPairing),
    ).toBeNull();
  });

  const setOfflineAbsBook = (itemId = 'item1') =>
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-book',
          format: 'ABS',
          filePath: `abs://srv1/${itemId}`,
          absDownloadedAt: 1000,
        } as Book,
      ],
      libraryLoaded: true,
    });

  const makeOfflineAbsApp = (codec = 'aac', opts: { exists?: boolean; size?: number } = {}) => {
    const manifest = {
      version: 1,
      duration: 30,
      tracks: [
        {
          index: 1,
          startOffset: 0,
          duration: 30,
          contentUrl: 'abs-book/abs-offline/1.m4b',
          mimeType: 'audio/mp4',
          codec,
        },
      ],
      chapters: [
        { id: 0, start: 0, end: 10, title: 'One' },
        { id: 1, start: 10, end: 30, title: 'Two' },
      ],
    };
    return {
      exists: vi.fn(async (p: string) =>
        p.endsWith('manifest.json') ? true : (opts.exists ?? true),
      ),
      readFile: vi.fn(async () => JSON.stringify(manifest)),
      stats: vi.fn(async () => ({ size: opts.size ?? 1024 })),
    } as unknown as AppService;
  };

  it('prefers an intact offline ABS download over streaming for a companion ebook', async () => {
    setOfflineAbsBook();
    useABSServerStore.setState({ servers: [] });
    getItemExpanded.mockRejectedValue(new Error('offline'));
    const rec = await loadOverlayRecording(makeOfflineAbsApp(), companion, bookDoc);
    expect(rec?.source).toMatchObject({
      kind: 'audiobookshelf',
      serverId: 'srv1',
      itemId: 'item1',
    });
    expect(rec?.offsets.get('OEBPS/Audio/2.mp3')).toBe(10);
    expect(getItemExpanded).not.toHaveBeenCalled();
  });

  it('returns null without streaming fallback when offline ABS tracks use an undecodable codec', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((t) =>
      t.includes('alac') ? '' : 'probably',
    );
    setOfflineAbsBook();
    expect(await loadOverlayRecording(makeOfflineAbsApp('alac'), companion, bookDoc)).toBeNull();
    expect(getItemExpanded).not.toHaveBeenCalled();
  });

  it('falls back to ABS streaming when an offline track is missing or 0 bytes', async () => {
    setOfflineAbsBook();
    const rec = await loadOverlayRecording(
      makeOfflineAbsApp('aac', { size: 0 }),
      companion,
      bookDoc,
    );
    expect(getItemExpanded).toHaveBeenCalledWith('item1');
    expect(rec?.source?.tracks[0]?.contentUrl).toBe('/file/1');
  });

  it('resolves an ABS-paired EPUB offline even when the ABS server is removed', async () => {
    setOfflineAbsBook('item2');
    useABSServerStore.setState({ servers: [] });
    const pairedAbs: PairedAudiobook = {
      version: 1,
      files: [{ id: 'abs', name: 'Sample Book', path: 'abs://srv1/item2', duration: 30 }],
      chapters: [],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'audiobookshelf',
        serverId: 'srv1',
        itemId: 'item2',
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/file/2' }],
      },
    };
    const rec = await loadOverlayRecording(
      makeOfflineAbsApp(),
      { hash: 'h2', format: 'EPUB' } as Book,
      bookDoc,
      pairedAbs,
    );
    expect(rec?.offsets.get('OEBPS/Audio/2.mp3')).toBe(10);
  });

  it('resolves a BookOrbit-paired EPUB via the offline provider hook without a live client', async () => {
    createBookOrbitClient.mockReturnValue(null);
    registerOfflineNarrationProvider('bookorbit', {
      findManifest: async () => ({
        duration: 30,
        chapters: [{ start: 0 }, { start: 10 }],
        tracks: [{ startOffset: 0, duration: 30, contentUrl: 'h2/bookorbit-offline/1.m4b' }],
      }),
    });
    const bookOrbitPairing: PairedAudiobook = {
      version: 1,
      files: [{ id: 'bookorbit', name: 'Two Chapters', path: 'bookorbit://8', duration: 30 }],
      chapters: [],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'bookorbit',
        bookId: 8,
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: '/assets/1.m4b' }],
      },
    };
    const rec = await loadOverlayRecording(
      makeOfflineAbsApp(),
      { hash: 'h2', format: 'EPUB' } as Book,
      bookDoc,
      bookOrbitPairing,
    );
    expect(rec?.bookHash).toBe('h2');
    expect(rec?.offsets.get('OEBPS/Audio/2.mp3')).toBe(10);
  });
});
