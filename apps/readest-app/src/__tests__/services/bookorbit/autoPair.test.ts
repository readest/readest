// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  autoPairBookOrbitAudiobook,
  autoPairBookOrbitFromOPDS,
} from '@/services/bookorbit/autoPair';
import { MANIFEST_SCHEMA, SUPPORTED_SCHEMA_VERSION } from '@/services/bookorbit/manifest';
import type { BookOrbitManifest } from '@/services/bookorbit/manifest';
import { create } from 'zustand';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';

const mockReaderStore = create<{
  viewStates: Record<string, { viewSettings: { ttsUseNarration?: boolean } | null }>;
}>(() => ({ viewStates: {} }));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: mockReaderStore,
}));
import type { Book } from '@/types/book';

const manifest: BookOrbitManifest = {
  schema: MANIFEST_SCHEMA,
  schemaVersion: SUPPORTED_SCHEMA_VERSION,
  revision: 'f'.repeat(64),
  book: { id: 8, title: 'Sherlock', authors: ['Doyle'], narrators: [] },
  assets: [
    { assetId: 'aud_0', sequence: 0, format: 'mp3', durationMs: 100_000, sizeBytes: 1, etag: 'a' },
  ],
  chapters: [
    {
      id: 'ch_a',
      title: 'One',
      assetId: 'aud_0',
      sequence: 0,
      startMs: 0,
      endMs: 100_000,
      assetOffsetMs: 0,
    },
  ],
};

const book = { hash: 'h1', title: 'Sherlock', format: 'EPUB' } as Book;

const makeDeps = (over: Partial<Parameters<typeof autoPairBookOrbitAudiobook>[0]> = {}) => {
  const saveBookConfig = vi.fn().mockResolvedValue(undefined);
  return {
    book,
    bookId: 8,
    loadManifest: vi.fn().mockResolvedValue(manifest),
    loadTocChapterIds: vi.fn().mockResolvedValue(['c1']),
    appService: {
      loadBookConfig: vi.fn().mockResolvedValue({ updatedAt: 1, viewSettings: {} }),
      saveBookConfig,
    },
    settings: {},
    ...over,
  } as never as Parameters<typeof autoPairBookOrbitAudiobook>[0] & {
    appService: { saveBookConfig: typeof saveBookConfig };
  };
};

