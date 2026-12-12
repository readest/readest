// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useABSProgressSync } from '@/app/reader/hooks/useABSProgressSync';
import {
  writeLastSyncedAudioTime,
  writeLastSyncedEbookLocation,
} from '@/services/audiobookshelf/ebookProgress';
import type { OverlayTimeline } from '@/services/audiobookshelf/overlayTimeline';

// A read-aloud EPUB whose Media Overlays match the item's audiobook (#8484):
// section 1 narrates `a1` from 0 s, section 2 (the open page) `s1` from 12 s
// and `s2` from 16 s.
const h = vi.hoisted(() => {
  const makeStore = <T,>(state: T) => {
    const fn = <R,>(selector?: (s: T) => R) => (selector ? selector(state) : state) as R | T;
    (fn as unknown as { getState: () => T }).getState = () => state;
    return fn as { <R>(selector: (s: T) => R): R; getState: () => T };
  };
  const listeners = new Map<string, Set<(event: CustomEvent) => void>>();
  return {
    makeStore,
    listeners,
    emit: (name: string, detail: unknown) =>
      listeners.get(name)?.forEach((fn) => fn(new CustomEvent(name, { detail }))),
    goTo: vi.fn(),
    getMe: vi.fn(),
    getItemExpanded: vi.fn(),
    patchProgress: vi.fn(),
    recordFlow: vi.fn(),
    open: true,
    previewMode: false,
    ttsLocation: undefined as string | undefined,
    progress: null as unknown,
    book: {
      hash: 'h1',
      format: 'ABS',
      filePath: 'abs-ebook://srv/item1',
      metadata: { absMediaType: 'ebook' },
    },
  };
});

const timeline: OverlayTimeline = {
  duration: 20,
  offsets: new Map(),
  clips: [
    { sectionIndex: 1, textHref: 'OEBPS/ch1.xhtml', textId: 'a1', start: 0 },
    { sectionIndex: 2, textHref: 'OEBPS/ch2.xhtml', textId: 's1', start: 12 },
    { sectionIndex: 2, textHref: 'OEBPS/ch2.xhtml', textId: 's2', start: 16 },
  ],
};

vi.mock('@/services/audiobookshelf/overlayTimeline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/audiobookshelf/overlayTimeline')>()),
  loadOverlayTimeline: async () => timeline,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({}) } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.progress,
  // Closing the book drops its progress and view state.
  getBookProgress: () => (h.open ? h.progress : null),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.makeStore({
    getView: () =>
      h.open
        ? {
            goTo: h.goTo,
            goToFraction: vi.fn(),
            // Read Aloud's sentence, in the section on the page.
            resolveCFI: () => ({
              index: 2,
              anchor: (doc: Document) => {
                const range = doc.createRange();
                range.selectNodeContents(doc.getElementById('s2')!);
                return range;
              },
            }),
          }
        : null,
    getViewState: () => (h.open ? { previewMode: h.previewMode } : null),
    getViewSettings: () => ({ ttsLocation: h.ttsLocation }),
    viewStates: {},
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: h.makeStore({
    getBookData: () => ({
      book: h.book,
      bookDoc: { sections: [{}, { mediaOverlay: { href: 'OEBPS/ch1.smil' } }] },
    }),
    getConfig: () => ({}),
  }),
}));
vi.mock('@/store/absServerStore', () => ({
  findABSServerById: () => ({ id: 'srv', name: 'Home', url: 'http://abs.local' }),
}));
vi.mock('@/services/audiobookshelf/createClient', () => ({
  createAbsClient: () => ({
    getMe: h.getMe,
    patchProgress: h.patchProgress,
    getItemExpanded: h.getItemExpanded,
  }),
}));
vi.mock('@/services/sync/dataFlow/log', () => ({ recordFlow: h.recordFlow }));
vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    on: (name: string, fn: (event: CustomEvent) => void) => {
      if (!h.listeners.has(name)) h.listeners.set(name, new Set());
      h.listeners.get(name)!.add(fn);
    },
    off: (name: string, fn: (event: CustomEvent) => void) => h.listeners.get(name)?.delete(fn),
    dispatch: vi.fn(),
  },
}));

const LOCAL = 'epubcfi(/6/6!/4/2,/2[s1],/4[s2]/1:3)';

const serverRow = (row: { currentTime?: number; ebookLocation?: string | null } = {}) => ({
  mediaProgress: [
    {
      libraryItemId: 'item1',
      currentTime: row.currentTime ?? 0,
      duration: 20,
      isFinished: false,
      lastUpdate: Date.now(),
      ebookLocation: row.ebookLocation ?? null,
      ebookProgress: 0,
    },
  ],
});

const showPage = () => {
  const doc = document.implementation.createHTMLDocument('ch2');
  doc.body.innerHTML = '<p id="s1">First.</p><p id="s2">Second.</p>';
  const range = doc.createRange();
  range.selectNodeContents(doc.body);
  h.progress = { location: LOCAL, fraction: 0.5, index: 2, range };
};

