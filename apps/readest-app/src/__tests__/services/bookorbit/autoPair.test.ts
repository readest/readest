// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  autoPairBookOrbitAudiobook,
  loadEbookChapterIds,
  refreshBookOrbitPairing,
} from '@/services/bookorbit/autoPair';
import { MANIFEST_SCHEMA, SUPPORTED_SCHEMA_VERSION } from '@/services/bookorbit/manifest';
import type { BookOrbitManifest } from '@/services/bookorbit/manifest';
import type { Book } from '@/types/book';

const mockOpen = vi.hoisted(() => vi.fn());
vi.mock('@/libs/document', () => ({
  DocumentLoader: class {
    open() {
      return mockOpen();
    }
  },
}));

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

const tocOf = (topLevel: string[], nested: string[] = []) =>
  vi.fn().mockResolvedValue({ topLevel, all: [...topLevel, ...nested] });

const makeDeps = (over: Partial<Parameters<typeof autoPairBookOrbitAudiobook>[0]> = {}) => {
  const saveBookConfig = vi.fn().mockResolvedValue(undefined);
  return {
    book,
    bookId: 8,
    loadManifest: vi.fn().mockResolvedValue(manifest),
    loadTocChapterIds: tocOf(['c1']),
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
    // Preserves the existing LWW timestamp so local-only pairing never overwrites
    // newer remote reading progress on WebDAV/S3 sync.
    expect(config.updatedAt).toBe(1);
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
    const deps = makeDeps({ loadTocChapterIds: tocOf([]) } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('merges onto the latest persisted config if sync updated it while fetching the manifest', async () => {
    const loadBookConfig = vi
      .fn()
      .mockResolvedValueOnce({ updatedAt: 100, location: 'old-cfi', viewSettings: {} })
      .mockResolvedValueOnce({
        updatedAt: 200,
        location: 'newer-synced-cfi',
        booknotes: [{ id: 'n1' }],
        viewSettings: {},
      });
    const saveBookConfig = vi.fn().mockResolvedValue(undefined);
    const deps = makeDeps({
      appService: { loadBookConfig, saveBookConfig },
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(true);
    expect(loadBookConfig).toHaveBeenCalledTimes(2);
    const [, saved] = saveBookConfig.mock.calls[0]!;
    expect(saved.updatedAt).toBe(200);
    expect(saved.location).toBe('newer-synced-cfi');
    expect(saved.booknotes).toEqual([{ id: 'n1' }]);
    expect(saved.audiobook?.source).toMatchObject({ kind: 'bookorbit', bookId: 8 });
  });

  const zeroManifest: BookOrbitManifest = {
    ...manifest,
    assets: [{ ...manifest.assets[0]!, durationMs: 0 }],
  };
  const savedPairing = (
    duration: number,
    mappings: { ebookChapterId: string; audioChapterId: string }[],
  ) => ({
    version: 1,
    title: 'Sherlock',
    files: [{ id: 'bookorbit', name: 'Sherlock', path: 'bookorbit://8', duration }],
    chapters: [{ id: 'ch_a', fileId: 'bookorbit', label: 'One', start: 0, end: duration }],
    mappings,
    createdAt: 1,
    source: {
      kind: 'bookorbit' as const,
      bookId: 8,
      tracks: [
        {
          index: 0,
          startOffset: 0,
          duration,
          contentUrl: '/api/v1/audiobooks/8/assets/aud_0/content',
        },
      ],
    },
  });
  const withSaved = (audiobook: unknown, over: object = {}, viewSettings: object = {}) =>
    makeDeps({
      appService: {
        loadBookConfig: vi.fn().mockResolvedValue({ updatedAt: 1, audiobook, viewSettings }),
        saveBookConfig: vi.fn().mockResolvedValue(undefined),
      },
      ...over,
    } as never);

  // Read Aloud uses the synthetic voice while nothing is mapped; the saved
  // pairing is what tells a later sync to ask the server again.
  it('saves a 0s manifest without mappings, so it cannot narrate', async () => {
    const deps = makeDeps({ loadManifest: vi.fn().mockResolvedValue(zeroManifest) } as never);

    await autoPairBookOrbitAudiobook(deps);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.source).toMatchObject({ kind: 'bookorbit', bookId: 8 });
    expect(saved.audiobook?.mappings).toEqual([]);
  });

  it('refreshes an existing 0s BookOrbit pairing once valid duration metadata is available', async () => {
    const deps = withSaved(savedPairing(0, [{ ebookChapterId: 'c1', audioChapterId: 'ch_a' }]));

    expect(await refreshBookOrbitPairing(deps)).toBe(true);
    expect(deps.appService.saveBookConfig).toHaveBeenCalledTimes(1);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.files[0]?.duration).toBe(100);
    expect(saved.audiobook?.source?.tracks[0]?.duration).toBe(100);
    expect(saved.updatedAt).toBe(1);
  });

  it('does not open the ebook or save while the server still reports 0s', async () => {
    const deps = withSaved(savedPairing(0, []), {
      loadManifest: vi.fn().mockResolvedValue(zeroManifest),
    });

    expect(await refreshBookOrbitPairing(deps)).toBe(false);
    expect(deps.loadTocChapterIds).not.toHaveBeenCalled();
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('keeps the chosen mappings and voice when refreshing a 0s pairing', async () => {
    const mappings = [{ ebookChapterId: 'c2', audioChapterId: 'ch_a' }];
    const deps = withSaved(
      savedPairing(0, mappings),
      { loadTocChapterIds: tocOf(['c1', 'c2']) },
      { ttsUseNarration: false },
    );

    expect(await refreshBookOrbitPairing(deps)).toBe(true);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.files[0]?.duration).toBe(100);
    expect(saved.audiobook?.mappings).toEqual(mappings);
    expect(saved.viewSettings?.ttsUseNarration).toBe(false);
  });

  // The pairing of a replaced EPUB is carried over to the new file, whose
  // chapters can have other names. Unmapped, the narration would not play.
  it('rebuilds a carried-over pairing whose chapters are not in this ebook', async () => {
    const deps = withSaved(
      savedPairing(100, [{ ebookChapterId: 'old.xhtml', audioChapterId: 'ch_a' }]),
      {},
      { ttsUseNarration: false },
    );

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(true);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.mappings).toEqual([{ ebookChapterId: 'c1', audioChapterId: 'ch_a' }]);
    expect(saved.viewSettings?.ttsUseNarration).toBe(false);
  });

  it('leaves a valid BookOrbit pairing that maps this ebook alone', async () => {
    const deps = withSaved(savedPairing(100, [{ ebookChapterId: 'c1', audioChapterId: 'ch_a' }]));

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.loadManifest).not.toHaveBeenCalled();
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  // Mapped by hand to nested entries, where counting top-level ones found no match.
  // The pairing dialog offers nested entries too; auto-pairing maps only the
  // top level, so it must not judge a saved pairing by that alone.
  it('keeps a pairing mapped by hand to a nested chapter', async () => {
    const mappings = [{ ebookChapterId: 'nested', audioChapterId: 'ch_a' }];
    const loadTocChapterIds = tocOf(['c1'], ['nested']);

    const valid = withSaved(savedPairing(100, mappings), { loadTocChapterIds });
    expect(await autoPairBookOrbitAudiobook(valid)).toBe(false);

    const broken = withSaved(savedPairing(0, mappings), { loadTocChapterIds });
    expect(await refreshBookOrbitPairing(broken)).toBe(true);
    const [, saved] = broken.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.mappings).toEqual(mappings);
  });

  // Unpaired while the manifest loads, or while the ebook is opened for its TOC.
  it.each([
    0, 1,
  ])('does not undo an unpair made during a refresh (after %i reads)', async (reads) => {
    const loadBookConfig = vi.fn().mockResolvedValue({ updatedAt: 1, viewSettings: {} });
    for (let i = 0; i < reads; i++) {
      loadBookConfig.mockResolvedValueOnce({ audiobook: savedPairing(0, []), viewSettings: {} });
    }
    const deps = makeDeps({ appService: { loadBookConfig, saveBookConfig: vi.fn() } } as never);

    expect(await refreshBookOrbitPairing(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('keeps hand-made mappings that auto-pairing has nothing better for', async () => {
    const mappings = [{ ebookChapterId: 'nested.xhtml', audioChapterId: 'ch_a' }];
    const deps = withSaved(savedPairing(100, mappings), {
      loadTocChapterIds: tocOf(['c1', 'c2']),
    });

    await autoPairBookOrbitAudiobook(deps);
    for (const [, saved] of deps.appService.saveBookConfig.mock.calls) {
      expect(saved.audiobook?.mappings).toEqual(mappings);
    }
  });

  it('preserves compatible manual mappings and narration opt-out when repairing a 0s pairing', async () => {
    const staleZeroPairing = {
      version: 1 as const,
      title: 'T',
      files: [{ id: 'bookorbit', name: 'T', path: 'bookorbit:8', duration: 0 }],
      chapters: [
        { id: 'ch_a', fileId: 'bookorbit', label: 'One', start: 0, end: 0 },
        { id: 'ch_b', fileId: 'bookorbit', label: 'Two', start: 0, end: 0 },
      ],
      mappings: [{ ebookChapterId: 'c2', audioChapterId: 'ch_a' }],
      createdAt: 1,
      source: {
        kind: 'bookorbit' as const,
        bookId: 8,
        tracks: [
          {
            index: 0,
            startOffset: 0,
            duration: 0,
            contentUrl: '/api/v1/audiobooks/8/assets/aud_0/content',
          },
        ],
      },
    };
    const deps = makeDeps({
      loadTocChapterIds: tocOf(['c1', 'c2']),

      appService: {
        loadBookConfig: vi.fn().mockResolvedValue({
          updatedAt: 1,
          audiobook: staleZeroPairing,
          viewSettings: { ttsUseNarration: false },
        }),
        saveBookConfig: vi.fn().mockResolvedValue(undefined),
      },
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(true);
    const [, saved] = deps.appService.saveBookConfig.mock.calls[0]!;
    expect(saved.audiobook?.files[0]?.duration).toBe(100);
    expect(saved.audiobook?.mappings).toEqual([{ ebookChapterId: 'c2', audioChapterId: 'ch_a' }]);
    expect(saved.viewSettings?.ttsUseNarration).toBe(false);
  });
});

describe('loadEbookChapterIds', () => {
  // A PDF's pdf.js worker outlives GC, so the document opened to read the TOC
  // must be released (#5387). Auto-download reads one per paired book.
  it('releases the document it opened', async () => {
    const destroy = vi.fn();
    const toc = [{ label: 'One', href: 'one.xhtml', subitems: [{ label: 'I', href: 'i.xhtml' }] }];
    mockOpen.mockResolvedValue({ book: { toc, destroy } });
    const appService = {
      loadBookContent: vi.fn().mockResolvedValue({ file: new File([''], 'b.epub') }),
      resolveNativeBookFilePath: vi.fn().mockResolvedValue(null),
    };

    expect(await loadEbookChapterIds(appService, book)).toEqual({
      topLevel: ['one.xhtml'],
      all: ['one.xhtml', 'i.xhtml'],
    });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('closes a native ClosableFile handle even when opening fails', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const file = Object.assign(new File([''], 'b.epub'), { close });
    mockOpen.mockRejectedValueOnce(new Error('corrupt epub'));
    const appService = {
      loadBookContent: vi.fn().mockResolvedValue({ file }),
      resolveNativeBookFilePath: vi.fn().mockResolvedValue('/tmp/b.epub'),
    };

    await expect(loadEbookChapterIds(appService, book)).rejects.toThrow('corrupt epub');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