describe('autoPairBookOrbitAudiobook', () => {
  it('writes the pairing into the book config and turns narration on', async () => {
    const deps = makeDeps();

    const paired = await autoPairBookOrbitAudiobook(deps);

    expect(paired).toBe(true);
    const [, config] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(config.audiobook?.source).toMatchObject({ kind: 'bookorbit', bookId: 8 });
    expect(config.audiobook?.mappings).toEqual([{ ebookChapterId: 'c1', audioChapterId: 'ch_a' }]);
    // Without this the pairing exists but the reader never narrates from it.
    expect(config.viewSettings?.ttsUseNarration).toBe(true);
  });

  // Re-importing must not silently discard a pairing the user adjusted by hand.
  it('leaves an existing pairing alone', async () => {
    const deps = makeDeps({
      appService: {
        loadBookConfig: vi.fn().mockResolvedValue({ audiobook: { version: 1 }, viewSettings: {} }),
        saveBookConfig: vi.fn(),
      },
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  // Best effort throughout: a server hiccup must never fail the import that
  // triggered it -- the user still gets their ebook, just unpaired.
  it('reports failure instead of throwing when the manifest is unavailable', async () => {
    const deps = makeDeps({
      loadManifest: vi.fn().mockRejectedValue(new Error('offline')),
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('does not pair when the ebook has no chapters to map', async () => {
    const deps = makeDeps({ loadTocChapterIds: vi.fn().mockResolvedValue([]) } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('persists pre-populated audiobook without enabling ttsUseNarration when chapter counts disagree (#8684)', async () => {
    const deps = makeDeps({
      loadTocChapterIds: vi.fn().mockResolvedValue(['ch1.xhtml', 'ch2.xhtml', 'ch3.xhtml']),
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).toHaveBeenCalledTimes(1);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.source).toMatchObject({ kind: 'bookorbit', bookId: 8 });
    expect(saved.audiobook?.chapters).toHaveLength(1);
    expect(saved.audiobook?.mappings).toEqual([]);
    expect(saved.viewSettings?.ttsUseNarration).toBeUndefined();
  });

  it('skips redundant save when retry still cannot align an existing empty BookOrbit pairing (#8684)', async () => {
    const deps = makeDeps({
      loadTocChapterIds: vi.fn().mockResolvedValue(['ch1.xhtml', 'ch2.xhtml', 'ch3.xhtml']),
      appService: {
        loadBookConfig: vi.fn().mockResolvedValue({
          audiobook: {
            version: 1,
            source: { kind: 'bookorbit', bookId: 8, tracks: [] },
            mappings: [],
          },
          viewSettings: {},
        }),
        saveBookConfig: vi.fn().mockResolvedValue(undefined),
      },
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('skips non-EPUB books without attempting pairing (#8684)', async () => {
    const deps = makeDeps({
      book: { hash: 'h2', title: 'Manual', format: 'PDF' } as Book,
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('retries pairing when a prior BookOrbit auto-pairing was persisted with empty mappings (#8684)', async () => {
    const deps = makeDeps({
      appService: {
        loadBookConfig: vi.fn().mockResolvedValue({
          audiobook: {
            version: 1,
            source: { kind: 'bookorbit', bookId: 8, tracks: [] },
            mappings: [],
          },
          viewSettings: {},
        }),
        saveBookConfig: vi.fn().mockResolvedValue(undefined),
      },
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(true);
    expect(deps.appService.saveBookConfig).toHaveBeenCalledTimes(1);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.mappings).toEqual([{ ebookChapterId: 'c1', audioChapterId: 'ch_a' }]);
  });

  it('re-reads latest config before saving and publishes pairing to live bookDataStore (#8684)', async () => {
    mockReaderStore.setState({
      viewStates: {
        'h1-view1': { viewSettings: { ttsUseNarration: false } },
        'h2-view1': { viewSettings: { ttsUseNarration: false } },
      },
    });
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book,
          file: null,
          bookDoc: null,
          isFixedLayout: false,
          config: { updatedAt: 10, location: 'epubcfi(/6/2!/4/2/1:0)', viewSettings: {} } as never,
        },
      },
    });
    try {
      const deps = makeDeps({
        loadManifest: vi.fn(async () => {
          // Simulate reader advancing progress while manifest fetch is in flight.
          useBookDataStore.setState((state) => ({
            booksData: {
              ...state.booksData,
              h1: {
                ...state.booksData['h1']!,
                config: {
                  ...state.booksData['h1']!.config!,
                  location: 'epubcfi(/6/8!/4/2/1:0)',
                },
              },
            },
          }));
          return manifest;
        }),
      } as never);

      expect(await autoPairBookOrbitAudiobook(deps)).toBe(true);
      const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
      expect(saved.location).toBe('epubcfi(/6/8!/4/2/1:0)');
      expect(saved.audiobook?.mappings).toEqual([{ ebookChapterId: 'c1', audioChapterId: 'ch_a' }]);
      expect(saved.viewSettings?.ttsUseNarration).toBe(true);

      const live = useBookDataStore.getState().getConfig('h1');
      expect(live?.location).toBe('epubcfi(/6/8!/4/2/1:0)');
      expect(live?.audiobook?.mappings).toEqual([{ ebookChapterId: 'c1', audioChapterId: 'ch_a' }]);
      expect(live?.viewSettings?.ttsUseNarration).toBe(true);
      expect(mockReaderStore.getState().viewStates['h1-view1']?.viewSettings?.ttsUseNarration).toBe(
        true,
      );
      expect(mockReaderStore.getState().viewStates['h2-view1']?.viewSettings?.ttsUseNarration).toBe(
        false,
      );
    } finally {
      useBookDataStore.setState({ booksData: {} });
      mockReaderStore.setState({ viewStates: {} });
    }
  });

  it('aborts save if a user pairing lands while manifest fetch is in flight (#8684)', async () => {
    const loadBookConfig = vi
      .fn()
      .mockResolvedValueOnce({ updatedAt: 1, viewSettings: {} })
      .mockResolvedValueOnce({ updatedAt: 2, audiobook: { version: 1 }, viewSettings: {} });
    const deps = makeDeps({
      appService: {
        loadBookConfig,
        saveBookConfig: vi.fn().mockResolvedValue(undefined),
      },
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('falls back to candidate chapter lists when top-level TOC count does not match (#8684)', async () => {
    const deps = makeDeps({
      loadTocCandidateChapterLists: vi.fn().mockResolvedValue([
        ['xhtml/p-part1.xhtml', 'xhtml/p-part2.xhtml'],
        ['xhtml/p-cover.xhtml', 'xhtml/p-001.xhtml', 'xhtml/p-colophon.xhtml'],
      ]),
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(true);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.mappings).toEqual([
      { ebookChapterId: 'xhtml/p-001.xhtml', audioChapterId: 'ch_a' },
    ]);
  });
  it('serializes pairing writes with concurrent bookDataStore.saveConfig so neither progress nor pairing is lost', async () => {
    let markFirstWriteStarted!: () => void;
    const firstWriteStarted = new Promise<void>((resolve) => {
      markFirstWriteStarted = resolve;
    });
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const saveBookConfig = vi
      .fn()
      .mockImplementationOnce(async () => {
        markFirstWriteStarted();
        await firstWriteGate;
      })
      .mockResolvedValue(undefined);

    useLibraryStore.setState({
      library: [book],
      hashIndex: new Map([['h1', 0]]),
    });
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book,
          file: null,
          bookDoc: null,
          isFixedLayout: false,
          config: { updatedAt: 10, location: 'epubcfi(/6/2!/4/2/1:0)', viewSettings: {} } as never,
        },
      },
    });
    try {
      const staleProgressSnapshot = {
        updatedAt: 10,
        location: 'epubcfi(/6/10!/4/2/1:0)',
        viewSettings: {},
      } as never;
      const envConfig = {
        getAppService: async () => ({
          saveBookConfig,
          saveLibraryBooks: vi.fn().mockResolvedValue(undefined),
        }),
      } as never;

      // Start an auto-pair write first (blocked on saveBookConfig #1).
      const deps = makeDeps({
        appService: {
          loadBookConfig: vi.fn().mockResolvedValue({ updatedAt: 1, viewSettings: {} }),
          saveBookConfig,
        },
      } as never);
      const pairPromise = autoPairBookOrbitAudiobook(deps);
      // Wait until autoPair has entered the serialized queue and started saveBookConfig #1.
      await firstWriteStarted;

      // While autoPair's disk write is in flight, the reader saves progress with a pre-pairing snapshot.
      const savePromise = useBookDataStore
        .getState()
        .saveConfig(envConfig, 'h1-view1', staleProgressSnapshot, {} as never);

      releaseFirstWrite();
      expect(await pairPromise).toBe(true);
      await savePromise;

      expect(saveBookConfig).toHaveBeenCalledTimes(2);
      const [, secondSavedConfig] = saveBookConfig.mock.calls[1]!;
      expect(secondSavedConfig.location).toBe('epubcfi(/6/10!/4/2/1:0)');
      expect(secondSavedConfig.audiobook?.mappings).toEqual([
        { ebookChapterId: 'c1', audioChapterId: 'ch_a' },
      ]);
      expect(secondSavedConfig.viewSettings?.ttsUseNarration).toBe(true);
    } finally {
      useBookDataStore.setState({ booksData: {} });
      useLibraryStore.setState({ library: [], hashIndex: new Map() });
    }
  });
});

describe('autoPairBookOrbitFromOPDS (#8684)', () => {
  it('returns false immediately for non-EPUB books, missing BookOrbit settings, or mismatched hosts', async () => {
    const appService = {
      loadBookConfig: vi.fn(),
      saveBookConfig: vi.fn(),
      loadBookContent: vi.fn(),
      resolveNativeBookFilePath: vi.fn(),
    } as never;

    expect(
      await autoPairBookOrbitFromOPDS({
        book: { hash: 'h1', title: 'Comic', format: 'CBZ' } as Book,
        audioHrefs: ['https://bo.example.com/api/v1/opds/8/download?fileId=2'],
        appService,
        settings: { bookorbit: { serverUrl: 'https://bo.example.com', apiKey: 'k' } } as never,
      }),
    ).toBe(false);

    expect(
      await autoPairBookOrbitFromOPDS({
        book,
        audioHrefs: ['https://bo.example.com/api/v1/opds/8/download?fileId=2'],
        appService,
        settings: {} as never,
      }),
    ).toBe(false);

    expect(
      await autoPairBookOrbitFromOPDS({
        book,
        audioHrefs: ['https://other.example.com/api/v1/opds/8/download?fileId=2'],
        appService,
        settings: { bookorbit: { serverUrl: 'https://bo.example.com', apiKey: 'k' } } as never,
      }),
    ).toBe(false);
  });
});
