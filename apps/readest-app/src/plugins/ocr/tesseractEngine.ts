import { createWorker, OEM, PSM } from 'tesseract.js';
import type {
  ImageLike,
  Lang as TesseractLang,
  OutputFormats,
  RecognizeOptions,
  Worker as TessWorker,
  WorkerOptions,
  WorkerParams,
} from 'tesseract.js';

import { ComicTextDetector, comicScale, type ComicTextBlock } from './comicTextDetector';
import { LazyModel } from './lazyModel';
import { loadModelAsset } from './modelAssets';
import {
  drawMangaTextCrop,
  makeMangaTextCrops,
  readCanvasRgba,
  type MangaTextCrop,
} from './mangaTextCrop';
import type { MangaRecognition } from './paddleLines';
import { PaddleRecognizer, readerFor, type LineReader } from './paddleRecognizer';
import {
  getOcrLineSeparator,
  hasOcrText,
  type OcrImagePage,
  type OcrPage,
  type OcrTextBlock,
} from '@/services/plugins/ocr';
import { adaptTesseractPage, type TesseractPageData } from './tesseractAdapter';
import { getTesseractLanguageAsset } from './tesseractLanguageAssets';
import { createOcrCanvas, isOcrCanvas, type OcrCanvas } from './canvas';
import { yieldToCancellation } from './yieldToCancellation';

const DEFAULT_LANGUAGES = ['eng'] as const;
const WORKER_PATH = '/vendor/tesseract/dist/worker.min.js';
const CORE_PATH = '/vendor/tesseract/core';
const MINIMUM_OCR_LONG_EDGE = 1800;
const MAXIMUM_OCR_SCALE = 3;
const MAXIMUM_OCR_PIXELS = 3_000_000;
const MINIMUM_LINE_CONFIDENCE = 35;
// Languages written from the right, by their ISO 639-1 or Tesseract code.
const RIGHT_TO_LEFT = new Set(
  'ar ara fa fas per he heb iw ur urd yi yid ps pus sd snd dv div ug uig syr'.split(' '),
);

const isRightToLeft = (...languages: Array<string | undefined>): boolean => {
  const language = languages.find(Boolean);
  return RIGHT_TO_LEFT.has(language?.trim().replaceAll('_', '-').toLowerCase().split('-')[0] ?? '');
};

// A comic archive can contain scans of printed books. Ignore short captions
// when looking for columns or long rows of print across a wide folio.
const scanLayout = (blocks: readonly ComicTextBlock[], { width, height }: OcrImagePage) => {
  const rows = blocks
    .filter(({ vertical, box }) => !vertical && box.yMax - box.yMin > height / 2)
    .flatMap(({ lines }) => lines);
  if (width > 3 * height && rows.filter(({ box }) => box.xMax - box.xMin > width / 2).length >= 3)
    return 'folio';
  // Ignore the gutter and any offset in the margins of a bound book.
  if (rows.length < 12) return 'comic';
  const start = Math.min(...rows.map(({ box }) => box.xMin));
  const end = Math.max(...rows.map(({ box }) => box.xMax));
  const third = (end - start) / 3;
  const centers = rows.map(({ box }) => (box.xMin + box.xMax) / 2);
  const left = centers.filter((x) => x < start + third).length;
  const right = centers.filter((x) => x > end - third).length;
  return Math.min(left, right) >= Math.max(6, rows.length / 4) ? 'columns' : 'comic';
};

// Adjacent recognition crops include padding. Split the overlap so a tap on
// one line can't select the next. Vertical columns run from right to left.
const lineBoxes = ({ lines, vertical }: ComicTextBlock) => {
  const boxes = lines.map(({ box }) => ({ ...box }));
  const low = vertical ? 'xMin' : 'yMin';
  const high = vertical ? 'xMax' : 'yMax';
  for (let i = 1; i < boxes.length; i++) {
    const a = boxes[vertical ? i : i - 1]!;
    const b = boxes[vertical ? i - 1 : i]!;
    if (a.xMin >= b.xMax || b.xMin >= a.xMax || a.yMin >= b.yMax || b.yMin >= a.yMax) continue;
    if (a[low] < b[low] && a[high] < b[high]) a[high] = b[low] = (a[high] + b[low]) / 2;
  }
  return boxes;
};

