import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import { loadOverlayRecording } from '@/services/audiobookshelf/overlayRecording';
import { useABSServerStore } from '@/store/absServerStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book, PairedAudiobook } from '@/types/book';
import type { AppService } from '@/types/system';
import { getAbsOfflineDir, getBookOrbitOfflineDir } from '@/utils/audiobook';

const { getItemExpanded, createBookOrbitClientMock } = vi.hoisted(() => ({
  getItemExpanded: vi.fn(),
  createBookOrbitClientMock: vi.fn(),
}));
vi.mock('@/services/audiobookshelf/createClient', () => ({
  createAbsClient: () => ({ getItemExpanded }),
}));
vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: createBookOrbitClientMock,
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
  createBookOrbitClientMock.mockReset().mockReturnValue({});
  useABSServerStore.setState({ servers: [{ id: 'srv1', name: 'Home', url: 'http://abs.local' }] });
  useLibraryStore.setState({ library: [], libraryLoaded: true });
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

  it('prefers a locally downloaded offline ABS audiobook even when the server is unreachable', async () => {
    const dir = getAbsOfflineDir('abs-audio-hash');
    const trackPath = `${dir}/1-book.m4b`;
    const offlineManifest = {
      itemId: 'item1',
      duration: 30,
      chapters: [
        { id: 0, start: 0, end: 10, title: 'One' },
        { id: 1, start: 10, end: 30, title: 'Two' },
      ],
      tracks: [{ ...track, contentUrl: trackPath }],
    };
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-audio-hash',
          format: 'ABS',
          filePath: 'abs://srv1/item1',
          absDownloadedAt: 1000,
        } as unknown as Book,
      ],
      libraryLoaded: true,
    });
    // Server is completely offline!
    getItemExpanded.mockRejectedValue(new Error('offline'));
    const appService = {
      exists: vi.fn(async (path: string) => path === trackPath),
      readFile: vi.fn(async () => JSON.stringify(offlineManifest)),
    } as unknown as AppService;

    const recording = await loadOverlayRecording(appService, companion, bookDoc);

    expect(getItemExpanded).not.toHaveBeenCalled();
    expect(recording).toEqual({
      href: 'abs://srv1/item1',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: {
        kind: 'audiobookshelf',
        serverId: 'srv1',
        itemId: 'item1',
        tracks: [{ index: 1, startOffset: 0, duration: 30, contentUrl: trackPath }],
      },
    });
  });

  it('returns null immediately when an offline ABS audiobook uses an undecodable codec', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(chromium);
    const dir = getAbsOfflineDir('abs-audio-hash');
    const trackPath = `${dir}/1-book.m4b`;
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-audio-hash',
          format: 'ABS',
          filePath: 'abs://srv1/item1',
          absDownloadedAt: 1000,
        } as unknown as Book,
      ],
      libraryLoaded: true,
    });
    const appService = {
      exists: vi.fn(async (path: string) => path === trackPath),
      readFile: vi.fn(async () =>
        JSON.stringify({
          itemId: 'item1',
          duration: 30,
          chapters: [],
          tracks: [{ ...track, codec: 'alac', contentUrl: trackPath }],
        }),
      ),
    } as unknown as AppService;

    const recording = await loadOverlayRecording(appService, companion, bookDoc);

    expect(recording).toBeNull();
    expect(getItemExpanded).not.toHaveBeenCalled();
  });

  it('resolves a BookOrbit-paired audio-stripped read-along EPUB using its offline copy or paired source', async () => {
    const epubBook = { hash: 'bo-epub', format: 'EPUB' } as unknown as Book;
    const paired: PairedAudiobook = {
      version: 1,
      narrator: 'BookOrbit Narrator',
      files: [{ id: 'bookorbit', name: 'Two Chapters', path: 'bookorbit://7', duration: 30 }],
      chapters: [
        { id: 'c1', fileId: 'bookorbit', label: 'One', start: 0, end: 10 },
        { id: 'c2', fileId: 'bookorbit', label: 'Two', start: 10, end: 30 },
      ],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'bookorbit',
        bookId: 7,
        tracks: [
          {
            index: 0,
            startOffset: 0,
            duration: 30,
            contentUrl: '/api/v1/audiobooks/7/a/1/content',
          },
        ],
      },
    };
    const dir = getBookOrbitOfflineDir('bo-epub');
    const trackPath = `${dir}/1-a1.m4b`;
    const offlineManifest = {
      bookId: 7,
      revision: 'rev-1',
      duration: 30,
      chapters: [
        { id: 1, start: 0, end: 10, title: 'One' },
        { id: 2, start: 10, end: 30, title: 'Two' },
      ],
      assetIds: ['a1'],
      tracks: [
        { index: 0, startOffset: 0, duration: 30, contentUrl: trackPath, mimeType: 'audio/mp4' },
      ],
    };
    const appService = {
      exists: vi.fn(async (path: string) => path === trackPath),
      readFile: vi.fn(async () => JSON.stringify(offlineManifest)),
    } as unknown as AppService;

    // Even without a BookOrbit server client, the offline copy still resolves.
    createBookOrbitClientMock.mockReturnValue(null);
    const recording = await loadOverlayRecording(appService, epubBook, bookDoc, paired);

    expect(recording).toEqual({
      href: 'bookorbit://7',
      bookHash: 'bo-epub',
      narrator: 'BookOrbit Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: paired.source,
    });

    // Without an offline copy and without a configured BookOrbit client, returns null.
    const noOfflineAppService = {
      exists: vi.fn(async () => false),
      readFile: vi.fn(async () => {
        throw new Error('not found');
      }),
    } as unknown as AppService;
    expect(await loadOverlayRecording(noOfflineAppService, epubBook, bookDoc, paired)).toBeNull();

    // With a configured BookOrbit client and no offline copy, falls back to paired source/chapters.
    createBookOrbitClientMock.mockReturnValue({});
    expect(await loadOverlayRecording(noOfflineAppService, epubBook, bookDoc, paired)).toEqual({
      href: 'bookorbit://7',
      bookHash: 'bo-epub',
      narrator: 'BookOrbit Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: paired.source,
    });
  });

  it('resolves an ABS-paired EPUB in both offline and streaming-fallback modes', async () => {
    const epubBook = { hash: 'abs-epub', format: 'EPUB' } as unknown as Book;
    const absPaired: PairedAudiobook = {
      version: 1,
      narrator: 'ABS Paired Narrator',
      files: [{ id: 'abs', name: 'Two Chapters', path: 'abs://srv1/item1', duration: 30 }],
      chapters: [
        { id: 'c1', fileId: 'abs', label: 'One', start: 0, end: 10 },
        { id: 'c2', fileId: 'abs', label: 'Two', start: 10, end: 30 },
      ],
      mappings: [],
      createdAt: 1,
      source: {
        kind: 'audiobookshelf',
        serverId: 'srv1',
        itemId: 'item1',
        tracks: [{ ...track, contentUrl: '/file/1' }],
      },
    };
    const dir = getAbsOfflineDir('abs-audio-hash');
    const trackPath = `${dir}/1-book.m4b`;
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-audio-hash',
          format: 'ABS',
          filePath: 'abs://srv1/item1',
          absDownloadedAt: 1000,
        } as unknown as Book,
      ],
      libraryLoaded: true,
    });
    const offlineAppService = {
      exists: vi.fn(async (path: string) => path === trackPath),
      readFile: vi.fn(async () =>
        JSON.stringify({
          itemId: 'item1',
          duration: 30,
          chapters: [
            { id: 0, start: 0, end: 10, title: 'One' },
            { id: 1, start: 10, end: 30, title: 'Two' },
          ],
          tracks: [{ ...track, contentUrl: trackPath }],
        }),
      ),
    } as unknown as AppService;
    // Offline mode works even when server is removed from store.
    useABSServerStore.setState({ servers: [] });
    expect(await loadOverlayRecording(offlineAppService, epubBook, bookDoc, absPaired)).toEqual({
      href: 'abs://srv1/item1',
      narrator: 'ABS Paired Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: absPaired.source,
    });

    // Streaming-fallback mode when no offline files exist and server is configured.
    useABSServerStore.setState({
      servers: [{ id: 'srv1', name: 'Home', url: 'http://abs.local' }],
    });
    const noOfflineAppService = {
      exists: vi.fn(async () => false),
      readFile: vi.fn(async () => {
        throw new Error('not found');
      }),
    } as unknown as AppService;
    expect(await loadOverlayRecording(noOfflineAppService, epubBook, bookDoc, absPaired)).toEqual({
      href: 'abs://srv1/item1',
      narrator: 'ABS Paired Narrator',
      offsets: new Map([
        ['OEBPS/Audio/1.mp3', 0],
        ['OEBPS/Audio/2.mp3', 10],
      ]),
      source: absPaired.source,
    });
  });

  it('falls back to getItemExpanded for companion ebook when offline ABS manifest exists but track file is missing', async () => {
    const dir = getAbsOfflineDir('abs-audio-hash');
    const trackPath = `${dir}/1-book.m4b`;
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-audio-hash',
          format: 'ABS',
          filePath: 'abs://srv1/item1',
          absDownloadedAt: 1000,
        } as unknown as Book,
      ],
      libraryLoaded: true,
    });
    const missingTrackAppService = {
      exists: vi.fn(async () => false),
      readFile: vi.fn(async () =>
        JSON.stringify({
          itemId: 'item1',
          duration: 30,
          chapters: [],
          tracks: [{ ...track, contentUrl: trackPath }],
        }),
      ),
    } as unknown as AppService;

    const recording = await loadOverlayRecording(missingTrackAppService, companion, bookDoc);

    expect(getItemExpanded).toHaveBeenCalledWith('item1');
    expect(recording).toEqual({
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

  it('rejects a zero-byte offline ABS track via appService.stats and falls back to getItemExpanded', async () => {
    const dir = getAbsOfflineDir('abs-audio-hash');
    const trackPath = `${dir}/1-book.m4b`;
    useLibraryStore.setState({
      library: [
        {
          hash: 'abs-audio-hash',
          format: 'ABS',
          filePath: 'abs://srv1/item1',
          absDownloadedAt: 1000,
        } as unknown as Book,
      ],
      libraryLoaded: true,
    });
    const zeroByteAppService = {
      exists: vi.fn(async (path: string) => path === trackPath),
      stats: vi.fn(async () => ({ size: 0 })),
      readFile: vi.fn(async () =>
        JSON.stringify({
          itemId: 'item1',
          duration: 30,
          chapters: [],
          tracks: [{ ...track, contentUrl: trackPath }],
        }),
      ),
    } as unknown as AppService;

    const recording = await loadOverlayRecording(zeroByteAppService, companion, bookDoc);

    expect(getItemExpanded).toHaveBeenCalledWith('item1');
    expect(recording?.source.tracks[0]?.contentUrl).toBe('/file/1');
  });
});
