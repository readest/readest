import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { DocumentLoader } from '@/libs/document';
import type { BookDoc } from '@/libs/document';
import type { FoliateView, Renderer } from '@/types/view';
import { NativePageTurn } from '@/app/reader/utils/nativePageTurn';

// Vite serves fixture files; fetch the EPUB at runtime in the browser.
const EPUB_URL = new URL('../fixtures/data/sample-alice.epub', import.meta.url).href;

let book: BookDoc;

const loadEPUB = async () => {
  const resp = await fetch(EPUB_URL);
  const buffer = await resp.arrayBuffer();
  const file = new File([buffer], 'sample-alice.epub', { type: 'application/epub+zip' });
  const loader = new DocumentLoader(file);
  const { book } = await loader.open();
  return book;
};

/**
 * Wait for the paginator to emit 'stabilized'.
 * MUST be called BEFORE the action that triggers stabilization (e.g. goTo),
 * because #display dispatches 'stabilized' synchronously before returning.
 */
const waitForStabilized = (el: HTMLElement, timeout = 10000) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stabilized timeout')), timeout);
    el.addEventListener(
      'stabilized',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** Wait until `getContents().length >= n` or timeout. */
const waitForViews = async (el: Renderer, n: number, timeout = 10000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (el.getContents().length >= n) return;
    await new Promise((r) => setTimeout(r, 100));
  }
};

