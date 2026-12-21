import { hasOcrText, type OcrImagePage, type OcrPage } from '@/services/plugins/ocr';
import type { BookDoc } from '@/libs/document';
import {
  mountOcrTextLayer,
  OCR_TEXT_LAYER_SELECTOR,
  removeOcrTextLayer,
} from '@/app/reader/utils/ocrTextLayer';

const MAX_CACHED_PAGES = 32;

export type OcrImageSource = string | HTMLCanvasElement;

export interface OcrEngine {
  recognize: (source: OcrImageSource, page: OcrImagePage, signal?: AbortSignal) => Promise<OcrPage>;
  terminate: () => Promise<void>;
}

interface OcrSessionOptions {
  comicPages?: OcrPageCache;
  createEngine: () => OcrEngine;
  pageCount?: number;
  renderPdfPage?: BookDoc['getPageThumbnail'];
  onError?: (error: unknown, pageIndex: number) => void;
  onPageRecognized?: (page: OcrPage) => void;
}

export interface OcrProcessOptions {
  priority?: boolean;
}

interface PageImage {
  source: OcrImageSource;
  width: number;
  height: number;
}

interface CachedOcrPage {
  page: OcrPage;
  // A PDF page is stable for this session. Never retain its canvas or frame.
  comic?: PageImage;
}

export type OcrPageCache = Map<number, CachedOcrPage>;

interface PendingOcrPage {
  image: PageImage;
  promise: Promise<OcrPage | null>;
  resolve: (page: OcrPage | null) => void;
}

const sameImage = (a: PageImage, b: PageImage | null) =>
  b && a.source === b.source && a.width === b.width && a.height === b.height;

const hasOcrTextLayer = (doc: Document, pageIndex: number): boolean =>
  doc.querySelector(OCR_TEXT_LAYER_SELECTOR)?.getAttribute('data-readest-ocr-page-index') ===
  String(pageIndex);

const getPageImage = (doc: Document): PageImage | null => {
  const canvas = doc.querySelector<HTMLCanvasElement>('#canvas canvas');
  if (canvas) {
    const layer = doc.querySelector('.textLayer');
    if (layer && (!layer.querySelector('.endOfContent') || /\S/u.test(layer.textContent ?? '')))
      return null;
    const { width, height } = canvas;
    return width && height ? { source: canvas, width, height } : null;
  }

  const image = doc.querySelector('img');
  if (!image) return null;
  const { naturalWidth: width, naturalHeight: height } = image;
  const source = image.currentSrc || image.src;
  return source && width && height ? { source, width, height } : null;
};

export class OcrSession {
  readonly #options: OcrSessionOptions;
  readonly #pages: OcrPageCache;
  readonly #pending = new Map<number, PendingOcrPage>();
  readonly #documents = new Map<number, { doc: Document; detach: () => void }>();
  #terminated = false;
  #engine: OcrEngine | null = null;
  #engineTermination: Promise<void> = Promise.resolve();
  #active?: { pageIndex: number; controller: AbortController };
  #enabled = false;
  #currentPageIndex: number | null = null;

  constructor(options: OcrSessionOptions) {
    this.#options = options;
    this.#pages = options.comicPages ?? new Map();
  }

