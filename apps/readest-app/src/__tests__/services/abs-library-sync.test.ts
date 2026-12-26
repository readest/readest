// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { reconcileAbsBooks } from '@/services/audiobookshelf/librarySync';
import { makeAbsCompanionEbookPath, makeAbsFilePath } from '@/utils/audiobook';
import { md5 } from '@/utils/md5';
import type { ABSLibraryItem, ABSServer } from '@/types/audiobookshelf';
import type { Book } from '@/types/book';

const server: ABSServer = { id: 'srv1', name: 'Home', url: 'http://abs.local' };

const item = (id: string, title: string, numTracks = 3): ABSLibraryItem => ({
  id,
  mediaType: 'book',
  media: {
    metadata: { title, authorName: 'Author A' },
    duration: 3600,
    numAudioFiles: numTracks,
  },
});

const podcastItem = (id: string, title: string, numEpisodes = 2): ABSLibraryItem => ({
  id,
  mediaType: 'podcast',
  media: {
    metadata: { title, author: 'Podcast Author' },
    numEpisodes,
  },
});

describe('reconcileAbsBooks', () => {
  it('creates Book stubs with deterministic hash, ABS format, and duration', () => {
    const { upserts, tombstoneHashes } = reconcileAbsBooks({
      server,
      items: [item('i1', 'Peter Pan')],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1000,
    });
    expect(tombstoneHashes).toEqual([]);
    expect(upserts).toHaveLength(1);
    const book = upserts[0]!;
    expect(book.format).toBe('ABS');
    expect(book.filePath).toBe(makeAbsFilePath('srv1', 'i1'));
    expect(book.hash).toBe(md5(makeAbsFilePath('srv1', 'i1')));
    expect(book.title).toBe('Peter Pan');
    expect(book.author).toBe('Author A');
    expect(book.duration).toBe(3600);
    expect(book.createdAt).toBe(1000);
  });

  it('skips items without audio tracks (ebook-only)', () => {
    const ebookOnly = item('i2', 'Text Only', 0);
    const { upserts } = reconcileAbsBooks({
      server,
      items: [ebookOnly],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1,
    });
    expect(upserts).toEqual([]);
  });

  it('creates a streaming ebook stub when ABS exposes a primary ebook file', () => {
    const ebookOnly: ABSLibraryItem = {
      id: 'i3',
      mediaType: 'book',
      media: {
        metadata: { title: 'Streamed EPUB', authorName: 'Author E' },
        ebookFile: { ino: '123', ebookFormat: 'epub' },
      },
    };
    const { upserts } = reconcileAbsBooks({
      server,
      items: [ebookOnly],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1,
    });
    expect(upserts[0]).toMatchObject({
      format: 'ABS',
      absMediaType: 'ebook',
      filePath: makeAbsFilePath('srv1', 'i3'),
    });
  });

  it('updates an existing audio book when it becomes ebook-only', () => {
    const audioBook = reconcileAbsBooks({
      server,
      items: [item('i4', 'Converted')],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1,
    }).upserts[0]!;
    const ebookOnly: ABSLibraryItem = {
      id: 'i4',
      mediaType: 'book',
      media: {
        metadata: { title: 'Converted', authorName: 'Author A' },
        ebookFile: { ino: '456', ebookFormat: 'epub' },
      },
    };

    const { upserts } = reconcileAbsBooks({
      server,
      items: [ebookOnly],
      progress: [],
      library: [audioBook],
      lastPlayedAtByHash: new Map(),
      now: 2,
    });

    expect(upserts[0]).toMatchObject({
      absMediaType: 'ebook',
      metadata: { absMediaType: 'ebook' },
      duration: undefined,
    });
  });

  describe('an item with both audio and an ebook (#8483)', () => {
    const combined = (media: Partial<ABSLibraryItem['media']>): ABSLibraryItem => {
      const base = item('c1', 'Alice');
      return { ...base, media: { ...base.media, ...media } };
    };
    const ebookPath = makeAbsCompanionEbookPath('srv1', 'c1');

    it('shelves the audiobook and its ebook as two books', () => {
      const { upserts } = reconcileAbsBooks({
        server,
        // The library list endpoint marks the ebook with `ebookFormat` alone.
        items: [combined({ ebookFormat: 'epub' })],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1,
      });
      expect(upserts).toHaveLength(2);
      const [audio, ebook] = upserts;
      expect(audio).toMatchObject({
        filePath: makeAbsFilePath('srv1', 'c1'),
        absMediaType: undefined,
        duration: 3600,
      });
      expect(ebook).toMatchObject({
        format: 'ABS',
        hash: md5(ebookPath),
        filePath: ebookPath,
        title: 'Alice',
        absMediaType: 'ebook',
        duration: undefined,
        metadata: { absSource: ebookPath, absMediaType: 'ebook' },
      });
    });

    it('finds the ebook on an expanded item too', () => {
      const { upserts } = reconcileAbsBooks({
        server,
        items: [combined({ ebookFile: { ino: '1', ebookFormat: 'epub' } })],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1,
      });
      expect(upserts.map((book) => book.filePath)).toEqual([
        makeAbsFilePath('srv1', 'c1'),
        ebookPath,
      ]);
    });

    it('gives the listening position to the audiobook only', () => {
      const { upserts } = reconcileAbsBooks({
        server,
        items: [combined({ ebookFormat: 'epub' })],
        progress: [
          {
            libraryItemId: 'c1',
            currentTime: 600,
            duration: 3600,
            isFinished: false,
            lastUpdate: 5,
          },
        ],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1,
      });
      expect(upserts[0]!.progress).toEqual([600, 3600]);
      expect(upserts[1]!.progress).toBeUndefined();
    });

    it('tombstones the ebook once the item no longer carries one', () => {
      const first = reconcileAbsBooks({
        server,
        items: [combined({ ebookFormat: 'epub' })],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1,
      }).upserts;
      const { upserts, tombstoneHashes } = reconcileAbsBooks({
        server,
        items: [item('c1', 'Alice')],
        progress: [],
        library: first,
        lastPlayedAtByHash: new Map(),
        now: 2,
      });
      expect(tombstoneHashes).toEqual([md5(ebookPath)]);
      expect(upserts).toEqual([]);
    });

    it('keeps the ebook where it was once the item loses its audio', () => {
      const first = reconcileAbsBooks({
        server,
        items: [combined({ ebookFormat: 'epub' })],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1,
      }).upserts;
      const { upserts, tombstoneHashes } = reconcileAbsBooks({
        server,
        items: [combined({ numAudioFiles: 0, ebookFile: { ino: '1', ebookFormat: 'epub' } })],
        progress: [],
        library: first,
        lastPlayedAtByHash: new Map(),
        now: 2,
      });
      // Its notes and reading position are saved under the ebook's hash.
      expect(upserts).toEqual([]);
      expect(tombstoneHashes).toEqual([md5(makeAbsFilePath('srv1', 'c1'))]);
    });
  });

  describe('podcast shows', () => {
    it('creates a podcast show stub with absMediaType, undefined duration, and author from metadata.author', () => {
      const { upserts } = reconcileAbsBooks({
        server,
        items: [podcastItem('p1', 'Daily News')],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      });
      expect(upserts).toHaveLength(1);
      const book = upserts[0]!;
      expect(book.format).toBe('ABS');
      expect(book.absMediaType).toBe('podcast');
      expect(book.filePath).toBe(makeAbsFilePath('srv1', 'p1'));
      expect(book.hash).toBe(md5(makeAbsFilePath('srv1', 'p1')));
      expect(book.title).toBe('Daily News');
      expect(book.author).toBe('Podcast Author');
      expect(book.duration).toBeUndefined();
      expect(book.episodeCount).toBe(2);
      expect(book.progress).toBeUndefined();
    });

    it('falls back to episodes.length for the episode count when numEpisodes is absent', () => {
      const expanded: ABSLibraryItem = {
        id: 'p2',
        mediaType: 'podcast',
        media: {
          metadata: { title: 'Weekly', author: 'A' },
          episodes: [
            { id: 'e1', title: 'Ep1' },
            { id: 'e2', title: 'Ep2' },
            { id: 'e3', title: 'Ep3' },
          ],
        },
      };
      const { upserts } = reconcileAbsBooks({
        server,
        items: [expanded],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1,
      });
      expect(upserts[0]!.episodeCount).toBe(3);
    });

    it('upserts an existing show when its episode count changes, and never maps show-level progress', () => {
      const first = reconcileAbsBooks({
        server,
        items: [podcastItem('p1', 'Daily News', 5)],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      }).upserts[0]!;
      expect(first.episodeCount).toBe(5);

      const showProgress = [
        {
          libraryItemId: 'p1',
          currentTime: 100,
          duration: 200,
          isFinished: false,
          lastUpdate: 999999,
        },
      ];

      // Same episode count and server-reported progress: nothing to upsert.
      const unchanged = reconcileAbsBooks({
        server,
        items: [podcastItem('p1', 'Daily News', 5)],
        progress: showProgress,
        library: [first],
        lastPlayedAtByHash: new Map(),
        now: 2000,
      });
      expect(unchanged.upserts).toEqual([]);

      // A new episode alone triggers an upsert; progress still isn't mapped.
      const { upserts } = reconcileAbsBooks({
        server,
        items: [podcastItem('p1', 'Daily News', 6)],
        progress: showProgress,
        library: [first],
        lastPlayedAtByHash: new Map(),
        now: 3000,
      });
      expect(upserts).toHaveLength(1);
      expect(upserts[0]!.episodeCount).toBe(6);
      expect(upserts[0]!.progress).toBeUndefined();
    });

    it('keeps show-level progress set by playing an episode across an unrelated reconcile', () => {
      const first = reconcileAbsBooks({
        server,
        items: [podcastItem('p1', 'Daily News', 5)],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      }).upserts[0]!;
      // Simulates AbsProgressSyncer#cacheLocally having written show-level
      // progress after the user played an episode - never something
      // reconcileAbsBooks itself does, since a podcast's itemProgress
      // lookup above is unconditionally undefined.
      const existing: Book = { ...first, progress: [120, 600] };

      const { upserts } = reconcileAbsBooks({
        server,
        items: [podcastItem('p1', 'Daily News', 6)],
        progress: [
          {
            libraryItemId: 'p1',
            currentTime: 999,
            duration: 999,
            isFinished: false,
            lastUpdate: 999999,
          },
        ],
        library: [existing],
        lastPlayedAtByHash: new Map(),
        now: 3000,
      });

      // A routine resync (here, the episode-count bump) must not clobber
      // the episode-driven progress with the show-level server value.
      expect(upserts).toHaveLength(1);
      expect(upserts[0]!.progress).toEqual([120, 600]);
    });
  });

  it('updates changed metadata on existing entries without touching createdAt', () => {
    const first = reconcileAbsBooks({
      server,
      items: [item('i1', 'Old Title')],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1000,
    }).upserts[0]!;
    const { upserts } = reconcileAbsBooks({
      server,
      items: [item('i1', 'New Title')],
      progress: [],
      library: [first],
      lastPlayedAtByHash: new Map(),
      now: 2000,
    });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.title).toBe('New Title');
    expect(upserts[0]!.createdAt).toBe(1000);
    expect(upserts[0]!.updatedAt).toBe(2000);
  });

  it('returns no upsert when nothing changed', () => {
    const first = reconcileAbsBooks({
      server,
      items: [item('i1', 'Same')],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1000,
    }).upserts[0]!;
    const { upserts } = reconcileAbsBooks({
      server,
      items: [item('i1', 'Same')],
      progress: [],
      library: [first],
      lastPlayedAtByHash: new Map(),
      now: 2000,
    });
    expect(upserts).toEqual([]);
  });

  it('maps server media progress onto Book.progress in seconds', () => {
    const { upserts } = reconcileAbsBooks({
      server,
      items: [item('i1', 'P')],
      progress: [
        {
          libraryItemId: 'i1',
          currentTime: 120.6,
          duration: 3600,
          isFinished: false,
          lastUpdate: 5,
        },
      ],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1,
    });
    expect(upserts[0]!.progress).toEqual([121, 3600]);
  });

  it('rounds a non-integer server duration in Book.progress', () => {
    const { upserts } = reconcileAbsBooks({
      server,
      items: [item('i1', 'P')],
      progress: [
        {
          libraryItemId: 'i1',
          currentTime: 100.2,
          duration: 3599.7,
          isFinished: false,
          lastUpdate: 5,
        },
      ],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1,
    });
    expect(upserts[0]!.progress).toEqual([100, 3600]);
  });

  it('preserves a user-edited title/author over the server copy but still updates progress', () => {
    const first = reconcileAbsBooks({
      server,
      items: [item('i1', 'Server Title')],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1000,
    }).upserts[0]!;
    const edited: Book = {
      ...first,
      title: 'My Title',
      author: 'My Author',
      metadataUpdatedAt: 1500,
    };
    const { upserts } = reconcileAbsBooks({
      server,
      items: [item('i1', 'Server Title')],
      progress: [
        {
          libraryItemId: 'i1',
          currentTime: 200,
          duration: 3600,
          isFinished: false,
          lastUpdate: 10,
        },
      ],
      library: [edited],
      lastPlayedAtByHash: new Map(),
      now: 2000,
    });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.title).toBe('My Title');
    expect(upserts[0]!.author).toBe('My Author');
    expect(upserts[0]!.progress).toEqual([200, 3600]);
  });

  it('tombstones books whose items vanished from the server, and revives returned ones', () => {
    const gone = reconcileAbsBooks({
      server,
      items: [item('i1', 'A')],
      progress: [],
      library: [],
      lastPlayedAtByHash: new Map(),
      now: 1000,
    }).upserts[0]!;
    const { upserts, tombstoneHashes } = reconcileAbsBooks({
      server,
      items: [],
      progress: [],
      library: [gone],
      lastPlayedAtByHash: new Map(),
      now: 2000,
    });
    expect(upserts).toEqual([]);
    expect(tombstoneHashes).toEqual([gone.hash]);
    // Revive
    const revived = reconcileAbsBooks({
      server,
      items: [item('i1', 'A')],
      progress: [],
      library: [{ ...gone, deletedAt: 2000 }],
      lastPlayedAtByHash: new Map(),
      now: 3000,
    });
    expect(revived.upserts).toHaveLength(1);
    expect(revived.upserts[0]!.deletedAt).toBeNull();
  });

  describe('newest-wins guard on server progress', () => {
    // A paused book whose close-session failed keeps a fresher local position
    // than the server's. Before the guard every 5-minute pass overwrote it —
    // and persisted the overwrite — while `abs-last-played-<hash>` stayed
    // fresh, so resolveResumePosition then trusted the poisoned local cache.
    const played = (progress: [number, number]): Book => ({
      ...reconcileAbsBooks({
        server,
        items: [item('i1', 'P')],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      }).upserts[0]!,
      progress,
    });

    const serverProgress = (currentTime: number, lastUpdate: number) => [
      { libraryItemId: 'i1', currentTime, duration: 3600, isFinished: false, lastUpdate },
    ];

    it('keeps a fresher local position instead of applying the stale server one', () => {
      const local = played([900, 3600]);
      const { upserts } = reconcileAbsBooks({
        server,
        items: [item('i1', 'P')],
        progress: serverProgress(120, 5000),
        library: [local],
        lastPlayedAtByHash: new Map([[local.hash, 9000]]),
        now: 2000,
      });
      // Nothing else changed either, so the book isn't even re-upserted.
      expect(upserts).toEqual([]);
    });

    it('applies the server position when the server stamp is newer', () => {
      const local = played([900, 3600]);
      const { upserts } = reconcileAbsBooks({
        server,
        items: [item('i1', 'P')],
        progress: serverProgress(120, 9000),
        library: [local],
        lastPlayedAtByHash: new Map([[local.hash, 5000]]),
        now: 2000,
      });
      expect(upserts).toHaveLength(1);
      expect(upserts[0]!.progress).toEqual([120, 3600]);
    });

    it('keeps the local position when the server reports no progress at all', () => {
      const local = played([900, 3600]);
      const { upserts } = reconcileAbsBooks({
        server,
        items: [item('i1', 'P')],
        progress: [],
        library: [local],
        lastPlayedAtByHash: new Map(),
        now: 2000,
      });
      expect(upserts).toEqual([]);
    });
  });

  it('never touches books from other servers or local books', () => {
    const other: Book = {
      hash: 'x',
      format: 'EPUB',
      title: 'Local',
      author: '',
      createdAt: 1,
      updatedAt: 1,
    };
    const { tombstoneHashes } = reconcileAbsBooks({
      server,
      items: [],
      progress: [],
      library: [other],
      lastPlayedAtByHash: new Map(),
      now: 2,
    });
    expect(tombstoneHashes).toEqual([]);
  });

  describe('cloud sync mirror in metadata', () => {
    // The cloud books row has no column for filePath / duration /
    // absMediaType / episodeCount, and the push strips filePath outright. An
    // ABS stub's identity IS that path, so reconcile mirrors it (and the badge
    // fields) into `metadata`, which does sync.
    it('mirrors the abs:// identity and the badge fields onto a new stub', () => {
      const { upserts } = reconcileAbsBooks({
        server,
        items: [item('i1', 'Peter Pan')],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      });
      const meta = upserts[0]!.metadata!;
      expect(meta.absSource).toBe(makeAbsFilePath('srv1', 'i1'));
      expect(meta.absDuration).toBe(3600);
      expect(meta.absMediaType).toBeUndefined();
    });

    it('mirrors the episode count on a podcast show stub', () => {
      const { upserts } = reconcileAbsBooks({
        server,
        items: [podcastItem('p1', 'Daily News', 7)],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      });
      const meta = upserts[0]!.metadata!;
      expect(meta.absSource).toBe(makeAbsFilePath('srv1', 'p1'));
      expect(meta.absMediaType).toBe('podcast');
      expect(meta.absEpisodeCount).toBe(7);
    });

    it('backfills the mirror on a legacy row that predates it', () => {
      const legacy = reconcileAbsBooks({
        server,
        items: [item('i1', 'Same')],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      }).upserts[0]!;
      delete legacy.metadata;

      const { upserts } = reconcileAbsBooks({
        server,
        items: [item('i1', 'Same')],
        progress: [],
        library: [legacy],
        lastPlayedAtByHash: new Map(),
        now: 2000,
      });
      expect(upserts).toHaveLength(1);
      expect(upserts[0]!.metadata!.absSource).toBe(makeAbsFilePath('srv1', 'i1'));
    });

    it('keeps a user-edited metadata payload while restoring the mirror', () => {
      const first = reconcileAbsBooks({
        server,
        items: [item('i1', 'Server Title')],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      }).upserts[0]!;
      // The metadata editor rewrites `metadata` wholesale, so an edit can drop
      // the mirror; the next pass must restore it without losing the edit.
      const edited: Book = {
        ...first,
        title: 'My Title',
        metadataUpdatedAt: 1500,
        metadata: { title: 'My Title', author: 'My Author', language: 'en', publisher: 'Mine' },
      };
      const { upserts } = reconcileAbsBooks({
        server,
        items: [item('i1', 'Server Title')],
        progress: [],
        library: [edited],
        lastPlayedAtByHash: new Map(),
        now: 2000,
      });
      expect(upserts).toHaveLength(1);
      expect(upserts[0]!.title).toBe('My Title');
      expect(upserts[0]!.metadata!.publisher).toBe('Mine');
      expect(upserts[0]!.metadata!.absSource).toBe(makeAbsFilePath('srv1', 'i1'));
    });

    it('adopts a row pulled from the cloud instead of duplicating it', () => {
      // What a peer that has the same server configured actually holds after
      // the cloud pull: the same hash (md5 of the abs:// path), filePath and
      // mirrors rebuilt by transformBookFromDB, but no local sync history.
      const pulled: Book = {
        hash: md5(makeAbsFilePath('srv1', 'i1')),
        format: 'ABS',
        filePath: makeAbsFilePath('srv1', 'i1'),
        title: 'Peter Pan',
        author: 'Author A',
        duration: 3600,
        createdAt: 500,
        updatedAt: 500,
        syncedAt: 600,
        metadata: {
          title: 'Peter Pan',
          author: 'Author A',
          language: '',
          absSource: makeAbsFilePath('srv1', 'i1'),
          absDuration: 3600,
        },
      };

      const { upserts, tombstoneHashes } = reconcileAbsBooks({
        server,
        items: [item('i1', 'Peter Pan')],
        progress: [],
        library: [pulled],
        lastPlayedAtByHash: new Map(),
        now: 2000,
      });
      // Identity matched by filePath -> same hash -> nothing to add or remove.
      expect(tombstoneHashes).toEqual([]);
      expect(upserts).toEqual([]);
    });
  });

  describe('series, tags, and genres metadata', () => {
    it('syncs seriesName, tags, and genres onto a new audiobook stub', () => {
      const bookItem: ABSLibraryItem = {
        id: 'i-meta-1',
        mediaType: 'book',
        media: {
          metadata: {
            title: 'Book One',
            authorName: 'Author A',
            seriesName: 'The Expanse #1',
            genres: ['Science Fiction', '  ', 'Science Fiction'],
          },
          tags: ['sci-fi', ' space ', 'sci-fi', ''],
          duration: 3600,
          numAudioFiles: 1,
        },
      };
      const { upserts } = reconcileAbsBooks({
        server,
        items: [bookItem],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      });
      expect(upserts).toHaveLength(1);
      const book = upserts[0]!;
      expect(book.tags).toEqual(['sci-fi', 'space']);
      expect(book.metadata?.series).toBe('The Expanse');
      expect(book.metadata?.seriesIndex).toBe(1);
      expect(book.metadata?.subject).toEqual(['Science Fiction']);
    });

    it('parses seriesName edge cases (decimals, #0, multiple series, commas, #, no sequence)', () => {
      const cases: Array<{
        seriesName: string;
        expectedSeries: string;
        expectedIndex: number | undefined;
      }> = [
        { seriesName: 'Dune #2.5', expectedSeries: 'Dune', expectedIndex: 2.5 },
        { seriesName: 'Prequel Saga #0', expectedSeries: 'Prequel Saga', expectedIndex: 0 },
        { seriesName: 'Series A #1, Series B #2', expectedSeries: 'Series A', expectedIndex: 1 },
        {
          seriesName: 'Love, Death & Robots #1',
          expectedSeries: 'Love, Death & Robots',
          expectedIndex: 1,
        },
        { seriesName: 'C# Programming #2', expectedSeries: 'C# Programming', expectedIndex: 2 },
        // An omnibus sequence is kept out of the name, as the structured path does.
        { seriesName: 'Saga #1-3', expectedSeries: 'Saga', expectedIndex: 1 },
        // A name ending in "#word" with no sequence keeps the word.
        { seriesName: 'Saga #Origins', expectedSeries: 'Saga #Origins', expectedIndex: undefined },
        {
          seriesName: 'Standalone Series',
          expectedSeries: 'Standalone Series',
          expectedIndex: undefined,
        },
      ];

      for (const [idx, c] of cases.entries()) {
        const bookItem: ABSLibraryItem = {
          id: `i-edge-${idx}`,
          mediaType: 'book',
          media: {
            metadata: { title: `Title ${idx}`, authorName: 'Author', seriesName: c.seriesName },
            duration: 100,
            numAudioFiles: 1,
          },
        };
        const { upserts } = reconcileAbsBooks({
          server,
          items: [bookItem],
          progress: [],
          library: [],
          lastPlayedAtByHash: new Map(),
          now: 1000,
        });
        expect(upserts[0]!.metadata?.series).toBe(c.expectedSeries);
        expect(upserts[0]!.metadata?.seriesIndex).toBe(c.expectedIndex);
      }
    });

    it('syncs structured media.metadata.series (array and single object) and works on ebook items', () => {
      const arrayEbook: ABSLibraryItem = {
        id: 'i-eb-1',
        mediaType: 'book',
        media: {
          metadata: {
            title: 'Ebook 1',
            authorName: 'Author E',
            seriesName: 'Ignored #99',
            series: [{ id: 's1', name: 'Foundation', sequence: '0' }],
            genres: ['Classic'],
          },
          tags: ['ebook-tag'],
          ebookFile: { ino: '1', ebookFormat: 'epub' },
        },
      };
      const singleObjBook: ABSLibraryItem = {
        id: 'i-ab-2',
        mediaType: 'book',
        media: {
          metadata: {
            title: 'Book 2',
            authorName: 'Author B',
            series: { id: 's2', name: 'Discworld', sequence: '' },
          },
          duration: 100,
          numAudioFiles: 1,
        },
      };

      const { upserts } = reconcileAbsBooks({
        server,
        items: [arrayEbook, singleObjBook],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      });

      expect(upserts[0]!.absMediaType).toBe('ebook');
      expect(upserts[0]!.tags).toEqual(['ebook-tag']);
      expect(upserts[0]!.metadata?.series).toBe('Foundation');
      expect(upserts[0]!.metadata?.seriesIndex).toBe(0);
      expect(upserts[0]!.metadata?.subject).toEqual(['Classic']);

      expect(upserts[1]!.metadata?.series).toBe('Discworld');
      expect(upserts[1]!.metadata?.seriesIndex).toBeUndefined();
    });

    it('syncs tags and genres on podcast shows without setting series', () => {
      const show: ABSLibraryItem = {
        id: 'p-meta-1',
        mediaType: 'podcast',
        media: {
          metadata: {
            title: 'Tech Show',
            author: 'Host',
            seriesName: 'Should Be Ignored #1',
            genres: ['Technology'],
          },
          tags: ['weekly'],
          numEpisodes: 5,
        },
      };
      const { upserts } = reconcileAbsBooks({
        server,
        items: [show],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      });
      expect(upserts[0]!.tags).toEqual(['weekly']);
      expect(upserts[0]!.metadata?.subject).toEqual(['Technology']);
      expect(upserts[0]!.metadata?.series).toBeUndefined();
      expect(upserts[0]!.metadata?.seriesIndex).toBeUndefined();
    });

    it('is idempotent on resync and updates or clears series, tags, and genres when unedited', () => {
      const initialItem: ABSLibraryItem = {
        id: 'i-resync',
        mediaType: 'book',
        media: {
          metadata: {
            title: 'Book',
            authorName: 'Author',
            seriesName: 'Saga #1',
            genres: ['Fantasy'],
          },
          tags: ['tag-a'],
          duration: 100,
          numAudioFiles: 1,
        },
      };
      const initial = reconcileAbsBooks({
        server,
        items: [initialItem],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      }).upserts[0]!;

      // Unchanged resync -> no upserts
      const noop = reconcileAbsBooks({
        server,
        items: [initialItem],
        progress: [],
        library: [initial],
        lastPlayedAtByHash: new Map(),
        now: 2000,
      });
      expect(noop.upserts).toEqual([]);

      // Updated values
      const updatedItem: ABSLibraryItem = {
        ...initialItem,
        media: {
          ...initialItem.media,
          metadata: {
            ...initialItem.media.metadata,
            seriesName: 'Saga #2',
            genres: ['Adventure', 'Fantasy'],
          },
          tags: ['tag-b'],
        },
      };
      const updatedRes = reconcileAbsBooks({
        server,
        items: [updatedItem],
        progress: [],
        library: [initial],
        lastPlayedAtByHash: new Map(),
        now: 3000,
      });
      expect(updatedRes.upserts).toHaveLength(1);
      const updated = updatedRes.upserts[0]!;
      expect(updated.metadata?.series).toBe('Saga');
      expect(updated.metadata?.seriesIndex).toBe(2);
      expect(updated.metadata?.subject).toEqual(['Adventure', 'Fantasy']);
      expect(updated.tags).toEqual(['tag-b']);

      // Cleared on server -> removed locally
      const clearedItem: ABSLibraryItem = {
        ...initialItem,
        media: {
          ...initialItem.media,
          metadata: { title: 'Book', authorName: 'Author' },
          tags: [],
        },
      };
      const clearedRes = reconcileAbsBooks({
        server,
        items: [clearedItem],
        progress: [],
        library: [updated],
        lastPlayedAtByHash: new Map(),
        now: 4000,
      });
      expect(clearedRes.upserts).toHaveLength(1);
      expect(clearedRes.upserts[0]!.tags).toBeUndefined();
      expect(clearedRes.upserts[0]!.metadata?.series).toBeUndefined();
      expect(clearedRes.upserts[0]!.metadata?.seriesIndex).toBeUndefined();
      expect(clearedRes.upserts[0]!.metadata?.subject).toBeUndefined();
    });

    it('keeps updatedAt (the Date Read sort key) when only series, tags, or genres change', () => {
      const item: ABSLibraryItem = {
        id: 'i-date-read',
        mediaType: 'book',
        media: {
          metadata: { title: 'Book', authorName: 'Author', seriesName: 'Saga #1' },
          duration: 100,
          numAudioFiles: 1,
        },
      };
      // A row synced before this server data existed, e.g. by an older app.
      const existing: Book = {
        hash: md5(makeAbsFilePath('srv1', 'i-date-read')),
        format: 'ABS',
        filePath: makeAbsFilePath('srv1', 'i-date-read'),
        title: 'Book',
        author: 'Author',
        sourceTitle: 'Book',
        duration: 100,
        metadata: {
          title: 'Book',
          author: 'Author',
          language: '',
          absSource: makeAbsFilePath('srv1', 'i-date-read'),
        },
        createdAt: 1,
        updatedAt: 500,
        deletedAt: null,
      };
      const { upserts } = reconcileAbsBooks({
        server,
        items: [
          {
            ...item,
            media: {
              ...item.media,
              metadata: { ...item.media.metadata, genres: ['Fantasy'] },
              tags: ['tag-a'],
            },
          },
        ],
        progress: [],
        library: [existing],
        lastPlayedAtByHash: new Map(),
        now: 9000,
      });
      expect(upserts).toHaveLength(1);
      expect(upserts[0]!.metadata?.series).toBe('Saga');
      expect(upserts[0]!.tags).toEqual(['tag-a']);
      expect(upserts[0]!.updatedAt).toBe(500);
    });

    it('preserves user-edited series, tags, and subject when metadataUpdatedAt is set', () => {
      const serverItem: ABSLibraryItem = {
        id: 'i-edited',
        mediaType: 'book',
        media: {
          metadata: {
            title: 'Server Title',
            authorName: 'Server Author',
            seriesName: 'Server Series #1',
            genres: ['Server Genre'],
          },
          tags: ['server-tag'],
          duration: 100,
          numAudioFiles: 1,
        },
      };
      const first = reconcileAbsBooks({
        server,
        items: [serverItem],
        progress: [],
        library: [],
        lastPlayedAtByHash: new Map(),
        now: 1000,
      }).upserts[0]!;

      const edited: Book = {
        ...first,
        tags: ['my-tag'],
        metadataUpdatedAt: 1500,
        metadata: {
          title: 'Server Title',
          author: 'Server Author',
          language: '',
          series: 'My Series',
          seriesIndex: 9,
          subject: ['My Subject'],
        },
      };

      const changedServerItem: ABSLibraryItem = {
        ...serverItem,
        media: {
          ...serverItem.media,
          metadata: {
            title: 'Changed Title',
            authorName: 'Changed Author',
            seriesName: 'Other Series #3',
            genres: [],
          },
          tags: [],
        },
      };
      const { upserts } = reconcileAbsBooks({
        server,
        items: [changedServerItem],
        progress: [],
        library: [edited],
        lastPlayedAtByHash: new Map(),
        now: 2000,
      });

      expect(upserts).toHaveLength(1);
      expect(upserts[0]!.tags).toEqual(['my-tag']);
      expect(upserts[0]!.metadata?.series).toBe('My Series');
      expect(upserts[0]!.metadata?.seriesIndex).toBe(9);
      expect(upserts[0]!.metadata?.subject).toEqual(['My Subject']);
      expect(upserts[0]!.metadata?.absSource).toBe(makeAbsFilePath('srv1', 'i-edited'));
    });
  });
});
