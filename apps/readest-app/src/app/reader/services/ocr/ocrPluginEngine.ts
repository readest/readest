import { getBundledPlugin } from '@/services/plugins/catalog';
import type { PluginPayload } from '@/services/plugins/contract';
import type { OcrPage } from '@/services/plugins/ocr';
import { createPluginRuntime } from '@/services/plugins/runtime';
import { readPdfScan } from '@/plugins/ocr/canvas';
import { readerFor } from '@/plugins/ocr/lineReaders';
import { isWebKit } from '@/utils/ua';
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
  readonly #runtime?: ReturnType<typeof createPluginRuntime>;
  #terminated = false;
  #fallback?: OcrEngine;
  /** The page the fallback engine reads, one at a time. */
  #fallbackPage = -1;

  constructor(options: OcrPluginEngineOptions) {
    this.#options = options;
    // Keep one engine when a PDF moves between a canvas and a thumbnail.
    // In WebKit only the line readers need a worker: a failed WASM startup
    // otherwise disables their runtime for the lifetime of the window.
    if (
      isWebKit() &&
      !options.mangaMode &&
      !readerFor(options.textLanguage, ...(options.languages ?? []))
    )
      return;
    if (
      typeof OffscreenCanvas === 'undefined' ||
      typeof createImageBitmap !== 'function' ||
      !new OffscreenCanvas(1, 1).getContext('2d')
    )
      return;
    this.#runtime = createPluginRuntime({
      createWorker: () => {
        const plugin = getBundledPlugin('readest.ocr');
        if (!plugin) throw new Error('OCR plugin is unavailable');
        return plugin.createWorker('recognize');
      },
    });
  }

  async recognize(
    source: OcrImageSource,
    page: PluginPayload<'recognize'>['page'],
    signal?: AbortSignal,
  ): Promise<OcrPage> {
    signal?.throwIfAborted();
    if (this.#terminated) throw new DOMException('OCR engine closed', 'AbortError');
    const runtime = this.#runtime;
    if (!runtime) {
      if (!this.#fallback) {
        const { TesseractOcrEngine } = await import('@/plugins/ocr/tesseractEngine');
        signal?.throwIfAborted();
        if (this.#terminated) throw new DOMException('OCR engine closed', 'AbortError');
        this.#fallback ??= new TesseractOcrEngine({
          ...this.#options,
          onProgress: (progress) =>
            this.#options.onProgress?.({ ...progress, pageIndex: this.#fallbackPage }),
        });
      }
      this.#fallbackPage = page.pageIndex;
      return this.#fallback.recognize(source, page, signal);
    }
    const image =
      typeof source === 'string'
        ? source
        : isWebKit()
          ? readPdfScan(source)
          : await createImageBitmap(source);
    // A stalled worker would block every subsequent page. Closing the runtime
    // rejects this request and lets the next page start a fresh worker.
    const watch = () => setTimeout(() => runtime.close(), 120_000);
    let timeout = watch();
    try {
      signal?.throwIfAborted();
      if (this.#terminated) throw new DOMException('OCR engine closed', 'AbortError');
      const { onProgress, ...options } = this.#options;
      return await runtime.call(
        'recognize',
        { image, page, options },
        {
          signal,
          transfer: typeof image === 'string' ? [] : ['data' in image ? image.data.buffer : image],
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
      if (typeof image !== 'string' && 'close' in image) image.close();
    }
  }

  async terminate(): Promise<void> {
    if (this.#terminated) return;
    this.#terminated = true;
    this.#runtime?.close();
    await this.#fallback?.terminate();
  }
}