const CLEAR_TEXT = 70;
const clearBlock = ({ confidence = 0 }: OcrTextBlock) => confidence >= CLEAR_TEXT;
const faint = (blocks: readonly OcrTextBlock[]) =>
  !blocks.some(hasOcrText) ||
  blocks.reduce((sum, b) => sum + (b.confidence ?? 0), 0) < CLEAR_TEXT * blocks.length;
const ambiguousCaption = ({ confidence = 0, writingMode, lines }: OcrTextBlock) =>
  confidence < 90 || (writingMode === 'horizontal-tb' && (lines?.length ?? 0) > 1);

// Enlarging artwork with no detected lines can turn stray marks into text.
const needsEnlargement = (blocks: readonly OcrTextBlock[]) => {
  const min = blocks.length === 1 && (blocks[0]?.lines?.length ?? 0) <= 2 ? 90 : 97;
  return blocks.some((b) => b.text.length < 2 || (b.confidence ?? 0) < min);
};

const scaleImageDimension = (value: number, scale: number): number =>
  Math.max(1, scale < 1 ? Math.floor(value * scale) : Math.round(value * scale));

export interface OcrEngineProgress {
  status: string;
  progress: number;
}

export interface TesseractOcrEngineOptions {
  languages?: readonly string[];
  mangaMode?: boolean;
  textLanguage?: string;
  onProgress?: (progress: OcrEngineProgress) => void;
}

interface PreparedMangaImage {
  image: OcrCanvas;
  page: OcrImagePage;
}

interface LoadedMangaImage {
  image: CanvasImageSource;
  width: number;
  height: number;
}

export type MangaTextDetector = Pick<ComicTextDetector, 'detect' | 'terminate'>;

export type MangaRecognizer = Pick<PaddleRecognizer, 'prepare' | 'recognize' | 'terminate'>;

export type MangaTextDetectorFactory = (
  onDownloadProgress?: (progress: number) => void,
) => MangaTextDetector;

export type MangaRecognizerFactory = (
  onDownloadProgress?: (progress: number) => void,
  reader?: LineReader,
) => MangaRecognizer;

export type MangaImageLoader = (source: string) => Promise<LoadedMangaImage>;

type TesseractData = TesseractPageData & { text?: string; confidence?: number };

export interface TesseractWorker {
  setParameters: (parameters: Partial<WorkerParams>) => Promise<unknown>;
  recognize: (
    image: ImageLike,
    options?: Partial<RecognizeOptions>,
    output?: Partial<OutputFormats>,
  ) => Promise<{ data: TesseractData }>;
  terminate: () => Promise<unknown>;
}

export type TesseractWorkerFactory = (
  languages: TesseractLang[],
  oem: OEM,
  options: Partial<WorkerOptions>,
) => Promise<TesseractWorker>;

export type TesseractLanguageAssetLoader = typeof loadModelAsset;

const getMangaFontSize = (block: ComicTextBlock): number | undefined => {
  let vectorX = 0;
  let vectorY = 0;
  let lineCount = 0;
  for (const { polygon } of block.lines) {
    const [topLeft, topRight, bottomRight, bottomLeft] = polygon;
    if (!topLeft || !topRight || !bottomRight || !bottomLeft) continue;
    if (block.vertical) {
      vectorX += (topRight.x + bottomRight.x - topLeft.x - bottomLeft.x) / 2;
      vectorY += (topRight.y + bottomRight.y - topLeft.y - bottomLeft.y) / 2;
    } else {
      vectorX += (bottomRight.x + bottomLeft.x - topRight.x - topLeft.x) / 2;
      vectorY += (bottomRight.y + bottomLeft.y - topRight.y - topLeft.y) / 2;
    }
    lineCount += 1;
  }
  const fontSize = lineCount ? Math.hypot(vectorX, vectorY) / lineCount : 0;
  return Number.isFinite(fontSize) && fontSize > 0 ? fontSize : undefined;
};

