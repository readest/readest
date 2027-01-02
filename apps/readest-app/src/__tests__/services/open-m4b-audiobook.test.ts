// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppService, OsPlatform } from '@/types/system';
import type { Book } from '@/types/book';
import type {
  AudiobookProgressHooks,
  AudiobookSource,
} from '@/services/audiobook/AudiobookController';

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  getSessionByHash: vi.fn(() => null as { bookKey: string; controller: unknown } | null),
  controllerCtor: vi.fn(),
  getOSPlatform: vi.fn((): OsPlatform => 'macos'),
  isTauriAppPlatform: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tauri-apps/api/core')>();
  return { ...actual, convertFileSrc: (path: string) => `asset://localhost${path}` };
});

vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: { getSessionByHash: mocks.getSessionByHash, claim: mocks.claim },
}));

vi.mock('@/services/audiobook/AudiobookController', () => ({
  AudiobookController: vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    source: unknown,
    clock: unknown,
    hooks: unknown,
  ) {
    mocks.controllerCtor(source, clock, hooks);
    Object.assign(this, { kind: 'audiobook', getCurrentChapter: vi.fn(() => null) });
  }),
}));

vi.mock('@/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/misc')>();
  return { ...actual, getOSPlatform: mocks.getOSPlatform };
});

vi.mock('@/services/environment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/environment')>();
  return { ...actual, isTauriAppPlatform: mocks.isTauriAppPlatform };
});

import { openM4bAudiobookSession } from '@/services/audiobook/openM4bAudiobook';
import { BlobAudioClock, HtmlAudioClock } from '@/services/audiobook/AudiobookClock';
import { NativeAudiobookClock } from '@/services/audiobook/NativeAudiobookClock';
import { useLibraryStore } from '@/store/libraryStore';

const book = {
  hash: 'm4b-hash',
  format: 'M4B',
  title: 'Songbook',
  sourceTitle: 'Songbook',
  author: 'Walter Crane',
  progress: [4, 10],
  createdAt: 0,
  updatedAt: 0,
} as Book;

// A managed copy lives at Books/<hash>/<title>.m4b; a book read in place has
// none, only the user's own file.
const makeAppService = async (
  nativePath = '/data/Books/m4b-hash/Songbook.m4b',
  fixture = 'chapters-nero.m4b',
) => {
  // happy-dom's import.meta.url is not a file URL.
  const bytes = await readFile(`src/__tests__/fixtures/data/audiobook/${fixture}`);
  const file = new File([new Uint8Array(bytes)], 'Songbook.m4b', { type: 'audio/mp4' });
  return {
    isIOSApp: false,
    loadBookContent: vi.fn(async () => ({ book, file })),
    resolveNativeBookFilePath: vi.fn(async () => nativePath),
    openFile: vi.fn(async (path: string) => {
      if (!nativePath.endsWith(path)) throw new Error(`no file at ${path}`);
      return file;
    }),
    readFile: vi.fn(async () => bytes.buffer),
    resolveFilePath: vi.fn(async (path: string) => `/data/Books/${path}`),
    saveLibraryBooks: vi.fn(async () => {}),
  } as unknown as AppService;
};

const openedSource = () => mocks.controllerCtor.mock.calls[0]![0] as AudiobookSource;
const openedClock = () => mocks.controllerCtor.mock.calls[0]![1];
const openedHooks = () => mocks.controllerCtor.mock.calls[0]![2] as AudiobookProgressHooks;