  async processDocument(
    doc: Document,
    pageIndex: number,
    { priority = false }: OcrProcessOptions = {},
  ): Promise<OcrPage | null> {
    if (this.#terminated) return null;
    this.#registerDocument(doc, pageIndex);
    if (priority) {
      this.#currentPageIndex = pageIndex;
      for (const index of this.#pending.keys()) {
        if (Math.abs(index - pageIndex) > 2) this.#cancel(index);
      }
    }

    const image = this.#enabled && getPageImage(doc);
    if (!image) {
      this.#cancel(pageIndex);
      removeOcrTextLayer(doc);
      return null;
    }

    const cachedPage = this.#pages.get(pageIndex);
    if (cachedPage) {
      if (
        cachedPage.comic ? sameImage(cachedPage.comic, image) : typeof image.source !== 'string'
      ) {
        this.#cachePage(pageIndex, cachedPage);
        if (!hasOcrTextLayer(doc, pageIndex)) {
          mountOcrTextLayer(doc, cachedPage.page, cachedPage.comic);
        }
        if (priority) this.#options.onPageRecognized?.(cachedPage.page);
        return cachedPage.page;
      }
      this.#pages.delete(pageIndex);
    }

    // Reuse the reader's loaded pages, with at most two neighbours on either side.
    if (this.#currentPageIndex !== null && Math.abs(pageIndex - this.#currentPageIndex) > 2) {
      return null;
    }
    let task = this.#pending.get(pageIndex);
    if (!task || !sameImage(task.image, image)) {
      this.#cancel(pageIndex);
      removeOcrTextLayer(doc);
      let finish!: PendingOcrPage['resolve'];
      const promise = new Promise<OcrPage | null>((resolve) => {
        finish = resolve;
      });
      task = { image, promise, resolve: finish };
      this.#pending.set(pageIndex, task);
    }
    if (priority && this.#active?.pageIndex !== pageIndex) this.#active?.controller.abort();
    void this.#drain();
    return task.promise;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (this.#terminated || this.#enabled === enabled) return;
    this.#enabled = enabled;
    if (!enabled) return this.#stop();
    await Promise.all(
      [...this.#documents].map(([index, { doc }]) =>
        this.processDocument(doc, index, { priority: index === this.#currentPageIndex }),
      ),
    );
  }

  terminate(): Promise<void> {
    this.#terminated = true;
    if (!this.#options.comicPages) this.#pages.clear();
    const stopped = this.#stop();
    for (const { detach } of this.#documents.values()) detach();
    this.#documents.clear();
    return stopped;
  }

  #registerDocument(doc: Document, pageIndex: number): void {
    const previous = this.#documents.get(pageIndex);
    if (previous?.doc === doc) return;
    previous?.detach();
    const cached = this.#pages.get(pageIndex);
    if (
      cached &&
      !cached.comic &&
      (cached.page.incomplete || !cached.page.blocks.some(hasOcrText))
    ) {
      this.#pages.delete(pageIndex);
    }
    const view = doc.defaultView;
    const hide = () => {
      this.#documents.delete(pageIndex);
      this.#cancel(pageIndex);
    };
    view?.addEventListener('pagehide', hide, { once: true });
    this.#documents.set(pageIndex, {
      doc,
      detach: () => view?.removeEventListener('pagehide', hide),
    });
  }

  async #readImage(image: PageImage, pageIndex: number, signal: AbortSignal) {
    const { source, width, height } = image;
    // Below 600 px even the recognizer's 3x enlargement cannot reach 1800 px.
    // Render the scan again from the PDF, without changing the visible page.
    const scan =
      typeof source !== 'string' && Math.max(width, height) < 600
        ? await this.#options.renderPdfPage?.(pageIndex, 1600).catch(() => null)
        : null;
    signal.throwIfAborted();
    const url = scan && URL.createObjectURL(scan);
    try {
      this.#engine ??= this.#options.createEngine();
      return await this.#engine.recognize(url || source, { pageIndex, width, height }, signal);
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  #cancel(pageIndex: number): void {
    const task = this.#pending.get(pageIndex);
    if (!task) return;
    this.#pending.delete(pageIndex);
    if (this.#active?.pageIndex === pageIndex) this.#active.controller.abort();
    task.resolve(null);
  }

  // The pending map is also the queue. A preempted neighbour stays in it, but
  // replaced, hidden and cancelled pages leave it immediately.
  async #drain(): Promise<void> {
    if (this.#active) return;
    while (this.#pending.size) {
      const indices = [...this.#pending.keys()];
      const current = this.#currentPageIndex;
      if (current !== null) {
        indices.sort((a, b) => Math.abs(a - current) - Math.abs(b - current) || b - a);
      }
      const pageIndex = indices[0]!;
      const task = this.#pending.get(pageIndex)!;
      const controller = new AbortController();
      this.#active = { pageIndex, controller };
      const { signal } = controller;
      const currentDocument = () => {
        const doc = this.#documents.get(pageIndex)?.doc;
        return !signal.aborted && doc && sameImage(task.image, getPageImage(doc)) ? doc : null;
      };
      let page: OcrPage | null = null;
      try {
        await this.#engineTermination;
        if (!currentDocument()) continue;
        page = await this.#readImage(task.image, pageIndex, signal);
        const doc = currentDocument();
        if (!doc) continue;
        const comic = typeof task.image.source === 'string' ? task.image : undefined;
        this.#cachePage(pageIndex, { comic, page });
        mountOcrTextLayer(doc, page, comic);
        this.#options.onPageRecognized?.(page);
      } catch (error) {
        if (currentDocument()) this.#options.onError?.(error, pageIndex);
      } finally {
        this.#active = undefined;
        if (!signal.aborted) {
          this.#pending.delete(pageIndex);
          task.resolve(page);
        }
      }
    }
    // When the whole book fits in the cache, revisits need only the text.
    if (this.#pages.size === this.#options.pageCount) void this.#releaseEngine();
  }

  #cachePage(pageIndex: number, page: CachedOcrPage): void {
    this.#pages.delete(pageIndex);
    this.#pages.set(pageIndex, page);
    if (this.#pages.size > MAX_CACHED_PAGES) {
      this.#pages.delete(this.#pages.keys().next().value!);
    }
  }

  #stop(): Promise<void> {
    for (const { doc } of this.#documents.values()) removeOcrTextLayer(doc);
    for (const index of this.#pending.keys()) this.#cancel(index);
    // The next engine reads again what this one could only read in part.
    for (const [pageIndex, { page }] of this.#pages)
      if (page.incomplete) this.#pages.delete(pageIndex);
    return this.#releaseEngine();
  }

  #releaseEngine(): Promise<void> {
    const engine = this.#engine;
    if (engine) {
      this.#engine = null;
      this.#engineTermination = this.#engineTermination
        .then(() => engine.terminate())
        .catch((error) => console.warn('Failed to release OCR engine', error));
    }
    return this.#engineTermination;
  }
}
