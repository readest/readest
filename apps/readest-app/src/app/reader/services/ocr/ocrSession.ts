import type { OcrPage } from '@/services/plugins/ocr';
import type { BookDoc } from '@/libs/document';
import {
  mountOcrTextLayer,
  OCR_TEXT_LAYER_SELECTOR,
  removeOcrTextLayer,
} from '@/app/reader/utils/ocrTextLayer';

const MAX_CACHED_PAGES = 32;

interface OcrImagePage {
  pageIndex: number;
  width: number;
  height: number;
}

export type OcrImageSource = string | HTMLCanvasElement;

export interface OcrEngine {
  recognize: (source: OcrImageSource, page: OcrImagePage, signal?: AbortSignal) => Promise<OcrPage>;
  terminate: () => Promise<void>;
}

interface OcrSessionOptions {
  createEngine: () => OcrEngine;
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

interface PageImageIdentity {
  document: Document | undefined;
  image: PageImage;
}

interface CachedOcrPage extends PageImageIdentity {
  page: OcrPage;
}

interface PendingOcrPage extends PageImageIdentity {
  promise: Promise<OcrPage | null>;
  task: OcrQueueTask;
}

interface OcrQueueTask {
  pageIndex: number;
  controller: AbortController;
  run: () => Promise<OcrPage | null>;
  resolve: (page: OcrPage | null) => void;
  reject: (error: unknown) => void;
}

const isSamePageImage = (
  left: PageImageIdentity,
  document: Document,
  image: PageImage,
): boolean => {
  if (typeof left.image.source !== 'string' || typeof image.source !== 'string') {
    return (
      left.document === document &&
      left.image.source === image.source &&
      left.image.width === image.width &&
      left.image.height === image.height
    );
  }
  return (
    left.image.source === image.source &&
    left.image.width === image.width &&
    left.image.height === image.height
  );
};

const isSamePdfPage = (left: PageImageIdentity, document: Document, image: PageImage): boolean =>
  left.document === document &&
  typeof left.image.source !== 'string' &&
  typeof image.source !== 'string';

const hasOcrTextLayer = (doc: Document, pageIndex: number): boolean =>
  doc.querySelector(OCR_TEXT_LAYER_SELECTOR)?.getAttribute('data-readest-ocr-page-index') ===
  String(pageIndex);

const getPageImage = (doc: Document): PageImage | null => {
  const canvas = doc.querySelector<HTMLCanvasElement>('#canvas canvas');
  if (canvas) {
    if (/\S/u.test(doc.querySelector('.textLayer')?.textContent ?? '')) return null;
    if (!Number.isFinite(canvas.width) || canvas.width <= 0) return null;
    if (!Number.isFinite(canvas.height) || canvas.height <= 0) return null;
    return { source: canvas, width: canvas.width, height: canvas.height };
  }

  const image = doc.querySelector('img');
  if (image) {
    const source = image.currentSrc || image.src;
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!source || !Number.isFinite(width) || width <= 0) return null;
    if (!Number.isFinite(height) || height <= 0) return null;
    return { source, width, height };
  }

  return null;
};

export class OcrSession {
  readonly #createEngine: () => OcrEngine;
  readonly #renderPdfPage?: BookDoc['getPageThumbnail'];
  readonly #onError?: (error: unknown, pageIndex: number) => void;
  readonly #onPageRecognized?: (page: OcrPage) => void;
  readonly #pages = new Map<number, CachedOcrPage>();
  readonly #pending = new Map<number, PendingOcrPage>();
  readonly #documents = new Map<number, Document>();
  // Removes the session's page listeners once it ends.
  readonly #releaseListeners = new Set<() => void>();
  #engine: OcrEngine | null = null;
  #engineTermination: Promise<void> = Promise.resolve();
  #queue: OcrQueueTask[] = [];
  #runningTask: OcrQueueTask | null = null;
  #drainingQueue = false;
  #generation = 0;
  #enabled = false;
  #terminated = false;
  #currentPageIndex: number | null = null;