const createLocalWorker: TesseractWorkerFactory = async (languages, oem, options) => {
  // Android WebView can't load a nested worker directly from the app protocol.
  const appOrigin =
    /Android/.test(navigator.userAgent) && /^https?:\/\/tauri\.localhost$/.test(self.origin)
      ? self.origin
      : '';
  const worker = await new Promise<TessWorker>((resolve, reject) => {
    createWorker(languages, oem, {
      ...options,
      workerPath: appOrigin + WORKER_PATH,
      corePath: appOrigin + CORE_PATH,
      workerBlobURL: !!appOrigin,
      // A language initialization failure only reaches the error handler.
      errorHandler: reject,
    }).then(resolve, reject);
  });
  // Language changes start a fresh worker. After Init the engine owns its model.
  for (const language of languages) {
    language.data = undefined;
    await worker.FS('unlink', [`${language.code}.traineddata`]).catch(() => undefined);
  }
  return worker;
};

const createMangaDetector: MangaTextDetectorFactory = (onDownloadProgress) =>
  new ComicTextDetector({ onDownloadProgress });

const createLineRecognizer: MangaRecognizerFactory = (onDownloadProgress, reader) =>
  new PaddleRecognizer({ reader, onDownloadProgress });

const loadMangaImage: MangaImageLoader = async (source) => {
  const response = await fetch(source);
  if (!response.ok) throw new Error('OCR could not decode the manga page image');
  const blob = await response.blob();
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height };
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('OCR could not decode the manga page image');
  }
  const image = new Image();
  image.decoding = 'async';
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('OCR could not decode the manga page image'));
  });
  const objectUrl = URL.createObjectURL(blob);
  image.src = objectUrl;
  try {
    await loaded;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
  return { image, width: image.naturalWidth, height: image.naturalHeight };
};

/** The size that shows enough detail, for a page of this size. */
const getOcrSize = (width: number, height: number) => {
  if (!(width > 0 && height > 0)) throw new Error('OCR received an empty page image');
  const detailScale = Math.max(1, MINIMUM_OCR_LONG_EDGE / Math.max(width, height));
  const pixelScale = Math.sqrt(MAXIMUM_OCR_PIXELS / (width * height));
  const scale = Math.min(MAXIMUM_OCR_SCALE, detailScale, pixelScale);
  return {
    width: scaleImageDimension(width, scale),
    height: scaleImageDimension(height, scale),
  };
};

const drawPage = (
  image: CanvasImageSource,
  { width, height }: { width: number; height: number },
  willReadFrequently = false,
): OcrCanvas => {
  const canvas = createOcrCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently });
  if (!context) throw new Error('OCR could not prepare the page canvas');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  return canvas;
};

// Compare the variation in column and row totals inside the page margins.
// Wide gaps between columns are characteristic of vertical Korean print.
const hasVerticalText = (image: OcrCanvas): boolean => {
  const size = 192;
  const margin = size / 16;
  const { data } = readCanvasRgba(drawPage(image, { width: size, height: size }));
  const rows = new Uint16Array(size - margin * 2);
  const columns = new Uint16Array(rows.length);
  for (let y = 0; y < rows.length; y++) {
    for (let x = 0; x < columns.length; x++) {
      const brightness = data[4 * ((y + margin) * size + x + margin) + 1]!;
      rows[y]! += brightness;
      columns[x]! += brightness;
    }
  }
  const variation = (sums: Uint16Array) => {
    const mean = sums.reduce((sum, value) => sum + value, 0) / sums.length;
    return sums.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  };
  return variation(columns) > 1.5 * variation(rows);
};

