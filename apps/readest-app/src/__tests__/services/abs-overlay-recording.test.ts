import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import { loadOverlayRecording } from '@/services/audiobookshelf/overlayRecording';
import { useABSServerStore } from '@/store/absServerStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

const getItemExpanded = vi.hoisted(() => vi.fn());
vi.mock('@/services/audiobookshelf/createClient', () => ({
  createAbsClient: () => ({ getItemExpanded }),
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
});