  constructor({ createEngine, renderPdfPage, onError, onPageRecognized }: OcrSessionOptions) {
    this.#createEngine = createEngine;
    this.#renderPdfPage = renderPdfPage;
    this.#onError = onError;
    this.#onPageRecognized = onPageRecognized;
  }

  async processDocument(
    doc: Document,
    pageIndex: number,
    { priority = false }: OcrProcessOptions = {},
  ): Promise<OcrPage | null> {
    this.#registerDocument(doc, pageIndex);
    if (priority) {
      this.#currentPageIndex = pageIndex;
      for (const [index, pending] of this.#pending) {
        if (Math.abs(index - pageIndex) <= 2) continue;
        this.#pending.delete(index);
        this.#cancelQueuedTask(pending.task);
      }
      this.#sortQueue();
    }
    if (this.#terminated || !this.#enabled) {
      removeOcrTextLayer(doc);
      return null;
    }

    const image = getPageImage(doc);
    if (!image) {
      removeOcrTextLayer(doc);
      return null;
    }

    const cachedPage = this.#pages.get(pageIndex);
    if (cachedPage) {
      if (isSamePageImage(cachedPage, doc, image)) {
        cachedPage.document = doc;
        this.#cachePage(pageIndex, cachedPage);
        if (!hasOcrTextLayer(doc, pageIndex)) mountOcrTextLayer(doc, cachedPage.page);
        if (priority) this.#onPageRecognized?.(cachedPage.page);
        return cachedPage.page;
      }
      if (isSamePdfPage(cachedPage, doc, image)) {
        // A zoomed page keeps its text, placed relative to the page's size.
        this.#cachePage(pageIndex, {
          document: doc,
          image,
          page: cachedPage.page,
        });
        mountOcrTextLayer(doc, cachedPage.page);
        if (priority) this.#onPageRecognized?.(cachedPage.page);
        return cachedPage.page;
      }
      this.#pages.delete(pageIndex);
    }

    // Reuse the reader's loaded pages, with at most two neighbours on either side.
    if (this.#currentPageIndex !== null && Math.abs(pageIndex - this.#currentPageIndex) > 2) {
      return null;
    }
    const generation = this.#generation;
    const pendingPage = this.#pending.get(pageIndex);
    let recognition: Promise<OcrPage | null>;
    let ownsRecognition = false;
    if (pendingPage && isSamePageImage(pendingPage, doc, image)) {
      if (priority) this.#promoteTask(pendingPage.task);
      recognition = pendingPage.promise;
    } else {
      removeOcrTextLayer(doc);
      if (pendingPage) {
        this.#pending.delete(pageIndex);
        this.#cancelQueuedTask(pendingPage.task);
      }
      ownsRecognition = true;
      recognition = this.#recognize(doc, image, pageIndex, generation, priority);
    }

    let page: OcrPage | null;
    try {
      page = await recognition;
    } catch (error) {
      const currentDocument = this.#documents.get(pageIndex);
      const currentImage = currentDocument && getPageImage(currentDocument);
      if (
        ownsRecognition &&
        this.#enabled &&
        generation === this.#generation &&
        currentDocument &&
        currentImage &&
        isSamePageImage({ document: doc, image }, currentDocument, currentImage)
      ) {
        this.#onError?.(error, pageIndex);
      }
      return null;
    }
    if (!page || !this.#enabled || generation !== this.#generation) return page;
    if (this.#documents.get(pageIndex) !== doc) return page;
    const currentImage = getPageImage(doc);
    if (!currentImage || !isSamePageImage({ document: doc, image }, doc, currentImage)) return page;

    if (!hasOcrTextLayer(doc, pageIndex)) mountOcrTextLayer(doc, page);
    return page;
  }

  setEnabled(enabled: boolean): Promise<void> {
    if (this.#terminated || this.#enabled === enabled) return Promise.resolve();
    this.#enabled = enabled;
    this.#generation += 1;

    if (enabled) {
      return Promise.all(
        [...this.#documents.entries()].map(([pageIndex, doc]) =>
          this.processDocument(doc, pageIndex),
        ),
      ).then(() => undefined);
    }

    for (const doc of this.#documents.values()) removeOcrTextLayer(doc);
    this.#pending.clear();
    this.#cancelQueuedTasks();
    return this.#terminateEngine();
  }

  async terminate(): Promise<void> {
    if (this.#terminated) return;
    this.#terminated = true;
    this.#enabled = false;
    this.#generation += 1;
    for (const release of this.#releaseListeners) release();
    for (const doc of this.#documents.values()) removeOcrTextLayer(doc);
    this.#documents.clear();
    this.#pages.clear();
    this.#pending.clear();
    this.#cancelQueuedTasks();
    await this.#terminateEngine();
  }

  #registerDocument(doc: Document, pageIndex: number): void {
    if (this.#terminated) return;
    if (this.#documents.get(pageIndex) === doc) {
      this.#documents.delete(pageIndex);
      this.#documents.set(pageIndex, doc);
      return;
    }
    this.#documents.set(pageIndex, doc);
    const view = doc.defaultView;
    if (!view) return;
    const release = () => {
      view.removeEventListener('pagehide', onPageHide);
      this.#releaseListeners.delete(release);
    };
    const onPageHide = () => {
      release();
      if (this.#documents.get(pageIndex) === doc) {
        this.#documents.delete(pageIndex);
        const pendingPage = this.#pending.get(pageIndex);
        if (pendingPage) {
          this.#pending.delete(pageIndex);
          this.#cancelQueuedTask(pendingPage.task);
        }
      }
      const cachedPage = this.#pages.get(pageIndex);
      if (cachedPage?.document === doc) {
        if (typeof cachedPage.image.source === 'string') cachedPage.document = undefined;
        else this.#pages.delete(pageIndex);
      }
    };
    view.addEventListener('pagehide', onPageHide);
    this.#releaseListeners.add(release);
  }

  async #readImage(image: PageImage, pageIndex: number, signal: AbortSignal) {
    const { source, width, height } = image;
    // Below 600 px even the recognizer's 3x enlargement cannot reach 1800 px.
    // Render the scan again from the PDF, without changing the visible page.
    const scan =
      typeof source !== 'string' && Math.max(width, height) < 600
        ? await this.#renderPdfPage?.(pageIndex, 1600).catch(() => null)
        : null;
    signal.throwIfAborted();
    const url = scan && URL.createObjectURL(scan);
    try {
      return await this.#getEngine().recognize(url || source, { pageIndex, width, height }, signal);
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  #recognize(
    document: Document,
    image: PageImage,
    pageIndex: number,
    generation: number,
    priority: boolean,
  ): Promise<OcrPage | null> {
    let resolveRecognition!: (page: OcrPage | null) => void;
    let rejectRecognition!: (error: unknown) => void;
    const recognition = new Promise<OcrPage | null>((resolve, reject) => {
      resolveRecognition = resolve;
      rejectRecognition = reject;
    });
    const task: OcrQueueTask = {
      pageIndex,
      controller: new AbortController(),
      run: async () => {
        if (this.#terminated || !this.#enabled || generation !== this.#generation) return null;
        await this.#engineTermination;
        if (this.#terminated || !this.#enabled || generation !== this.#generation) return null;
        if (this.#pending.get(pageIndex)?.task !== task) return null;
        const page = await this.#readImage(image, pageIndex, task.controller.signal);
        task.controller.signal.throwIfAborted();
        if (this.#terminated || !this.#enabled || generation !== this.#generation) return null;
        const currentDocument = this.#documents.get(pageIndex);
        const currentImage = currentDocument && getPageImage(currentDocument);
        if (
          !currentDocument ||
          !currentImage ||
          !isSamePageImage({ document, image }, currentDocument, currentImage)
        ) {
          return page;
        }
        this.#cachePage(pageIndex, {
          document: currentDocument,
          image: currentImage,
          page,
        });
        this.#onPageRecognized?.(page);
        return page;
      },
      resolve: resolveRecognition,
      reject: rejectRecognition,
    };
    const pendingPage = { document, image, promise: recognition, task };
    this.#pending.set(pageIndex, pendingPage);
    if (priority) this.#queue.unshift(task);
    else this.#queue.push(task);
    this.#sortQueue();
    if (priority) this.#promoteTask(task);
    void this.#drainQueue();
    void recognition.then(
      () => {
        if (this.#pending.get(pageIndex) === pendingPage) this.#pending.delete(pageIndex);
      },
      () => {
        if (this.#pending.get(pageIndex) === pendingPage) this.#pending.delete(pageIndex);
      },
    );
    return recognition;
  }

  #cachePage(pageIndex: number, page: CachedOcrPage): void {
    this.#pages.delete(pageIndex);
    this.#pages.set(pageIndex, page);
    if (this.#pages.size > MAX_CACHED_PAGES) {
      this.#pages.delete(this.#pages.keys().next().value!);
    }
  }

  #promoteTask(task: OcrQueueTask): void {
    if (this.#runningTask === task) return;
    this.#runningTask?.controller.abort();
    const index = this.#queue.indexOf(task);
    if (index <= 0) return;
    this.#queue.splice(index, 1);
    this.#queue.unshift(task);
  }

  #sortQueue(): void {
    const current = this.#currentPageIndex;
    if (current === null) return;
    this.#queue.sort(
      (a, b) =>
        Math.abs(a.pageIndex - current) - Math.abs(b.pageIndex - current) ||
        b.pageIndex - a.pageIndex,
    );
  }

  #cancelQueuedTask(task: OcrQueueTask): void {
    if (this.#runningTask === task) {
      task.controller.abort();
      return;
    }
    const index = this.#queue.indexOf(task);
    if (index < 0) return;
    this.#queue.splice(index, 1);
    task.resolve(null);
  }

  async #drainQueue(): Promise<void> {
    if (this.#drainingQueue) return;
    this.#drainingQueue = true;
    try {
      while (this.#queue.length > 0) {
        const task = this.#queue.shift()!;
        this.#runningTask = task;
        try {
          task.resolve(await task.run());
        } catch (error) {
          if (!task.controller.signal.aborted) task.reject(error);
          else if (this.#pending.get(task.pageIndex)?.task === task) {
            // Resume nearby work after the current page, keeping the loaded models.
            task.controller = new AbortController();
            this.#queue.push(task);
            this.#sortQueue();
          } else task.resolve(null);
        } finally {
          this.#runningTask = null;
        }
      }
    } finally {
      this.#drainingQueue = false;
    }
  }

  #cancelQueuedTasks(): void {
    this.#runningTask?.controller.abort();
    const queuedTasks = this.#queue;
    this.#queue = [];
    for (const task of queuedTasks) task.resolve(null);
  }

  #getEngine(): OcrEngine {
    this.#engine ??= this.#createEngine();
    return this.#engine;
  }

  #terminateEngine(): Promise<void> {
    const engine = this.#engine;
    this.#engine = null;
    // The next engine reads again what this one could only read in part.
    for (const [pageIndex, { page }] of this.#pages)
      if (page.incomplete) this.#pages.delete(pageIndex);
    if (!engine) return this.#engineTermination;
    const termination = this.#engineTermination.then(async () => {
      try {
        await engine.terminate();
      } catch (error) {
        console.warn('Failed to release OCR engine', error);
      }
    });
    this.#engineTermination = termination;
    return termination;
  }
}