const prepareMangaImage = async (
  image: OcrCanvas | ImageBitmap | string,
  page: OcrImagePage,
  loadImage: MangaImageLoader,
  mangaMode: boolean,
): Promise<PreparedMangaImage> => {
  const loaded = typeof image === 'string' ? await loadImage(image) : image;
  const source = 'image' in loaded ? loaded.image : loaded;
  try {
    const size = getOcrSize(loaded.width, loaded.height);
    const unchanged = size.width === loaded.width && size.height === loaded.height;
    // Comics read pixels back for detection. Request a CPU canvas on the first
    // draw because GPU resampling can shift the detected line boxes.
    return {
      image: unchanged && isOcrCanvas(source) ? source : drawPage(source, size, mangaMode),
      page: { ...page, ...size },
    };
  } finally {
    if ('close' in source) source.close();
  }
};

export class TesseractOcrEngine {
  readonly #languages: string[];
  readonly #mangaMode: boolean;
  readonly #japanese: boolean;
  readonly #textLanguage?: string;
  readonly #onProgress?: (progress: OcrEngineProgress) => void;
  readonly #createWorker: TesseractWorkerFactory;
  readonly #createMangaDetector: MangaTextDetectorFactory;
  readonly #createLineRecognizer: MangaRecognizerFactory;
  /** What reads the lines of the page's language, when Tesseract doesn't. */
  readonly #lineReader?: LineReader;
  readonly #loadMangaImage: MangaImageLoader;
  readonly #loadLanguageAsset: TesseractLanguageAssetLoader;
  readonly #worker = new LazyModel(
    (signal) => this.#startWorker(signal),
    (worker) => worker.terminate(),
  );
  // Undefined until first use, null after a failed model is released.
  #mangaDetector?: MangaTextDetector | null;
  #lineRecognizer?: MangaRecognizer | null;
  #mangaLineProgress: { index: number; total: number } | null = null;
  #verticalKorean = false;
  #terminated = false;

  constructor(
    options: TesseractOcrEngineOptions = {},
    workerFactory: TesseractWorkerFactory = createLocalWorker,
    mangaDetectorFactory: MangaTextDetectorFactory = createMangaDetector,
    mangaImageLoader: MangaImageLoader = loadMangaImage,
    languageAssetLoader: TesseractLanguageAssetLoader = loadModelAsset,
    lineRecognizerFactory: MangaRecognizerFactory = createLineRecognizer,
  ) {
    this.#languages = options.languages?.length ? [...options.languages] : [...DEFAULT_LANGUAGES];
    this.#mangaMode = options.mangaMode ?? false;
    this.#textLanguage = options.textLanguage;
    this.#japanese = /^(?:ja|jpn)(?:[-_]|$)/iu.test(this.#textLanguage?.trim() ?? '');
    this.#lineReader = readerFor(this.#textLanguage, ...this.#languages);
    this.#onProgress = options.onProgress;
    this.#createWorker = workerFactory;
    this.#createMangaDetector = mangaDetectorFactory;
    this.#createLineRecognizer = lineRecognizerFactory;
    this.#loadMangaImage = mangaImageLoader;
    this.#loadLanguageAsset = languageAssetLoader;
  }

  async recognize(
    image: OcrCanvas | ImageBitmap | string,
    page: OcrImagePage,
    signal?: AbortSignal,
  ): Promise<OcrPage> {
    signal?.throwIfAborted();
    const prepared = await prepareMangaImage(image, page, this.#loadMangaImage, this.#mangaMode);
    signal?.throwIfAborted();
    if (this.#terminated) throw new Error('OCR engine has been terminated');
    if (!this.#mangaMode && !this.#lineReader) {
      const canvas = prepared.image;
      if (this.#languages.includes('kor_vert')) {
        const vertical = hasVerticalText(canvas);
        if (vertical !== this.#verticalKorean) {
          this.#verticalKorean = vertical;
          await this.#worker.discard();
          signal?.throwIfAborted();
        }
      }
      if (canvas !== image && 'convertToBlob' in canvas) {
        // Start the model while encoding, then release the temporary pixels.
        this.#worker.load().catch(() => undefined);
        const png = await canvas.convertToBlob();
        canvas.width = canvas.height = 0;
        signal?.throwIfAborted();
        return this.#recognizeWholePage({ image: png, page: prepared.page }, signal);
      }
      return this.#recognizeWholePage(prepared, signal);
    }
    // Enlarging small Japanese captions too far splits strokes into separate lines.
    const scale = this.#mangaMode && this.#japanese ? comicScale(prepared.page) : 1;
    // Start small at 2.5× magnification, but recheck short and uncertain readings below 3×.
    const compact = scale >= 3 || (scale >= 2.5 && this.#lineRecognizer !== null);
    const mode = scale <= 1 ? 'page' : compact ? 'compact' : 'enlarged';
    const [result, fragmented] = await this.#recognizeLines(prepared, mode, signal);
    if (this.#mangaDetector === null || this.#lineRecognizer === null)
      return { ...result, incomplete: true };
    if (mode === 'page' || result.incomplete) return result;

    const { blocks } = result;
    // Vertical columns can look like horizontal rows at the smaller scale.
    const retry =
      scale >= 3
        ? blocks.some(ambiguousCaption)
        : fragmented || (compact ? needsEnlargement(blocks) : faint(blocks));
    if (!retry) return result;

    try {
      const retryMode = compact ? 'enlarged' : 'compact';
      const [other, stillFragmented] = await this.#recognizeLines(prepared, retryMode, signal);
      if (!other.incomplete && this.#mangaDetector !== null && this.#lineRecognizer !== null) {
        // A faint mark without a matching line at the smaller scale is often artwork.
        if (compact) {
          if (!fragmented && !other.blocks.length) return result;
          const legible =
            scale >= 3
              ? other.blocks.some(hasOcrText) && other.blocks.every(clearBlock)
              : !faint(other.blocks);
          return legible || !blocks.every(clearBlock) ? other : result;
        }
        if (fragmented && !faint(blocks) && (stillFragmented || !other.blocks.some(hasOcrText)))
          return result;
        return other.blocks.every(clearBlock) ? other : result;
      }
    } catch (error) {
      if (signal?.aborted || this.#terminated || !blocks.some(hasOcrText)) throw error;
    }
    return { ...result, incomplete: true };
  }

  async terminate(): Promise<void> {
    this.#terminated = true;
    await Promise.all([
      this.#mangaDetector?.terminate(),
      this.#lineRecognizer?.terminate(),
      this.#worker.terminate(),
    ]);
  }

  /** Finds the lines of the page and reads each, or reads the whole page if it can't. */
  async #recognizeLines(
    prepared: PreparedMangaImage,
    mode: 'page' | 'compact' | 'enlarged',
    signal?: AbortSignal,
  ): Promise<[page: OcrPage, fragmented?: boolean]> {
    const wholePage = async (): Promise<[OcrPage]> => [
      await this.#recognizeWholePage(prepared, signal),
    ];
    if (this.#mangaDetector === null) return wholePage();
    if (this.#terminated) throw new Error('OCR engine has been terminated');
    if (!this.#lineReader) this.#worker.load().catch(() => undefined);
    else if (this.#lineRecognizer !== null) {
      this.#lineRecognizer ??= this.#createLineRecognizer(
        (progress) => this.#onProgress?.({ status: 'loading OCR model', progress }),
        this.#lineReader,
      );
      this.#lineRecognizer.prepare();
    }
    this.#onProgress?.({ status: 'detecting text', progress: 0 });
    let detectedBlocks: ComicTextBlock[];
    try {
      this.#mangaDetector ??= this.#createMangaDetector((progress) =>
        this.#onProgress?.({ status: 'loading manga text detector', progress }),
      );
      detectedBlocks = await this.#mangaDetector.detect(prepared.image, prepared.page, {
        ...(mode === 'compact' && { compact: true }),
        japanese: this.#japanese,
        rightToLeft: isRightToLeft(this.#textLanguage, ...this.#languages),
        document: !this.#mangaMode,
        signal,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (this.#terminated) throw new Error('OCR engine has been terminated');
      const detector = this.#mangaDetector;
      this.#mangaDetector = null;
      // The line reader was started alongside detection and won't be used again.
      void this.#lineRecognizer?.terminate().catch(() => undefined);
      this.#lineRecognizer = null;
      await detector?.terminate().catch(() => undefined);
      console.warn('Manga text detector unavailable; using whole-page Tesseract', error);
      return wholePage();
    }
    signal?.throwIfAborted();
    this.#onProgress?.({ status: 'detecting text', progress: 1 });
    if (this.#terminated) throw new Error('OCR engine has been terminated');
    const result = {
      ...prepared.page,
      ...(this.#textLanguage ? { language: this.#textLanguage } : {}),
    };
    if (!detectedBlocks.length) {
      // A document page without lines found may still hold text Tesseract finds.
      return this.#mangaMode ? [{ ...result, blocks: [] }] : wholePage();
    }

    const layout =
      this.#mangaMode && !this.#lineReader ? scanLayout(detectedBlocks, prepared.page) : 'comic';
    // Reading across a gutter interleaves the columns. Let Tesseract segment
    // them together, falling back to the detected lines if it finds no text.
    if (layout === 'columns') {
      const page = await this.#recognizeWholePage(prepared, signal, 0);
      if (page.blocks.length) return [page];
    }
    const bubbles = this.#mangaMode && layout === 'comic';
    const imageData = readCanvasRgba(prepared.image);
    // A long Japanese line is read in parts; elsewhere a cut could split a word.
    const lineCrops = detectedBlocks.map((block) =>
      block.lines.map((line) =>
        makeMangaTextCrops(imageData, line, {
          split: this.#japanese,
          vertical: block.vertical,
        }),
      ),
    );
    const crops = lineCrops.flat(2);
    let read = await this.#readLines(crops, signal);
    // A steeply tilted caption can be read backwards as a vertical column.
    const single = crops.length === 1 ? crops[0] : undefined;
    if (mode === 'compact' && this.#lineRecognizer && !read.size && single?.vertical) {
      const [top, , , bottom] = detectedBlocks[0]!.lines[0]!.polygon;
      if (top && bottom && top.x - bottom.x > (bottom.y - top.y) / 3) {
        // Reverse whole RGBA pixels in the isolated crop, leaving the page intact.
        const pixels = new Uint32Array(single.data.buffer).reverse();
        read = await this.#readLines(crops, signal);
        if (!read.size) pixels.reverse();
      }
    }
    // If the reader failed to start, give Tesseract the original larger crops.
    if (mode === 'compact' && this.#lineRecognizer === null && comicScale(prepared.page) < 3)
      return this.#recognizeLines(prepared, 'enlarged', signal);
    // Once we can read the page, only fill gaps in split Japanese lines.
    // Starting Tesseract for isolated marks often turns artwork into text.
    const candidates =
      mode === 'page' && this.#mangaMode && this.#japanese && read.size
        ? lineCrops.flat().flatMap((line) => (line.length > 1 ? line : []))
        : crops;
    const rest = candidates.filter((crop) => !read.has(crop));
    let incomplete = false;
    try {
      if (mode === 'page' || !this.#lineRecognizer)
        await this.#readWithTesseract(rest, read, bubbles ? MINIMUM_LINE_CONFIDENCE : 0, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (this.#terminated || !read.size) throw error;
      // The lines read so far stay; the page is read again later.
      incomplete = true;
      console.warn('Tesseract failed; keeping the lines read so far', error);
    }

    const blocks: OcrTextBlock[] = [];
    const wordSeparator = getOcrLineSeparator(this.#textLanguage);
    for (const [blockIndex, block] of detectedBlocks.entries()) {
      const lines = lineCrops[blockIndex]!.map((chunks) =>
        chunks.flatMap((crop) => read.get(crop) ?? []),
      );
      // A document's lines are apart, so that each lies over the printed one.
      const groups = bubbles
        ? [{ lines, box: block.box }]
        : lineBoxes(block).map((box, index) => ({ lines: [lines[index]!], box }));
      const fontSize = bubbles ? getMangaFontSize(block) : undefined;
      for (const [groupIndex, { lines, box }] of groups.entries()) {
        const readLines = lines.filter((chunks) => chunks.length);
        if (!readLines.length) continue;
        const confidences = readLines.flat().map(({ confidence }) => confidence);
        const textLines = readLines.map((chunks) =>
          chunks.map(({ text }) => text).join(wordSeparator),
        );
        blocks.push({
          // A bubble of manga is one sentence; the lines of a document are read together.
          id: bubbles ? `bubble-${blockIndex}` : `line-${blockIndex}-${groupIndex}`,
          text: textLines.join(wordSeparator),
          lines: textLines,
          ...(fontSize === undefined ? {} : { fontSize }),
          confidence: confidences.reduce((sum, value) => sum + value, 0) / confidences.length,
          box,
          writingMode: block.vertical ? 'vertical-rl' : 'horizontal-tb',
        });
      }
    }
    if (!blocks.length && !this.#mangaMode) return wholePage();
    // A missing crop among isolated characters often means strokes were split.
    const fragmented =
      rest.length > 0 &&
      (mode === 'compact' ||
        rest.length > 1 ||
        read.size <= 1 ||
        [...read.values()].every(({ text }) => text.length === 1));
    return [{ ...result, blocks, ...(incomplete ? { incomplete } : {}) }, fragmented];
  }

  /** Reads the crops whose text is clear enough to keep. */
  async #readLines(
    crops: readonly MangaTextCrop[],
    signal?: AbortSignal,
  ): Promise<Map<MangaTextCrop, MangaRecognition>> {
    const recognitions = new Map<MangaTextCrop, MangaRecognition>();
    if (!crops.length || !this.#lineRecognizer) return recognitions;
    try {
      const results = await this.#lineRecognizer.recognize(crops, {
        signal,
        onProgress: (recognized) =>
          this.#onProgress?.({
            status: 'recognizing text',
            progress: (0.5 * recognized) / crops.length,
          }),
      });
      for (const [index, result] of results.entries()) {
        if (result && result.confidence >= MINIMUM_LINE_CONFIDENCE) {
          recognitions.set(crops[index]!, result);
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (this.#terminated) throw new Error('OCR engine has been terminated');
      const recognizer = this.#lineRecognizer;
      this.#lineRecognizer = null;
      await recognizer?.terminate().catch(() => undefined);
      console.warn('Line recognizer unavailable; using Tesseract', error);
    }
    signal?.throwIfAborted();
    return recognitions;
  }

  /** Reads each crop with Tesseract into `read`. */
  async #readWithTesseract(
    crops: readonly MangaTextCrop[],
    read: Map<MangaTextCrop, MangaRecognition>,
    minimum: number,
    signal?: AbortSignal,
  ): Promise<void> {
    for (const [index, crop] of crops.entries()) {
      await yieldToCancellation(signal);
      this.#mangaLineProgress = { index, total: crops.length };
      try {
        const data = await this.#runTesseract(
          drawMangaTextCrop(crop),
          crop.vertical ? PSM.SINGLE_BLOCK_VERT_TEXT : PSM.SINGLE_LINE,
          { text: true, blocks: false },
          signal,
        );
        const text = data.text?.replace(/\s+/gu, ' ').trim();
        const { confidence } = data;
        if (text && confidence !== undefined && confidence >= minimum)
          read.set(crop, { text, confidence });
      } finally {
        this.#mangaLineProgress = null;
      }
    }
  }

  async #recognizeWholePage(
    prepared: { image: ImageLike; page: OcrImagePage },
    signal?: AbortSignal,
    minimumConfidence = this.#mangaMode ? MINIMUM_LINE_CONFIDENCE : 0,
  ): Promise<OcrPage> {
    const read = async (mode: PSM) =>
      adaptTesseractPage(
        await this.#runTesseract(prepared.image, mode, { text: false, blocks: true }, signal),
        { ...prepared.page, minimumConfidence },
      );
    let result = await read(PSM.AUTO);
    // Automatic segmentation can miss widely spaced columns or Tibetan woodblocks.
    if (!result.blocks.length) {
      if (this.#verticalKorean) result = await read(PSM.SINGLE_BLOCK_VERT_TEXT);
      else if (this.#languages.includes('bod')) result = await read(PSM.SINGLE_COLUMN);
    }
    return this.#textLanguage ? { ...result, language: this.#textLanguage } : result;
  }

  async #runTesseract(
    image: ImageLike,
    segmentation: PSM,
    output: Partial<OutputFormats>,
    signal?: AbortSignal,
  ): Promise<TesseractData> {
    const worker = await this.#worker.load();
    signal?.throwIfAborted();
    const recognize = async () => {
      await worker.setParameters({
        tessedit_pageseg_mode: segmentation,
        preserve_interword_spaces: '1',
      });
      signal?.throwIfAborted();
      return worker.recognize(image, {}, output);
    };
    const run = recognize();
    const { data } = await new Promise<Awaited<typeof run>>((resolve, reject) => {
      const abort = () => reject(signal!.reason);
      signal?.addEventListener('abort', abort, { once: true });
      run.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
    }).catch(async (error: unknown) => {
      // Synchronous recognition would keep the next page waiting after an abort.
      await this.#worker.discard();
      throw error;
    });
    signal?.throwIfAborted();
    this.#worker.throwIfTerminated();
    return data;
  }

  async #startWorker(signal: AbortSignal): Promise<TesseractWorker> {
    const languages = await this.#loadLanguageData(signal);
    signal.throwIfAborted();
    const data = this.#verticalKorean
      ? languages.filter(({ code }) => code === 'kor_vert')
      : languages;
    return this.#createWorker(data, OEM.LSTM_ONLY, {
      cacheMethod: 'none',
      gzip: false,
      logger: ({ status, progress }) => this.#reportWorkerProgress(status, progress),
    });
  }

  async #loadLanguageData(signal: AbortSignal): Promise<TesseractLang[]> {
    const assets = this.#languages.map((code) => getTesseractLanguageAsset(code));
    const loaded = assets.map(() => 0);
    const total = assets.reduce((sum, { bytes }) => sum + bytes, 0);
    const buffers = await Promise.all(
      assets.map((asset, index) =>
        this.#loadLanguageAsset(asset, {
          signal,
          onProgress: (bytes) => {
            loaded[index] = bytes;
            this.#onProgress?.({
              status: 'loading OCR language data',
              progress: loaded.reduce((sum, value) => sum + value, 0) / total,
            });
          },
        }),
      ),
    );
    return buffers.map((buffer, index) => ({
      code: this.#languages[index]!,
      data: new Uint8Array(buffer),
    }));
  }

  #reportWorkerProgress(status: string, progress: number): void {
    const from = this.#lineReader ? 0.5 : 0;
    const line = status === 'recognizing text' ? this.#mangaLineProgress : null;
    this.#onProgress?.({
      status,
      progress: line
        ? from + ((1 - from) * (line.index + Math.min(1, Math.max(0, progress)))) / line.total
        : progress,
    });
  }
}
