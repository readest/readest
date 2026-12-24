// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest';

// #6224: replaying an OPDS audiobook must work more than once. The session
// manager hands back the last session for a book hash without checking whether
// its controller has already terminated, so reusing it blindly gave the player
// a dead controller and the route bounced straight back out.
const h = vi.hoisted(() => ({
  session: null as { bookKey: string; controller: { kind: string; terminated: boolean } } | null,
  claimed: [] as string[],
  startAt: -1,
  durations: null as number[] | null,
  library: [] as Array<Record<string, unknown>>,
  clockOptions: undefined as unknown,
  nativeOptions: undefined as { getFile: (href: string) => Promise<string> } | undefined,
  sources: [] as { native?: boolean }[],
  downloads: [] as Record<string, unknown>[],
  percents: [] as (number | null)[],
  hooks: null as {
    onTick?: (position: number) => void;
    onSeek?: (position: number) => void;
    onPause?: (position: number) => void;
    onEnd?: (position: number | null, ended?: boolean) => void;
  } | null,
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    getSessionByHash: () => h.session,
    claim: (bookKey: string) => h.claimed.push(bookKey),
  },
}));

vi.mock('@/services/opds/audioStream', () => ({
  resolveOpdsAudioAuth: async () => ({
    authHeader: null,
    customHeaders: {},
    hasCredentials: false,
    allowSelfSignedCert: false,
  }),
  canStreamOpdsAudio: () => true,
  buildOpdsAudioUrl: (href: string) => href,
  fetchOpdsAudioBlob: async () => new Blob(),
  opdsAudioBlocker: () => null,
  needsAudioAuth: () => false,
  probeAudioDurations: async (urls: string[], sources: typeof h.sources) => {
    h.sources = sources;
    return urls.map((_, i) => h.durations?.[i] ?? 20);
  },
  needsNativePlayer: (link: { href: string }) => link.href.endsWith('.m4b'),
  downloadOpdsAudioFile: async (input: { onPercent: (percent: number) => void }) => {
    h.downloads.push(input);
    input.onPercent(50);
    return '/cache/opds-audio/x.m4b';
  },
}));

vi.mock('@/services/audiobook/NativeAudiobookClock', () => ({
  NativeAudiobookClock: class {
    constructor(options: typeof h.nativeOptions) {
      h.nativeOptions = options;
    }
  },
}));

vi.mock('@/services/audiobook/AudiobookClock', () => ({
  HtmlAudioClock: class {
    constructor(options?: unknown) {
      h.clockOptions = options;
    }
  },
}));
vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: class {
    kind = 'audiobook';
    terminated = false;
    constructor(source: { startAt: number }, _clock: unknown, hooks: typeof h.hooks) {
      h.startAt = source.startAt;
      h.hooks = hooks;
    }
    getCurrentChapter() {
      return null;
    }
    setDownloadPercent(percent: number | null) {
      h.percents.push(percent);
    }
  },
}));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: {
    getState: () => ({
      library: h.library,
      setLibrary: (next: unknown[]) => {
        h.library = next as typeof h.library;
      },
    }),
  },
}));

const { openOpdsAudiobookSession, OpdsAudioIncompleteError } = await import(
  '@/services/opds/openOpdsAudiobook'
);
const { makeOpdsAudioFilePath } = await import('@/services/opds/audiobook');

const makeBook = (progress?: [number, number]) => ({
  ...(book as unknown as Record<string, unknown>),
  ...(progress ? { progress } : {}),
});

const book = {
  hash: 'h1',
  format: 'OPDSAUDIO' as const,
  title: 'T',
  author: 'A',
  filePath: makeOpdsAudioFilePath({
    catalogId: 'c',
    title: 'T',
    author: 'A',
    tracks: [{ href: 'http://x/1.mp3', mimeType: 'audio/mpeg' }],
  }),
} as never;

const appService = { saveLibraryBooks: vi.fn() } as never;

beforeEach(() => {
  h.session = null;
  h.claimed = [];
  h.durations = null;
  h.clockOptions = undefined;
  h.nativeOptions = undefined;
  h.downloads = [];
  h.percents = [];
});

