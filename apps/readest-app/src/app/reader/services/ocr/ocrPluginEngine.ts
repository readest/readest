import { getBundledPlugin } from '@/services/plugins/catalog';
import type { PluginPayload } from '@/services/plugins/contract';
import type { OcrPage } from '@/services/plugins/ocr';
import { createPluginRuntime } from '@/services/plugins/runtime';
import type { OcrEngine, OcrImageSource } from './ocrSession';

// Earlier builds saved recognized pages on disk. Keep only the downloaded models.
try {
  void globalThis.caches?.delete('readest-ocr-pages-1').catch(() => {});
} catch {
  // Cache Storage can be unavailable in private browsing.
}

export interface OcrEngineProgress {
  status: string;
  progress: number;
  /** The page being read. */
  pageIndex: number;
}

type OcrPluginEngineOptions = PluginPayload<'recognize'>['options'] & {
  onProgress?: (progress: OcrEngineProgress) => void;
};

export class OcrPluginEngine implements OcrEngine {
  readonly #options: OcrPluginEngineOptions;
  readonly #workerCanvas =
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function' &&
    new OffscreenCanvas(1, 1).getContext('2d') !== null;
  readonly #runtime = createPluginRuntime({
    createWorker: () => {
      const plugin = getBundledPlugin('readest.ocr');
      if (!plugin) throw new Error('OCR plugin is unavailable');
      return plugin.createWorker('recognize');
    },
  });
  #terminated = false;
  #fallback: Promise<OcrEngine> | null = null;
  /** The page the fallback engine reads, one at a time. */
  #fallbackPage = -1;

  constructor(options: OcrPluginEngineOptions) {
    this.#options = options;
  }

  async recognize(
    source: OcrImageSource,
    page: PluginPayload<'recognize'>['page'],
    signal?: AbortSignal,
  ): Promise<OcrPage> {
    signal?.throwIfAborted();
    if (this.#terminated) throw new DOMException('OCR engine closed', 'AbortError');
    // WebKit can expose 2D worker canvases yet read a transferred PDF page
    // as blank. Prepare that page from its original canvas instead.
    const ua = globalThis.navigator?.userAgent ?? '';
    const webkitPdf =
      typeof source !== 'string' && /AppleWebKit\//.test(ua) && !/Chrome\/|Chromium\//.test(ua);
    if (!this.#workerCanvas || webkitPdf) {
      this.#fallback ??= import('@/plugins/ocr/tesseractEngine').then(
        ({ TesseractOcrEngine }) =>
          new TesseractOcrEngine({
            ...this.#options,
            onProgress: (progress) =>
              this.#options.onProgress?.({
                ...progress,
                pageIndex: this.#fallbackPage,
              }),
          }),
      );
      const engine = await this.#fallback;
      signal?.throwIfAborted();
      if (this.#terminated) throw new DOMException('OCR engine closed', 'AbortError');
      this.#fallbackPage = page.pageIndex;
      return engine.recognize(source, page, signal);
    }
    const image = typeof source === 'string' ? source : await createImageBitmap(source);
    // A stalled worker would block every subsequent page. Closing the runtime
    // rejects this request and lets the next page start a fresh worker.
    const watch = () => setTimeout(() => this.#runtime.close(), 120_000);
    let timeout = watch();
    try {
      signal?.throwIfAborted();
      if (this.#terminated) throw new DOMException('OCR engine closed', 'AbortError');
      const { onProgress, ...options } = this.#options;
      return await this.#runtime.call(
        'recognize',
        { image, page, options },
        {
          signal,
          transfer: typeof image === 'string' ? [] : [image],
          onProgress: ({ stage, completed, total }) => {
            clearTimeout(timeout);
            timeout = watch();
            onProgress?.({
              status: stage,
              progress: total ? completed / total : 0,
              pageIndex: page.pageIndex,
            });
          },
        },
      );
    } finally {
      clearTimeout(timeout);
      if (typeof image !== 'string') image.close();
    }
  }

  async terminate(): Promise<void> {
    if (this.#terminated) return;
    this.#terminated = true;
    this.#runtime.close();
    await this.#fallback?.then(
      (engine) => engine.terminate(),
      () => undefined,
    );
  }
}