/** Opens the book and waits for its pull to settle; the hook stays mounted. */
const open = async () => {
  const hook = renderHook(() => useABSProgressSync('book-1'));
  await waitFor(() => expect(h.recordFlow).toHaveBeenCalled());
  h.recordFlow.mockClear();
  return hook;
};

/** What Read Aloud moving to the next sentence and the book closing publish. */
const nextSentenceThenClose = () => {
  h.emit('tts-position', { bookKey: 'book-1', kind: 'sentence' });
  h.emit('sync-book-progress', { bookKey: 'book-1' });
};

describe('useABSProgressSync with a matching read-aloud EPUB (#8484)', () => {
  beforeEach(() => {
    localStorage.clear();
    h.listeners.clear();
    h.goTo.mockClear();
    h.patchProgress.mockReset();
    h.patchProgress.mockResolvedValue(undefined);
    h.getMe.mockReset();
    h.getItemExpanded.mockReset();
    h.getItemExpanded.mockResolvedValue({ media: { duration: 20 } });
    h.open = true;
    h.previewMode = false;
    h.ttsLocation = undefined;
    showPage();
  });

  it('pushes the listening position when Read Aloud moves on within a page', async () => {
    h.getMe.mockResolvedValue(serverRow({ ebookLocation: LOCAL }));
    await open();
    // Read Aloud is on the page's second sentence, which starts at 16 s.
    h.ttsLocation = 'epubcfi(/6/6!/4/2/4[s2]/1:0)';
    nextSentenceThenClose();
    await waitFor(() => expect(h.patchProgress).toHaveBeenCalled());
    expect(h.patchProgress.mock.calls[0]![1]).toMatchObject({ currentTime: 16, duration: 20 });
  });

  it('pushes while Read Aloud keeps moving, not only once it pauses', async () => {
    h.getMe.mockResolvedValue(serverRow({ ebookLocation: LOCAL }));
    await open();
    vi.useFakeTimers();
    try {
      // A synthesized voice reports every word, a few hundred ms apart.
      for (let i = 0; i < 20; i++) {
        h.emit('tts-position', { bookKey: 'book-1', kind: 'word' });
        await vi.advanceTimersByTimeAsync(300);
      }
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(h.patchProgress).toHaveBeenCalled());
  });

  it('pushes the listening position again after a push that failed', async () => {
    h.getMe.mockResolvedValue(serverRow({ ebookLocation: LOCAL }));
    h.patchProgress.mockRejectedValueOnce(new Error('offline'));
    await open();
    nextSentenceThenClose();
    await waitFor(() => expect(h.patchProgress).toHaveBeenCalledTimes(1));
    nextSentenceThenClose();
    await waitFor(() => expect(h.patchProgress).toHaveBeenCalledTimes(2));
    expect(h.patchProgress.mock.calls[1]![1]).toMatchObject({ currentTime: 12 });
  });

  it('keeps the listening position when its sentence is already on the page', async () => {
    // Listening moved the row on; its ebook position is an older page.
    h.getMe.mockResolvedValue(
      serverRow({ currentTime: 17, ebookLocation: 'epubcfi(/6/4!/4/2/2/1:0)' }),
    );
    await open();
    expect(h.goTo).not.toHaveBeenCalled();
  });

  it('still follows the listening position after an open that only previewed a link', async () => {
    h.getMe.mockResolvedValue(serverRow({ currentTime: 2 }));
    h.previewMode = true;
    (await open()).unmount();
    expect(h.goTo).not.toHaveBeenCalled();

    h.previewMode = false;
    await open();
    expect(h.goTo).toHaveBeenCalledWith('OEBPS/ch1.xhtml#a1');
  });

  it('follows a page read past the narration after the listening position it left', async () => {
    // Another device pushed the sentence at 2 s, then read on into a section
    // with no narration (spine 4), which leaves the listening position alone.
    writeLastSyncedEbookLocation('h1', LOCAL);
    writeLastSyncedAudioTime('h1', 12);
    const appendix = 'epubcfi(/6/10!/4/2/1:0)';
    h.getMe.mockResolvedValue(serverRow({ currentTime: 2, ebookLocation: appendix }));
    (await open()).unmount();
    expect(h.goTo.mock.calls).toEqual([[appendix]]);

    // Neither position is new on the next open.
    h.goTo.mockClear();
    await open();
    expect(h.goTo).not.toHaveBeenCalled();
  });

  it('matches the recording again after the audiobook lookup failed', async () => {
    h.getItemExpanded.mockRejectedValueOnce(new Error('offline'));
    h.getMe.mockResolvedValue(serverRow({ ebookLocation: LOCAL }));
    const { rerender } = await open();
    // A page turn pushes again.
    h.progress = { ...(h.progress as object), location: 'epubcfi(/6/6!/4/2,/2[s1],/4[s2]/1:5)' };
    rerender();
    h.emit('sync-book-progress', { bookKey: 'book-1' });
    await waitFor(() => expect(h.patchProgress).toHaveBeenCalled());
    expect(h.patchProgress.mock.calls[0]![1]).toMatchObject({ currentTime: 12, duration: 20 });
  });
});