// #9474: the Linux app's WebView can't decode an M4B, and its native player
// plays files only.
describe('a book only the native player can play', () => {
  const withTracks = (...hrefs: string[]) =>
    ({
      ...(book as unknown as Record<string, unknown>),
      filePath: makeOpdsAudioFilePath({
        catalogId: 'c',
        title: 'T',
        author: 'A',
        tracks: hrefs.map((href) => ({ href, mimeType: 'audio/mp4' })),
      }),
    }) as never;

  it('downloads each track for the native player, and says how far it is', async () => {
    await openOpdsAudiobookSession({ appService, book: withTracks('http://x/1.m4b') });

    expect(h.sources).toMatchObject([{ native: true }]);
    expect(h.clockOptions).toBeUndefined();
    expect(await h.nativeOptions!.getFile('http://x/1.m4b')).toBe('/cache/opds-audio/x.m4b');
    expect(h.downloads).toMatchObject([{ href: 'http://x/1.m4b', duration: 20 }]);
    expect(h.percents).toEqual([50]);
  });

  // It plays neither MP3 nor OGG, so such a book stays with the media element.
  it('leaves a book with other tracks to the media element', async () => {
    const mixed = withTracks('http://x/1.m4b', 'http://x/2.mp3');
    await openOpdsAudiobookSession({ appService, book: mixed });

    expect(h.sources).toMatchObject([{ native: false }, { native: false }]);
    expect(h.nativeOptions).toBeUndefined();
    expect(h.clockOptions).toEqual({ cors: false });
  });
});

// #9199: the listener left this book's player while it was opening, and may
// have started something else since; claiming now would stop it.
describe('an open the listener has left', () => {
  it('drops out without claiming the session', async () => {
    const res = await openOpdsAudiobookSession({ appService, book, isCurrent: () => false });

    expect(res).toBeNull();
    expect(h.claimed).toHaveLength(0);
  });
});

describe('openOpdsAudiobookSession session reuse', () => {
  it('reuses a live session for the same book', async () => {
    const live = { kind: 'audiobook', terminated: false };
    h.session = { bookKey: 'existing-key', controller: live };

    const res = await openOpdsAudiobookSession({ appService, book });

    expect(res?.bookKey).toBe('existing-key');
    expect(h.claimed).toHaveLength(0);
  });

  it('opens a fresh session when the previous one has terminated', async () => {
    const dead = { kind: 'audiobook', terminated: true };
    h.session = { bookKey: 'dead-key', controller: dead };

    const res = await openOpdsAudiobookSession({ appService, book });

    expect(res).not.toBeNull();
    expect(res?.bookKey).not.toBe('dead-key');
    expect(h.claimed).toHaveLength(1);
  });

  // A catalog that plays on the web app today does so through a
  // Cross-Origin-Resource-Policy header, which a CORS request would not satisfy.
  it('keeps catalog tracks out of CORS mode', async () => {
    await openOpdsAudiobookSession({ appService, book });

    expect(h.clockOptions).toEqual({ cors: false });
  });
});

// A book saved at its end is finished. Resuming there starts the clock past the
// last track, the session ends instantly, and PlayerView#onGoBack bounces the
// route straight back out -- so a finished OPDS audiobook could never be
// replayed (#6224).
describe('resume position', () => {
  it('resumes mid-book from the saved position', async () => {
    await openOpdsAudiobookSession({ appService, book: makeBook([13, 60]) as never });
    expect(h.startAt).toBe(13);
  });

  it('replays from the start when the book was finished', async () => {
    await openOpdsAudiobookSession({ appService, book: makeBook([60, 60]) as never });
    expect(h.startAt).toBe(0);
  });

  it('starts at zero when there is no saved progress', async () => {
    await openOpdsAudiobookSession({ appService, book: makeBook() as never });
    expect(h.startAt).toBe(0);
  });
});

// The shelf renders an audiobook's length from `book.duration` (BookItem), not
// from progress[1]. A stub created before the tracks were known has none, so
// once playback wrote a position the row read "-0:00" while the player showed
// the real remaining time.
describe('library duration', () => {
  it('records the book length on the library row when the session opens', async () => {
    h.library = [{ hash: 'h1', title: 'T' }];

    await openOpdsAudiobookSession({ appService, book });

    expect(h.library[0]!['duration']).toBe(20);
  });
});