describe('openM4bAudiobookSession (#9153)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isTauriAppPlatform.mockReturnValue(false);
    mocks.getOSPlatform.mockReturnValue('macos');
  });

  it('plays the stored file with its chapters from the saved position', async () => {
    const appService = await makeAppService();

    const session = await openM4bAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    const source = openedSource();
    expect(source.tracks).toHaveLength(1);
    expect(source.tracks[0]!.duration).toBeCloseTo(10, 1);
    expect(source.chapters.map((chapter) => chapter.title)).toEqual([
      'Opening Credits',
      'Chapter 1',
      'Chapter 2',
    ]);
    expect(source.startAt).toBe(4);
    expect(mocks.claim).toHaveBeenCalledOnce();
  });

  // #10219: an MP3 is no audio/mp4, and one with no chapter frames plays as one.
  it('plays an imported MP3 as audio/mpeg in one chapter', async () => {
    const mp3 = { ...book, format: 'MP3' } as Book;
    const appService = await makeAppService(undefined, 'silence-untagged.mp3');

    await openM4bAudiobookSession({ appService, book: mp3 });

    const source = openedSource();
    expect(source.tracks[0]!.mimeType).toBe('audio/mpeg');
    expect(source.tracks[0]!.duration).toBeCloseTo(10, 0);
    expect(source.chapters).toHaveLength(1);
  });

  it('marks the book finished when it plays to the end (#9435)', async () => {
    useLibraryStore.getState().setLibrary([book]);
    await openM4bAudiobookSession({ appService: await makeAppService(), book });

    openedHooks().onTick!(9);
    expect(useLibraryStore.getState().library[0]!.readingStatus).toBeUndefined();

    openedHooks().onEnd!(10, true);
    expect(useLibraryStore.getState().library[0]!.readingStatus).toBe('finished');
  });

  it('plays from a blob URL on the web, which has no file URL', async () => {
    await openM4bAudiobookSession({ appService: await makeAppService(), book });

    expect(openedClock()).toBeInstanceOf(BlobAudioClock);
  });

  // The web's file is backed by disk; a long audiobook is hundreds of MB.
  it('hands the web player the file without reading it into memory', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:m4b');
    const appService = await makeAppService();
    await openM4bAudiobookSession({ appService, book });
    const { file } = await appService.loadBookContent(book);
    const read = vi.spyOn(file, 'arrayBuffer');

    const clock = openedClock() as BlobAudioClock;
    void clock.load('m4b-hash', 0).catch(() => {});
    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce());

    const blob = createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe('audio/mp4');
    expect(blob.size).toBe(file.size);
    expect(read).not.toHaveBeenCalled();
    clock.destroy();
    createObjectURL.mockRestore();
  });

  it('plays through the WebView from an asset URL on macOS', async () => {
    mocks.isTauriAppPlatform.mockReturnValue(true);

    await openM4bAudiobookSession({ appService: await makeAppService(), book });

    const clock = openedClock();
    expect(clock).toBeInstanceOf(HtmlAudioClock);
    expect(clock).not.toBeInstanceOf(BlobAudioClock);
    const source = openedSource();
    expect(source.resolveUrl(source.tracks[0]!.contentUrl)).toBe(
      'asset://localhost/data/Books/m4b-hash/Songbook.m4b',
    );
  });

  // The Linux WebView has no AAC decoder; the native player has (#7240).
  it('plays through the native player from the file path on Linux', async () => {
    mocks.isTauriAppPlatform.mockReturnValue(true);
    mocks.getOSPlatform.mockReturnValue('linux');

    await openM4bAudiobookSession({ appService: await makeAppService(), book });

    expect(openedClock()).toBeInstanceOf(NativeAudiobookClock);
    const source = openedSource();
    expect(source.resolveUrl(source.tracks[0]!.contentUrl)).toBe(
      '/data/Books/m4b-hash/Songbook.m4b',
    );
  });

  // #9199: the listener left this book's player while it was opening, and may
  // have started something else since; claiming now would stop it.
  it('drops an open the listener has left without claiming the session', async () => {
    const appService = await makeAppService();

    const session = await openM4bAudiobookSession({ appService, book, isCurrent: () => false });

    expect(session).toBeNull();
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('plays an M4B read in place from the user’s own file', async () => {
    mocks.isTauriAppPlatform.mockReturnValue(true);
    const appService = await makeAppService('/Users/me/Audiobooks/Songbook.m4b');

    const session = await openM4bAudiobookSession({ appService, book });

    expect(session).not.toBeNull();
    const source = openedSource();
    expect(source.chapters).toHaveLength(3);
    expect(source.resolveUrl(source.tracks[0]!.contentUrl)).toBe(
      'asset://localhost/Users/me/Audiobooks/Songbook.m4b',
    );
  });
});