/** Wait for fill to complete by polling until getContents count stabilizes. */
const waitForFillComplete = async (el: Renderer, timeout = 10000) => {
  const start = Date.now();
  let lastCount = -1;
  let stableFor = 0;
  while (Date.now() - start < timeout) {
    const count = el.getContents().length;
    if (count === lastCount) {
      stableFor += 100;
      if (stableFor >= 500) return;
    } else {
      stableFor = 0;
      lastCount = count;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
};

/**
 * Wait until the paginator takes a page preview. It refuses one while the
 * sections around the page load after a jump, and on a slow machine one
 * section can take longer than the 500 ms waitForFillComplete allows (#9434).
 */
const waitForPreviewReady = async (el: Renderer, forward = false) => {
  await waitForFillComplete(el);
  await vi.waitUntil(async () => (await el.previewPage!(forward, async () => true)) !== null, {
    timeout: 10000,
    interval: 20,
  });
};

/** Hold snapshot encoding open so tests can interrupt a preview after capture starts. */
const startPausedPreview = async (paginator: Renderer, signal?: AbortSignal) => {
  let complete!: () => void;
  const snapshot = new Promise<void>((resolve) => {
    complete = resolve;
  });
  try {
    return await vi.waitUntil(
      async () => {
        let started!: () => void;
        const ready = new Promise<true>((resolve) => {
          started = () => resolve(true);
        });
        const preview = paginator.previewPage!(
          false,
          () => {
            started();
            return snapshot;
          },
          signal,
        );
        // ResizeObserver can cancel during preview's paint frames. Wait for
        // that attempt to finish before retrying; capture readiness alone hangs.
        const captured = await Promise.race([ready, preview.then(() => false)]);
        return captured ? { preview, complete } : false;
      },
      { timeout: 3000, interval: 20 },
    );
  } catch (error) {
    complete();
    throw error;
  }
};

describe('Paginator multi-view architecture (browser)', () => {
  let paginator: Renderer;

  beforeAll(async () => {
    book = await loadEPUB();
    await import('foliate-js/paginator.js');
  }, 30000);

  const createPaginator = (width = 800) => {
    const el = document.createElement('foliate-paginator') as Renderer;
    // The paginator needs non-zero dimensions for layout calculations
    Object.assign(el.style, {
      width: `${width}px`,
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    document.body.appendChild(el);
    return el;
  };

  /** Create paginator, open book, navigate to section, wait for stabilized. */
  const setupAt = async (index: number) => {
    paginator = createPaginator();
    paginator.open(book);
    const stabilized = waitForStabilized(paginator);
    await paginator.goTo({ index });
    await stabilized;
  };

  afterEach(() => {
    if (paginator) {
      try {
        paginator.destroy();
      } catch {
        /* iframe body may already be torn down */
      }
      paginator.remove();
    }
  });

  describe('Initial state', () => {
    it('rejects backwards turns at the start during warm-up and still advances afterwards', async () => {
      paginator = createPaginator(360);
      paginator.open(book);
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: 0 });
      await stabilized;
      await waitForFillComplete(paginator);
      const keys = new Set<string>();
      const native = new NativePageTurn(
        {
          getHostElement: () => document.body,
          getContentRect: () => paginator.getBoundingClientRect(),
          capture: async () => {
            throw new Error('No encoded capture');
          },
          navigate: async (forward) => {
            await (forward ? paginator.next() : paginator.prev());
          },
        },
        {
          renderer: paginator,
          enabled: () => true,
          call: async (command) => {
            if (command.op === 'capture') {
              expect(paginator.getPageTurnKey?.()).toBe(command.key);
              keys.add(command.key!);
            }
            return { ready: true, keys: [...keys] };
          },
        },
      );
      try {
        for (let i = 0; i < 3; i++) {
          const warm = native.prepareCapture('curl');
          expect(await native.turn(false, false)).toBe(false);
          await warm;
        }
        for (let i = 0; i < 3; i++) {
          const before = paginator.getPageTurnKey?.();
          expect(await native.turn(true, false)).toBe(true);
          const after = paginator.getPageTurnKey?.();
          expect(after).not.toBe(before);
          await new Promise((resolve) => setTimeout(resolve, 300));
          expect(paginator.getPageTurnKey?.()).toBe(after);
        }
      } finally {
        native.dispose();
      }
    });

    it('previews an adjacent page without relocating or changing the reading position', async () => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no'));
      await paginator.next();
      await waitForPreviewReady(paginator);
      const position = paginator.containerPosition;
      const key = paginator.getPageTurnKey?.();
      expect(key).toBeTruthy();
      const events: string[] = [];
      paginator.addEventListener('relocate', () => events.push('relocate'));
      paginator.addEventListener('scroll', () => events.push('scroll'));
      const result = await paginator.previewPage?.(false, async () => {
        expect(paginator.containerPosition).not.toBe(position);
        return 'captured';
      });
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(result?.value).toBe('captured');
      expect(result?.key).not.toBe(key);
      expect(paginator.containerPosition).toBe(position);
      expect(paginator.getPageTurnKey?.()).toBe(key);
      expect(events).toEqual([]);
    });

    // The two-sided Page Curl shows the page after next under the leaf (#10040).
    it('previews the page after next without relocating', async () => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no'));
      await paginator.next();
      await waitForPreviewReady(paginator, true);
      await vi.waitUntil(() => paginator.getPageTurnKey!(2) !== null, { timeout: 10000 });
      const position = paginator.containerPosition;
      const expected = paginator.getPageTurnKey!(2);
      const result = await paginator.previewPage!(
        true,
        async () => Math.round((paginator.containerPosition - position) / paginator.size),
        undefined,
        2,
      );
      expect(result).toEqual({ key: expected, value: 2 });
      expect(paginator.containerPosition).toBe(position);
    });

    it('restores a failed preview before allowing the next navigation', async () => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no'));
      await paginator.next();
      await waitForPreviewReady(paginator);
      const position = paginator.containerPosition;
      await expect(
        paginator.previewPage?.(false, async () => {
          throw new Error('snapshot failed');
        }),
      ).rejects.toThrow('snapshot failed');
      expect(paginator.containerPosition).toBe(position);
      await paginator.prev();
      expect(paginator.containerPosition).not.toBe(position);
    });

    it('restores the viewport on contact before an in-flight snapshot finishes', async () => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no'));
      await paginator.next();
      await waitForPreviewReady(paginator);
      const position = paginator.containerPosition;
      const abort = new AbortController();
      const { preview, complete } = await startPausedPreview(paginator, abort.signal);
      try {
        expect(paginator.containerPosition).not.toBe(position);
        abort.abort();
        expect(paginator.containerPosition).toBe(position);
      } finally {
        complete();
        await preview;
      }
      await paginator.prev();
      expect(paginator.containerPosition).not.toBe(position);
    });

    it('unlocks a cancelled preview without waiting for slow snapshot encoding', async () => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no'));
      await paginator.next();
      await waitForPreviewReady(paginator);
      const abort = new AbortController();
      const { preview, complete } = await startPausedPreview(paginator, abort.signal);
      abort.abort();
      const navigation = paginator.prev();
      try {
        const unlockedBeforeEncoding = await Promise.race([
          navigation.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
        ]);
        expect(unlockedBeforeEncoding).toBe(true);
      } finally {
        complete();
        await preview;
        await navigation;
      }
    });

    it('takes a turn asked for as soon as the last one has painted', async () => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no' && s.size > 5000));
      await waitForPreviewReady(paginator, true);
      const fractions: number[] = [];
      paginator.addEventListener('relocate', ((e: CustomEvent) => {
        fractions.push(e.detail.fraction);
      }) as EventListener);
      const first = paginator.next();
      await vi.waitUntil(() => fractions.length === 1);
      await new Promise(requestAnimationFrame);
      await Promise.all([first, paginator.next()]);
      expect(new Set(fractions).size).toBe(2);
    });

    // Scrolled mode had the same 100 ms lock after each turn (#8934).
    it('turns once for each press 33 ms apart in scrolled mode', async () => {
      paginator = createPaginator(400);
      paginator.open(book);
      paginator.setAttribute('flow', 'scrolled');
      const index = book.sections!.findIndex((s) => s.linear !== 'no' && s.size > 15000);
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index });
      await stabilized;
      await waitForFillComplete(paginator);
      const { start, size } = paginator;
      expect(paginator.viewSize / size, 'pages in the section').toBeGreaterThan(6);

      const turns: Promise<void>[] = [];
      for (let i = 0; i < 5; i++) {
        turns.push(paginator.next());
        await new Promise((r) => setTimeout(r, 33));
      }
      await Promise.all(turns);
      expect(paginator.primaryIndex).toBe(index);
      expect(Math.round((paginator.start - start) / size), 'pages turned').toBe(5);
    });

    it.each([
      'before paint',
      'during paint',
    ])('reaches capture readiness after a preview is cancelled %s', async (timing) => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no'));
      await paginator.next();
      await waitForPreviewReady(paginator);
      const previewPage = paginator.previewPage!.bind(paginator);
      const cancelledCapture = vi.fn();
      const previewSpy = vi
        .spyOn(paginator, 'previewPage')
        .mockImplementationOnce((forward, read, signal) => {
          if (timing === 'before paint') return Promise.resolve(null);
          const position = paginator.containerPosition;
          const preview = previewPage(
            forward,
            () => {
              cancelledCapture();
              return read();
            },
            signal,
          );
          expect(paginator.containerPosition).not.toBe(position);
          requestAnimationFrame(() => paginator.render!());
          return preview;
        });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let paused: Awaited<ReturnType<typeof startPausedPreview>> | null = null;
      try {
        paused = await Promise.race([
          startPausedPreview(paginator),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 4000);
          }),
        ]);
        expect(paused, 'cancelled preview must not leave capture readiness pending').not.toBeNull();
        expect(cancelledCapture).not.toHaveBeenCalled();
        expect(previewSpy.mock.calls.length).toBeGreaterThan(1);
        paused!.complete();
        await expect(paused!.preview).resolves.not.toBeNull();
      } finally {
        clearTimeout(timer);
        paused?.complete();
        await paused?.preview;
        previewSpy.mockRestore();
      }
    });

    it('does not overwrite a resize reanchor when the old snapshot completes', async () => {
      await setupAt(book.sections!.findIndex((s) => s.linear !== 'no'));
      await paginator.next();
      await waitForPreviewReady(paginator);
      const { preview, complete } = await startPausedPreview(paginator);
      try {
        paginator.style.width = '600px';
        paginator.render!();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const reanchored = paginator.containerPosition;
        complete();
        await preview;
        expect(paginator.containerPosition).toBe(reanchored);
      } finally {
        complete();
        await preview;
      }
    });
    it('should expose primaryIndex as -1 before any section is loaded', () => {
      paginator = createPaginator();
      paginator.open(book);
      expect(paginator.primaryIndex).toBe(-1);
    });

    it('should have no pages before loading a section', () => {
      paginator = createPaginator();
      paginator.open(book);
      expect(paginator.pages).toBe(0);
    });

    it('should return empty contents before loading', () => {
      paginator = createPaginator();
      paginator.open(book);
      expect(paginator.getContents()).toEqual([]);
    });
  });

  describe('Single section display', () => {
    it('should set primaryIndex after goTo', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      expect(paginator.primaryIndex).toBe(firstLinear);
    });

    it('should have positive page count after loading', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      expect(paginator.pages).toBeGreaterThan(0);
    });

    it('should emit stabilized event after display', async () => {
      paginator = createPaginator();
      paginator.open(book);
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      let stabilizedFired = false;
      paginator.addEventListener('stabilized', () => {
        stabilizedFired = true;
      });
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: firstLinear });
      await stabilized;
      expect(stabilizedFired).toBe(true);
    });

    it('should have at least one entry in getContents after loading', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      const contents = paginator.getContents();
      expect(contents.length).toBeGreaterThanOrEqual(1);
      expect(contents.find((c) => c.index === firstLinear)).toBeDefined();
    });

    it('should have a valid document in getContents entries', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      const contents = paginator.getContents();
      const primary = contents.find((c) => c.index === firstLinear);
      expect(primary).toBeDefined();
      // Iframe documents have a different Document constructor than the
      // test's global scope, so use nodeType check instead of instanceof.
      expect(primary!.doc.nodeType).toBe(Node.DOCUMENT_NODE);
      expect(primary!.doc.body).toBeTruthy();
    });
  });

  describe('Multi-view filling', () => {
    it('should load adjacent sections after display', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      await waitForViews(paginator, 2);
      const contents = paginator.getContents();
      expect(contents.length).toBeGreaterThan(1);
    });

    it('should return contents sorted by section index', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      await waitForViews(paginator, 2);
      const contents = paginator.getContents();
      const indices = contents.map((c) => c.index);
      expect(indices).toEqual([...indices].sort((a, b) => (a ?? 0) - (b ?? 0)));
    });

    it('should include the primary section in getContents', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      await waitForViews(paginator, 2);
      const contents = paginator.getContents();
      const primary = contents.find((c) => c.index === firstLinear);
      expect(primary).toBeDefined();
    });
  });

  describe('Accessibility: off-screen pre-loaded views are hidden from AT', () => {
    const getViewWrappers = (el: Renderer) => {
      const container = el.shadowRoot?.getElementById('container');
      const children = container ? (Array.from(container.children) as HTMLElement[]) : [];
      return children.filter(({ id }) => id !== 'end-page');
    };
    const wrapperContainsIframeForIndex = (wrapper: HTMLElement, doc: Document) =>
      wrapper.querySelector('iframe')?.contentDocument === doc;
    // Visible non-primary views (e.g. the right column in a dual-page spread
    // belonging to a different section than the left column) must stay
    // interactive and exposed to assistive tech. Only views whose bounding
    // rect lies fully outside the visible container area are aria-hidden.
    // See readest/readest#4243 and #4259.
    const isOffScreen = (wrapper: HTMLElement, el: Renderer) => {
      const container = el.shadowRoot?.getElementById('container');
      if (!container) return false;
      const c = container.getBoundingClientRect();
      const w = wrapper.getBoundingClientRect();
      return !(w.right > c.left && w.left < c.right && w.bottom > c.top && w.top < c.bottom);
    };
    /** Sections whose aria-hidden disagrees with what is on screen. */
    const mismatches = (el: Renderer) =>
      el.getContents().flatMap(({ doc, index }) => {
        const wrapper = getViewWrappers(el).find((w) => wrapperContainsIframeForIndex(w, doc))!;
        const hidden = wrapper.getAttribute('aria-hidden') === 'true';
        const offScreen = index !== el.primaryIndex && isOffScreen(wrapper, el);
        return hidden === offScreen ? [] : [`${index}: ${hidden ? 'hidden' : 'exposed'}`];
      });

    it('keeps the primary view interactive and never sets inert', async () => {
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(firstLinear);
      await waitForViews(paginator, 2);
      await waitForFillComplete(paginator);

      const contents = paginator.getContents();
      const primary = contents.find((c) => c.index === paginator.primaryIndex);
      const nonPrimary = contents.filter((c) => c.index !== paginator.primaryIndex);
      expect(primary).toBeDefined();
      expect(nonPrimary.length).toBeGreaterThan(0);

      const wrappers = getViewWrappers(paginator);
      const primaryWrapper = wrappers.find((w) => wrapperContainsIframeForIndex(w, primary!.doc));
      expect(primaryWrapper).toBeDefined();
      expect(primaryWrapper!.hasAttribute('inert')).toBe(false);
      expect(primaryWrapper!.getAttribute('aria-hidden')).not.toBe('true');

      for (const w of wrappers) {
        // No wrapper should ever carry `inert` — it would block link clicks
        // and selection in any visible column.
        expect(w.hasAttribute('inert')).toBe(false);
      }

      for (const np of nonPrimary) {
        const wrapper = wrappers.find((w) => wrapperContainsIframeForIndex(w, np.doc));
        expect(wrapper).toBeDefined();
        if (isOffScreen(wrapper!, paginator)) {
          expect(wrapper!.getAttribute('aria-hidden')).toBe('true');
        } else {
          expect(wrapper!.getAttribute('aria-hidden')).not.toBe('true');
        }
      }
    });

    it('updates aria-hidden when the primary section changes', async () => {
      const linearSections = book
        .sections!.map((s, i) => ({ s, i }))
        .filter(({ s }) => s.linear !== 'no');
      expect(linearSections.length).toBeGreaterThan(1);

      const first = linearSections[0]!.i;
      const second = linearSections[1]!.i;
      await setupAt(first);
      await waitForViews(paginator, 2);
      await waitForFillComplete(paginator);

      await paginator.goTo({ index: second });

      expect(paginator.primaryIndex).toBe(second);

      const contents = paginator.getContents();
      const primary = contents.find((c) => c.index === second);
      const wrappers = getViewWrappers(paginator);
      const primaryWrapper = wrappers.find((w) => wrapperContainsIframeForIndex(w, primary!.doc));
      expect(primaryWrapper).toBeDefined();
      expect(primaryWrapper!.hasAttribute('inert')).toBe(false);
      expect(primaryWrapper!.getAttribute('aria-hidden')).not.toBe('true');

      for (const w of wrappers) {
        expect(w.hasAttribute('inert')).toBe(false);
      }

      const nonPrimary = contents.filter((c) => c.index !== second);
      for (const np of nonPrimary) {
        const wrapper = wrappers.find((w) => wrapperContainsIframeForIndex(w, np.doc));
        expect(wrapper).toBeDefined();
        if (isOffScreen(wrapper!, paginator)) {
          expect(wrapper!.getAttribute('aria-hidden')).toBe('true');
        } else {
          expect(wrapper!.getAttribute('aria-hidden')).not.toBe('true');
        }
      }
    });

    it('updates aria-hidden on a jump to a section that is not loaded', async () => {
      await setupAt(4);
      await waitForFillComplete(paginator);
      const loaded = paginator.getContents().map((c) => c.index!);
      const target = Math.max(...loaded) + 1;

      await paginator.goTo({ index: target });

      expect(paginator.primaryIndex).toBe(target);
      // The neighbor stays loaded, off the page the jump landed on
      expect(paginator.getContents().map((c) => c.index)).toContain(target - 1);
      expect(mismatches(paginator)).toEqual([]);
    });

    it('updates aria-hidden on a jump within a section in scrolled mode', async () => {
      paginator = createPaginator();
      paginator.setAttribute('flow', 'scrolled');
      paginator.open(book);
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: 4, anchor: 1 });
      await stabilized;
      await waitForFillComplete(paginator);
      expect(mismatches(paginator)).toEqual([]);
      const end = paginator.containerPosition;

      await paginator.scrollToAnchor!(0);

      expect(paginator.containerPosition).toBeLessThan(end);
      expect(mismatches(paginator)).toEqual([]);
    });
  });

  describe('Navigation between sections', () => {
    it('should update primaryIndex when navigating to a different section', async () => {
      const linearSections = book
        .sections!.map((s, i) => ({ s, i }))
        .filter(({ s }) => s.linear !== 'no');
      expect(linearSections.length).toBeGreaterThan(1);

      const first = linearSections[0]!.i;
      await setupAt(first);
      expect(paginator.primaryIndex).toBe(first);

      // Second goTo may reuse an already-loaded view (no 'stabilized' event).
      // Just await the goTo promise directly.
      const second = linearSections[1]!.i;
      await paginator.goTo({ index: second });
      await new Promise((r) => setTimeout(r, 200));
      expect(paginator.primaryIndex).toBe(second);
    });

    it('should navigate to a section by fraction anchor', async () => {
      const linearSections = book
        .sections!.map((s, i) => ({ s, i }))
        .filter(({ s }) => s.linear !== 'no' && s.size > 2000);

      const idx = linearSections[0]!.i;
      paginator = createPaginator();
      paginator.open(book);
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: idx, anchor: 0.5 });
      await stabilized;
      expect(paginator.primaryIndex).toBe(idx);
      // When anchored at 0.5 in a multi-page section, page should be
      // roughly in the middle — at least past page 0 when there are
      // enough pages (sections with few columns may legitimately land
      // on page 0 at 50%).
      if (paginator.pages > 2) {
        expect(paginator.page).toBeGreaterThan(0);
      }
      expect(paginator.page).toBeLessThan(paginator.pages);
    });

    it('should navigate to a later section and back', async () => {
      const linearSections = book
        .sections!.map((s, i) => ({ s, i }))
        .filter(({ s }) => s.linear !== 'no');
      expect(linearSections.length).toBeGreaterThan(2);

      const later = linearSections[Math.min(5, linearSections.length - 1)]!.i;
      await setupAt(later);
      expect(paginator.primaryIndex).toBe(later);

      // Navigate back to first — far enough that views won't be reused
      const first = linearSections[0]!.i;
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: first });
      await stabilized;
      expect(paginator.primaryIndex).toBe(first);
    });
  });

  describe('Relocate events', () => {
    it('should emit relocate with fraction data after display', async () => {
      paginator = createPaginator();
      paginator.open(book);
      const relocates: Array<{ index: number; fraction: number; reason: string }> = [];
      paginator.addEventListener('relocate', ((e: CustomEvent) => {
        relocates.push(e.detail);
      }) as EventListener);
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: firstLinear });
      await stabilized;
      // Give time for afterScroll to fire
      await new Promise((r) => setTimeout(r, 500));
      expect(relocates.length).toBeGreaterThan(0);
      const last = relocates[relocates.length - 1]!;
      expect(last.index).toBe(firstLinear);
      expect(typeof last.fraction).toBe('number');
      expect(last.fraction).toBeGreaterThanOrEqual(0);
      expect(last.fraction).toBeLessThanOrEqual(1);
    });

    it('should report fraction=0 when anchored at start of section', async () => {
      paginator = createPaginator();
      paginator.open(book);
      const relocates: Array<{ index: number; fraction: number }> = [];
      paginator.addEventListener('relocate', ((e: CustomEvent) => {
        relocates.push(e.detail);
      }) as EventListener);
      const firstLinear = book.sections!.findIndex((s) => s.linear !== 'no');
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: firstLinear, anchor: 0 });
      await stabilized;
      await new Promise((r) => setTimeout(r, 500));
      const last = relocates[relocates.length - 1]!;
      expect(last.fraction).toBe(0);
    });
  });

  describe('Two-column layout at 800×600', () => {
    // At 800px width, Math.ceil(800/720) = 2 and max-column-count defaults
    // to 2, so the paginator uses a two-column (spread) layout.

    it('should use columnCount=2 at 800px width', async () => {
      const idx = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(idx);
      expect(paginator.columnCount).toBe(2);
    });

    it('should have viewSize >= size for a section with content', async () => {
      const idx = book.sections!.findIndex((s) => s.linear !== 'no' && s.size > 2000);
      await setupAt(idx);
      // viewSize includes padding + content columns
      expect(paginator.viewSize).toBeGreaterThanOrEqual(paginator.size);
    });

    it('should compute pages = ceil(viewSize / size)', async () => {
      const idx = book.sections!.findIndex((s) => s.linear !== 'no' && s.size > 2000);
      await setupAt(idx);
      const expectedPages = Math.ceil(paginator.viewSize / paginator.size);
      expect(paginator.pages).toBe(expectedPages);
    });

    it('should advance fraction by 2 columns per page turn', async () => {
      paginator = createPaginator();
      paginator.open(book);
      // Pick a section large enough to span multiple spreads
      const idx = book.sections!.findIndex((s) => s.linear !== 'no' && s.size > 5000);
      const relocates: Array<{ fraction: number; size: number }> = [];
      paginator.addEventListener('relocate', ((e: CustomEvent) => {
        relocates.push({ fraction: e.detail.fraction, size: e.detail.size });
      }) as EventListener);

      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: idx, anchor: 0 });
      await stabilized;
      await waitForFillComplete(paginator);
      await new Promise((r) => setTimeout(r, 300));

      const fractionAtStart = relocates[relocates.length - 1]?.fraction ?? 0;
      expect(fractionAtStart).toBe(0);

      // Page forward once — should advance by 2 columns worth of content
      await paginator.next();
      await new Promise((r) => setTimeout(r, 500));

      const fractionAfterNext = relocates[relocates.length - 1]!.fraction;
      expect(fractionAfterNext).toBeGreaterThan(fractionAtStart);

      // The fraction step per page should equal columnCount / textPages.
      // With 2 columns, each page turn advances by exactly `size` (detail.size).
      const lastSize = relocates[relocates.length - 1]!.size;
      expect(lastSize).toBeGreaterThan(0);
      expect(lastSize).toBeLessThanOrEqual(1);
      // fraction advanced by approximately `size` (2/textPages)
      const step = fractionAfterNext - fractionAtStart;
      expect(step).toBeCloseTo(lastSize, 1);
    });

    it('should report two header/footer cells for two-column layout', async () => {
      const idx = book.sections!.findIndex((s) => s.linear !== 'no');
      await setupAt(idx);
      // In 2-column layout, the paginator creates 2 header and 2 footer cells
      const header = paginator.shadowRoot?.getElementById('header');
      const footer = paginator.shadowRoot?.getElementById('footer');
      expect(header?.children.length).toBe(2);
      expect(footer?.children.length).toBe(2);
    });
  });

  // readest#8732: turning pages forward kept every section already read
  // loaded, each in its own iframe, for as long as the book stayed open.
  describe('Sections far behind', () => {
    // A section of `n` pages in the given writing mode and direction.
    const makeSection = (n: number, writingMode: string, dir: string) => {
      const side = writingMode === 'horizontal-tb' ? 'height' : 'width';
      const pages = Array.from(
        { length: n },
        (_, i) => `<div style="${side}: calc(var(--available-${side}) * 1px)">page ${i}</div>`,
      ).join('');
      const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" dir="${dir}">
  <head><style>html { writing-mode: ${writingMode}; }</style></head>
  <body>${pages}</body>
</html>`;
      const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
      return { load: () => src, unload: () => {}, size: html.length, linear: 'yes' };
    };
    // Twenty sections of 3 and 4 pages, so some end partway into a spread.
    const makeBook = (writingMode: string, dir: string) =>
      ({
        dir,
        sections: Array.from({ length: 20 }, (_, i) => makeSection(3 + (i % 2), writingMode, dir)),
      }) as unknown as BookDoc;

    // Turns forward until the first section is released, then back to it.
    // `back` is a small swipe toward the start, as scrollBy takes it.
    const turnAwayAndBack = async (from: BookDoc, columns: number, back: [number, number]) => {
      paginator = createPaginator();
      paginator.setAttribute('max-column-count', String(columns));
      paginator.open(from);
      const first = from.sections!.findIndex((s) => s.linear !== 'no');
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index: first, anchor: 0 });
      await stabilized;
      await waitForFillComplete(paginator);
      expect(paginator.columnCount).toBe(columns);

      const loaded = () => paginator.getContents().map((c) => c.index as number);
      const at = () => ({ index: paginator.primaryIndex, page: paginator.page });
      // A turn moves one page within a section, or into the adjacent one
      // at its near end. Two columns, a section can start in the right
      // column, so the spread the primary changes on is its first or second.
      const expectOneTurn = (
        before: ReturnType<typeof at>,
        after: ReturnType<typeof at>,
        dir: number,
      ) => {
        // Still on a page boundary, or later turns land between spreads.
        const pages = paginator.containerPosition / paginator.size;
        expect(Math.abs(pages - Math.round(pages))).toBeLessThan(0.01);
        if (after.index === before.index) {
          expect(after.page).toBe(before.page + dir);
          return;
        }
        expect(after.index).toBe(before.index + dir);
        if (dir > 0) expect(after.page).toBeLessThanOrEqual(columns - 1);
        else expect(after.page).toBeGreaterThanOrEqual(paginator.pages - columns);
      };

      // A swipe is held to a page either side of where the last turn
      // landed: a release must not leave it measured from the old place.
      const swipe = paginator as Renderer & { scrollBy: (dx: number, dy: number) => void };
      const expectDragFollows = () => {
        const position = paginator.containerPosition;
        swipe.scrollBy(...back);
        expect(paginator.containerPosition).toBe(position + back[0] + back[1]);
        swipe.scrollBy(-back[0], -back[1]);
      };

      // A turn can outrun the next section's load onto its blank placeholder.
      // The page relocates once the section renders, at its first page: with
      // two columns that can be the spread before, beside the end of the
      // section before. A turn made on the placeholder meanwhile stays put
      // (foliate-js#202). So turn on once the page has relocated, as a reader
      // turns on once it shows, and turn again when it was held or put back.
      let relocates = 0;
      paginator.addEventListener('relocate', () => relocates++);
      let last = at();
      for (let i = 0; i < 300 && loaded().includes(first); i++) {
        const count = relocates;
        await paginator.next();
        if (paginator.atEnd) break; // book end
        await vi.waitFor(
          () => expect(relocates, 'the page relocates once it renders').toBeGreaterThan(count),
          { timeout: 5000 },
        );
        const now = at();
        if (now.index === last.index && now.page === last.page) continue;
        expectOneTurn(last, now, 1);
        expectDragFollows();
        last = now;
      }
      expect(loaded()).not.toContain(first);

      // readest#8748: the sections released are loaded again ahead of the
      // page, so turning back into one is a page turn, not a navigation, and
      // a swipe on a section's first page still follows the finger.
      const reasons: string[] = [];
      paginator.addEventListener('relocate', (e) => {
        reasons.push((e as CustomEvent<{ reason: string }>).detail.reason);
      });
      for (let i = 0; i < 300 && paginator.primaryIndex > first; i++) {
        await paginator.prev();
        const now = at();
        expectOneTurn(last, now, -1);
        // Nothing is before the book's first page (sample-alice's cover).
        if (!paginator.atStart) {
          // A turn can outrun the load of the section before those loaded,
          // onto their first page, where a swipe has nothing to drag in yet
          // and its release waits for that load (readest#8798). Once it is
          // in, the page is past its pages.
          await vi.waitFor(
            () =>
              expect(
                Math.abs(paginator.containerPosition),
                'the section before is loaded',
              ).toBeGreaterThan(0),
            { timeout: 5000 },
          );
          expectDragFollows();
        }
        last = now;
      }
      expect(paginator.primaryIndex).toBe(first);
      expect(reasons).not.toContain('navigation');
    };

    it.each([2, 1])(
      'releases them and loads them again going back (%i columns)',
      (columns) => turnAwayAndBack(book, columns, [-10, 0]),
      90000,
    );

    it.each([
      ['right-to-left', 'horizontal-tb', 'rtl', 2, [10, 0]],
      ['vertical-rl', 'vertical-rl', 'ltr', 1, [0, -10]],
    ] as const)(
      'releases them and loads them again going back (%s)',
      (_, writingMode, dir, columns, back) =>
        turnAwayAndBack(makeBook(writingMode, dir), columns, [...back]),
      90000,
    );

    // readest#8748: opened partway, the section before the one opened is
    // loaded too, and the first turn back is a page turn onto its last page.
    it.each([
      2, 1,
    ])('turns back from the section a book opened at (%i columns)', async (columns) => {
      paginator = createPaginator();
      paginator.setAttribute('max-column-count', String(columns));
      paginator.open(book);
      const linear = book
        .sections!.map((s, i) => (s.linear !== 'no' ? i : -1))
        .filter((i) => i >= 0);
      const index = linear[Math.floor(linear.length / 2)]!;
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index, anchor: 0 });
      await stabilized;
      await waitForFillComplete(paginator);
      expect(paginator.getContents().map((c) => c.index)).toContain(
        linear[linear.indexOf(index) - 1],
      );
      // The section went in before the page without moving it, not even
      // by a column of a spread
      expect(paginator.primaryIndex).toBe(index);
      expect(paginator.start).toBe(0);
      // A restyle reflows every section, those loaded before it too: the
      // page stays the section's first, on its side of a spread
      for (const size of [17, 19, 21]) {
        paginator.setStyles!(`html, body { font-size: ${size}px !important; }`);
        await new Promise((r) => setTimeout(r, 600));
        expect(paginator.primaryIndex).toBe(index);
        expect(paginator.start).toBe(0);
      }

      const reasons: string[] = [];
      paginator.addEventListener('relocate', (e) => {
        reasons.push((e as CustomEvent<{ reason: string }>).detail.reason);
      });
      const position = paginator.containerPosition;
      await paginator.prev();
      expect(paginator.primaryIndex).toBe(linear[linear.indexOf(index) - 1]);
      expect(paginator.containerPosition).toBe(position - paginator.size);
      expect(reasons).not.toContain('navigation');
    }, 30000);
  });

  describe('Adjacent section lifecycle', () => {
    it('ignores a page turn when the section list is invalidated before navigation resumes', async () => {
      paginator = createPaginator();
      paginator.setAttribute('no-preload', '');
      const sections = [...book.sections!];
      paginator.open({ ...book, sections } as BookDoc);
      const index = sections.findIndex(
        (section, i) =>
          section.linear !== 'no' && sections.slice(i + 1).some((next) => next.linear !== 'no'),
      );
      const stabilized = waitForStabilized(paginator);
      await paginator.goTo({ index, anchor: 1 });
      await stabilized;

      const turn = paginator.next();
      (paginator as Renderer & { sections: BookDoc['sections'] }).sections = [];

      await expect(turn).resolves.toBeUndefined();
    });

    it('ignores a section load when the iframe document is unavailable', async () => {
      let resolveSection!: (src: string) => void;
      const sectionLoaded = new Promise<string>((resolve) => {
        resolveSection = resolve;
      });
      const sections = [
        {
          linear: 'yes',
          load: () => sectionLoaded,
        },
      ];
      paginator = createPaginator();
      paginator.open({ sections } as unknown as BookDoc);

      const descriptor = Object.getOwnPropertyDescriptor(
        HTMLIFrameElement.prototype,
        'contentDocument',
      );
      if (!descriptor) throw new Error('HTMLIFrameElement.contentDocument is unavailable');

      Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', {
        configurable: true,
        get: () => null,
      });

      try {
        const navigation = paginator.goTo({ index: 0 });
        resolveSection('about:blank');

        await expect(
          Promise.race([
            navigation,
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error('navigation timeout')), 1000),
            ),
          ]),
        ).resolves.toBeUndefined();
      } finally {
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', descriptor);
      }
    });
  });
});

describe('FoliateView CFI navigation (browser)', () => {
  let view: FoliateView;

  beforeAll(async () => {
    book = await loadEPUB();
    // Import both view.js (registers foliate-view) and paginator.js
    await import('foliate-js/view.js');
    await import('foliate-js/paginator.js');
  }, 30000);

  const createView = () => {
    const el = document.createElement('foliate-view') as FoliateView;
    Object.assign(el.style, {
      width: '800px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    document.body.appendChild(el);
    return el;
  };

  afterEach(async () => {
    if (view) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      try {
        view.close();
      } catch {
        /* iframe body may already be torn down */
      }
      view.remove();
    }
  });

  it('should navigate to CFI and render Chapter 5', async () => {
    view = createView();
    await view.open(book);

    const cfi = 'epubcfi(/6/16!/4,,/2/2[chapter_466]/4/18/1:70)';
    const { index } = view.resolveCFI(cfi);

    // Wait for the renderer (paginator) to stabilize after goTo
    const stabilized = new Promise<void>((resolve) => {
      view.renderer.addEventListener('stabilized', () => resolve(), { once: true });
    });
    await view.goTo(cfi);
    await stabilized;

    // The primary section should contain "Chapter 5"
    const contents = view.renderer.getContents();
    const primary = contents.find((c) => c.index === index);
    expect(primary).toBeDefined();
    const headings = primary!.doc.querySelectorAll('h1, h2, h3, h4, h5, h6');
    const chapterHeading = Array.from(headings).find((h) => h.textContent?.includes('Chapter 5'));
    expect(chapterHeading).toBeDefined();
    expect(chapterHeading!.textContent).toContain('Chapter 5');
  });

  // A native page turn paints the adjacent page under its cover to capture it,
  // with the header and footer over it (#8068). The preview names that page's
  // location, so they can show it: it must be the location the turn reaches.
  it.each([
    360, 800,
  ])('previews the location a turn then reaches, within and across sections (%ipx)', async (width) => {
    view = createView();
    view.style.width = `${width}px`;
    await view.open(book);
    const start = book.sections!.findIndex((s) => s.linear !== 'no' && s.size > 10000);
    const stabilized = new Promise<void>((resolve) => {
      view.renderer.addEventListener('stabilized', () => resolve(), { once: true });
    });
    await view.goTo(start);
    await stabilized;

    const previewThenTurn = async (forward: boolean) => {
      // The next section has to be loaded beside this one to be previewed.
      await vi.waitUntil(() => view.renderer.getPageTurnKey?.(forward ? 1 : -1), {
        timeout: 5000,
      });
      let previews: unknown[] = [];
      let shift: number | undefined;
      const onPreview = (e: Event) => previews.push((e as CustomEvent).detail);
      view.addEventListener('preview', onPreview);
      // It is refused while sections load (#9434), and a resize can cancel it
      // during its paint frames: try again.
      await vi.waitUntil(
        async () => {
          previews = [];
          const result = await view.renderer.previewPage!(forward, async () => {
            shift = view.renderer.previewShift;
            return 'captured';
          });
          return result !== null;
        },
        { timeout: 10000, interval: 20 },
      );
      view.removeEventListener('preview', onPreview);
      expect(previews).toHaveLength(2);
      expect(previews[1]).toBeNull();
      expect(shift).toBeCloseTo(forward ? view.renderer.size : -view.renderer.size, 0);
      expect(view.renderer.previewShift).toBe(0);
      const preview = previews[0] as Record<string, unknown>;

      const relocates: Record<string, unknown>[] = [];
      const onRelocate = (e: Event) => relocates.push((e as CustomEvent).detail);
      view.addEventListener('relocate', onRelocate);
      await (forward ? view.next() : view.prev());
      await new Promise((resolve) => setTimeout(resolve, 300));
      view.removeEventListener('relocate', onRelocate);
      const relocated = relocates.at(-1)!;
      expect(preview).toMatchObject({
        cfi: relocated['cfi'],
        fraction: relocated['fraction'],
        section: relocated['section'],
        location: relocated['location'],
        time: relocated['time'],
        tocItem: relocated['tocItem'],
        pageItem: relocated['pageItem'],
        page: view.renderer.page,
        pages: view.renderer.pages,
        atEnd: view.renderer.atEnd,
      });
      return (relocated['section'] as { current: number }).current;
    };

    // Within the section both ways, then on into the next one.
    expect(await previewThenTurn(true)).toBe(start);
    expect(await previewThenTurn(false)).toBe(start);
    let section = start;
    for (let turns = 0; section === start; turns++) {
      expect(turns).toBeLessThan(40);
      section = await previewThenTurn(true);
    }
    expect(section).toBeGreaterThan(start);
  }, 30000);
});
