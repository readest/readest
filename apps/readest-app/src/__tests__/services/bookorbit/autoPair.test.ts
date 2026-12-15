// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { autoPairBookOrbitAudiobook } from '@/services/bookorbit/autoPair';
import { MANIFEST_SCHEMA, SUPPORTED_SCHEMA_VERSION } from '@/services/bookorbit/manifest';
import type { BookOrbitManifest } from '@/services/bookorbit/manifest';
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

  it('skips non-EPUB books and coalesces concurrent in-flight auto-pair calls', async () => {
    const nonEpub = makeDeps({
      book: {
        hash: 'pdf-1',
        format: 'PDF',
        title: 'PDF Book',
        author: 'A',
        createdAt: 0,
        updatedAt: 0,
      },
    });
    expect(await autoPairBookOrbitAudiobook(nonEpub)).toBe(false);
    expect(nonEpub.loadManifest).not.toHaveBeenCalled();

    let resolveManifest!: (v: unknown) => void;
    const loadManifest = vi.fn(
      () =>
        new Promise((r) => {
          resolveManifest = r;
        }),
    );
    const bookCoalesce = {
      hash: 'book-coalesce',
      format: 'EPUB' as const,
      title: 'The Hobbit',
      author: 'Tolkien',
      createdAt: 0,
      updatedAt: 0,
    };
    const deps1 = makeDeps({ book: bookCoalesce, loadManifest } as never);
    const deps2 = makeDeps({ book: bookCoalesce, loadManifest } as never);
    const p1 = autoPairBookOrbitAudiobook(deps1);
    const p2 = autoPairBookOrbitAudiobook(deps2);
    for (let i = 0; i < 5 && !resolveManifest; i++) {
      await Promise.resolve();
    }
    resolveManifest(manifest);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(loadManifest).toHaveBeenCalledTimes(1);
  });

  it('aborts saving if freshConfig already gained an audiobook pairing concurrently', async () => {
    const deps = makeDeps({
      book: {
        hash: 'book-race',
        format: 'EPUB',
        title: 'The Hobbit',
        author: 'Tolkien',
        createdAt: 0,
        updatedAt: 0,
      },
    });
    vi.mocked(deps.appService.loadBookConfig)
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({ audiobook: { bookorbit: { bookId: 99 } } } as never);
    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('skips saving when shouldCommit flips to false while manifest is in flight', async () => {
    let allowCommit = true;
    const deps = makeDeps({
      book: {
        hash: 'book-disconnect-race',
        format: 'EPUB',
        title: 'The Hobbit',
        author: 'Tolkien',
        createdAt: 0,
        updatedAt: 0,
      },
      loadManifest: vi.fn().mockImplementation(async () => {
        allowCommit = false;
        return manifest;
      }),
      shouldCommit: () => allowCommit,
    } as never);

    expect(await autoPairBookOrbitAudiobook(deps)).toBe(false);
    expect(deps.appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('commits when a cancelled caller is superseded by an active caller for the same hash', async () => {
    let releaseManifest!: (m: typeof manifest) => void;
    const manifestGate = new Promise<typeof manifest>((resolve) => {
      releaseManifest = resolve;
    });
    let firstAllowed = true;
    const book = {
      hash: 'book-superseded-sync',
      format: 'EPUB' as const,
      title: 'The Hobbit',
      author: 'Tolkien',
      createdAt: 0,
      updatedAt: 0,
    };
    const firstDeps = makeDeps({
      book,
      loadManifest: vi.fn().mockReturnValue(manifestGate),
      shouldCommit: () => firstAllowed,
    } as never);
    const secondDeps = makeDeps({
      book,
      shouldCommit: () => true,
    } as never);

    const firstRun = autoPairBookOrbitAudiobook(firstDeps);
    const secondRun = autoPairBookOrbitAudiobook(secondDeps);
    firstAllowed = false;
    releaseManifest(manifest);

    expect(await firstRun).toBe(true);
    expect(await secondRun).toBe(true);
    expect(firstDeps.appService.saveBookConfig).toHaveBeenCalledTimes(1);
  });
});