// #8872: a session that never loaded a track has no position of its own.
describe('session end', () => {
  it('keeps the saved progress when the session ends with no position', async () => {
    h.library = [{ hash: 'h1', title: 'T', progress: [13, 60] }];
    await openOpdsAudiobookSession({ appService, book: makeBook([13, 60]) as never });

    h.hooks!.onEnd!(null);

    expect(h.library[0]!['progress']).toEqual([13, 60]);
  });

  it('saves the position the session ends at', async () => {
    h.library = [{ hash: 'h1', title: 'T', progress: [13, 60] }];
    await openOpdsAudiobookSession({ appService, book: makeBook([13, 60]) as never });

    h.hooks!.onEnd!(15);

    expect(h.library[0]!['progress']).toEqual([15, 20]);
  });

  // #9435: an ebook is marked finished at 100%; an audiobook played to the end
  // should be too.
  it('marks the book finished when it plays to the end', async () => {
    h.library = [{ hash: 'h1', title: 'T', progress: [13, 20] }];
    await openOpdsAudiobookSession({ appService, book: makeBook([13, 20]) as never });

    h.hooks!.onEnd!(20, true);

    expect(h.library[0]!['readingStatus']).toBe('finished');
    expect(h.library[0]!['readingStatusUpdatedAt']).toBeTypeOf('number');
  });

  it('leaves the status alone when the session stops before the end', async () => {
    h.library = [{ hash: 'h1', title: 'T', progress: [13, 20] }];
    await openOpdsAudiobookSession({ appService, book: makeBook([13, 20]) as never });

    h.hooks!.onEnd!(15);

    expect(h.library[0]!['readingStatus']).toBeUndefined();
  });

  // The length can be an estimate (an MP3 without a Xing header), and the
  // native clock runs on while the app sleeps: neither position is the end.
  it('does not mark the book finished from a position alone', async () => {
    h.library = [{ hash: 'h1', title: 'T', progress: [13, 20] }];
    await openOpdsAudiobookSession({ appService, book: makeBook([13, 20]) as never });

    h.hooks!.onSeek!(20);
    h.hooks!.onTick!(25);
    h.hooks!.onPause!(25);
    h.hooks!.onEnd!(25);

    expect(h.library[0]!['readingStatus']).toBeUndefined();
  });

  it('marks the book finished at its end after a seek to the end was undone', async () => {
    h.library = [{ hash: 'h1', title: 'T', progress: [13, 20] }];
    await openOpdsAudiobookSession({ appService, book: makeBook([13, 20]) as never });
    h.hooks!.onSeek!(20);
    h.library = [{ ...h.library[0]!, readingStatus: 'unread' }];
    h.hooks!.onSeek!(5);

    h.hooks!.onEnd!(20, true);

    expect(h.library[0]!['readingStatus']).toBe('finished');
  });
});

// Dropping an unprobeable track closes the gap and shifts every later track
// earlier, so the book would play a chapter short with every seek and saved
// position landing in the wrong place. Refuse rather than do that quietly.
describe('incomplete timeline', () => {
  const twoTrackBook = {
    ...(book as unknown as Record<string, unknown>),
    filePath: makeOpdsAudioFilePath({
      catalogId: 'c',
      title: 'T',
      author: 'A',
      tracks: [
        { href: 'http://x/1.mp3', mimeType: 'audio/mpeg' },
        { href: 'http://x/2.mp3', mimeType: 'audio/mpeg' },
      ],
    }),
  } as never;

  it('refuses to open when a track duration could not be read', async () => {
    // The first track probes, the second does not: exactly the case that used
    // to produce a silently shortened book.
    h.durations = [20, NaN];

    await expect(openOpdsAudiobookSession({ appService, book: twoTrackBook })).rejects.toThrow(
      /incomplete/,
    );
  });

  // Every track of a single-file audiobook: the open used to end with no
  // error, and the player left without a reason (#9411).
  it('refuses to open when no track duration could be read', async () => {
    h.durations = [NaN];

    await expect(openOpdsAudiobookSession({ appService, book })).rejects.toThrow(
      OpdsAudioIncompleteError,
    );
  });
});
