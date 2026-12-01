import { createWorker, OEM, PSM } from 'tesseract.js';
import type {
  ImageLike,
  Lang as TesseractLang,
  OutputFormats,
  RecognizeOptions,
  WorkerOptions,
  WorkerParams,
} from 'tesseract.js';

import {
  ComicTextDetector,
  type ComicTextBlock,
  type ComicTextLine,
  type DetectOptions,
} from './comicTextDetector';
import { LazyModel } from './lazyModel';
import { pageCacheKey, readCachedPage, storePage } from './pageCache';
import { loadModelAsset } from './modelAssets';
import {
  drawMangaTextCrop,
  MANGA_CROP_BORDER,
  makeMangaTextCrops,
  readCanvasRgba,
  type MangaTextCrop,
} from './mangaTextCrop';
import { MangaOcrRecognizer } from './mangaOcrRecognizer';
import {
  PaddleRecognizer,
  READERS,
  readerFor,
  type LineReader,
  type MangaRecognition,
  type MangaRecognizer,
} from './paddleRecognizer';
import { getOcrLineSeparator, type OcrPage, type OcrTextBlock } from '@/services/plugins/ocr';
import { adaptTesseractPage, type TesseractPageData } from './tesseractAdapter';
import { getTesseractLanguageAsset } from './tesseractLanguageAssets';
import { createOcrCanvas, isHtmlCanvas, isOcrCanvas, type OcrCanvas } from './canvas';
import { yieldToCancellation } from './yieldToCancellation';

const DEFAULT_LANGUAGES = ['eng'] as const;
const WORKER_PATH = '/vendor/tesseract/dist/worker.min.js';
const CORE_PATH = '/vendor/tesseract/core';
const MINIMUM_OCR_LONG_EDGE = 1800;
const MAXIMUM_OCR_SCALE = 3;
const MAXIMUM_OCR_PIXELS = 3_000_000;
const MINIMUM_LINE_CONFIDENCE = 35;
// Marks stacked above letters, as in Vietnamese, reach past the line the detector finds.
const DOCUMENT_LINE_GROWTH = 0.1;
// Changes when pages are read another way, so none keeps older text.
const REVISION = 3;
// Languages written from the right, by their ISO 639-1 or Tesseract code.
const RIGHT_TO_LEFT = new Set(
  'ar ara fa fas per he heb iw ur urd yi yid ps pus sd snd dv div ug uig syr'.split(' '),
);

const isRightToLeft = (...languages: Array<string | undefined>): boolean => {
  const language = languages.find(Boolean);
  return RIGHT_TO_LEFT.has(language?.trim().replaceAll('_', '-').toLowerCase().split('-')[0] ?? '');
};

const isJapaneseLanguage = (language?: string): boolean => {
  const base = language?.trim().replaceAll('_', '-').toLowerCase().split('-')[0];
  return base === 'ja' || base === 'jpn';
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

interface OcrImagePage {
  pageIndex: number;
  width: number;
  height: number;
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

export interface MangaTextDetector {
  detect: (
    source: CanvasImageSource,
    page: Pick<OcrImagePage, 'width' | 'height'>,
    options?: DetectOptions,
  ) => Promise<ComicTextBlock[]>;
  terminate: () => Promise<void>;
}

export type MangaTextDetectorFactory = (
  onDownloadProgress?: (progress: number) => void,
) => MangaTextDetector;

export type MangaRecognizerFactory = (
  onDownloadProgress?: (progress: number) => void,
  reader?: LineReader,
  japanese?: boolean,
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

interface MangaLineProgress {
  index: number;
  total: number;
  /** Where the progress of the lines read with Tesseract starts. */
  from: number;
}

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

const createLocalWorker: TesseractWorkerFactory = (languages, oem, options) =>
  createWorker(languages, oem, options);

const createMangaDetector: MangaTextDetectorFactory = (onDownloadProgress) =>
  new ComicTextDetector({ onDownloadProgress });

// Japanese lines read with little confidence are read again by MangaOCR.
const createLineRecognizer: MangaRecognizerFactory = (onDownloadProgress, reader, japanese) =>
  japanese && reader === READERS.cjk
    ? new MangaOcrRecognizer({ onDownloadProgress })
    : new PaddleRecognizer({ reader, onDownloadProgress });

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
): OcrCanvas => {
  const canvas = createOcrCanvas(width, height, isHtmlCanvas(image) ? image : undefined);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('OCR could not prepare the page canvas');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  return canvas;
};

const prepareCanvas = (image: OcrCanvas, page: OcrImagePage): PreparedMangaImage => {
  const size = getOcrSize(image.width, image.height);
  const unchanged = size.width === image.width && size.height === image.height;
  return {
    image: unchanged ? image : drawPage(image, size),
    page: { ...page, ...size },
  };
};

const prepareMangaImage = async (
  image: ImageLike,
  page: OcrImagePage,
  loadImage: MangaImageLoader,
): Promise<PreparedMangaImage> => {
  if (isOcrCanvas(image)) return prepareCanvas(image, page);
  const loaded = await loadImage(String(image));
  try {
    const size = getOcrSize(loaded.width, loaded.height);
    return { image: drawPage(loaded.image, size), page: { ...page, ...size } };
  } finally {
    if ('close' in loaded.image) loaded.image.close();
  }
};

export class TesseractOcrEngine {
  readonly #languages: string[];
  readonly #mangaMode: boolean;
  readonly #textLanguage?: string;
  readonly #cacheOptions: string;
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
  #mangaDetector: MangaTextDetector | null = null;
  #mangaDetectorUnavailable = false;
  #lineRecognizer: MangaRecognizer | null = null;
  #lineRecognizerUnavailable = false;
  #mangaLineProgress: MangaLineProgress | null = null;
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
    this.#lineReader = readerFor(this.#textLanguage, ...this.#languages);
    this.#cacheOptions = JSON.stringify([
      this.#languages,
      this.#mangaMode,
      REVISION,
      this.#textLanguage,
    ]);
    this.#onProgress = options.onProgress;
    this.#createWorker = workerFactory;
    this.#createMangaDetector = mangaDetectorFactory;
    this.#createLineRecognizer = lineRecognizerFactory;
    this.#loadMangaImage = mangaImageLoader;
    this.#loadLanguageAsset = languageAssetLoader;
  }

  async recognize(image: ImageLike, page: OcrImagePage, signal?: AbortSignal): Promise<OcrPage> {
    signal?.throwIfAborted();
    // A page read before, in this book or after the book was opened again.
    const key = await pageCacheKey(image, page, this.#cacheOptions);
    const cached = key && (await readCachedPage(key));
    signal?.throwIfAborted();
    if (cached) return { ...cached, pageIndex: page.pageIndex };
    const result = await this.#recognizeLines(image, page, signal);
    // A page read without the detector is read again once the detector loads.
    if (key && !this.#terminated && !this.#mangaDetectorUnavailable) void storePage(key, result);
    return result;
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
    image: ImageLike,
    page: OcrImagePage,
    signal?: AbortSignal,
  ): Promise<OcrPage> {
    const prepared = await prepareMangaImage(image, page, this.#loadMangaImage);
    signal?.throwIfAborted();
    if (this.#terminated) throw new Error('OCR engine has been terminated');
    if (this.#mangaDetectorUnavailable) return this.#recognizeWholePage(prepared, signal);
    this.#prepareRecognizer();
    this.#onProgress?.({ status: 'detecting text', progress: 0 });
    let detectedBlocks: ComicTextBlock[];
    try {
      detectedBlocks = await this.#getMangaDetector().detect(
        prepared.image,
        { width: prepared.page.width, height: prepared.page.height },
        {
          japanese: isJapaneseLanguage(this.#textLanguage),
          rightToLeft: isRightToLeft(this.#textLanguage, ...this.#languages),
          document: !this.#mangaMode,
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (this.#terminated) throw new Error('OCR engine has been terminated');
      this.#mangaDetectorUnavailable = true;
      const detector = this.#mangaDetector;
      this.#mangaDetector = null;
      await detector?.terminate().catch(() => undefined);
      console.warn('Manga text detector unavailable; using whole-page Tesseract', error);
      return this.#recognizeWholePage(prepared, signal);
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
      return this.#mangaMode
        ? { ...result, blocks: [] }
        : this.#recognizeWholePage(prepared, signal);
    }
    const totalLines = detectedBlocks.reduce((total, block) => total + block.lines.length, 0);

    const imageData = readCanvasRgba(prepared.image);
    const japanese = isJapaneseLanguage(this.#textLanguage);
    const makeCrops = (block: ComicTextBlock, line: ComicTextLine): MangaTextCrop[] =>
      makeMangaTextCrops(imageData, line, {
        // A long Japanese line is read in parts; elsewhere a cut could split a word.
        split: japanese,
        vertical: block.vertical,
        grow: this.#mangaMode ? 0 : DOCUMENT_LINE_GROWTH,
      });
    const lineCrops = new Map<ComicTextLine, MangaTextCrop[]>();
    if (this.#lineReader && !this.#lineRecognizerUnavailable) {
      for (const block of detectedBlocks) {
        for (const line of block.lines) lineCrops.set(line, makeCrops(block, line));
      }
    }
    const recognitions = await this.#readLines([...lineCrops.values()].flat(), signal);
    // The reader's pass takes the first half of the progress, and Tesseract the rest.
    const from = lineCrops.size ? 0.5 : 0;

    const blocks: OcrTextBlock[] = [];
    const wordSeparator = getOcrLineSeparator(this.#textLanguage);
    let recognitionIndex = 0;
    for (const [blockIndex, detectedBlock] of detectedBlocks.entries()) {
      const textLines: string[] = [];
      const confidences: number[] = [];
      const fontSize = getMangaFontSize(detectedBlock);
      for (const line of detectedBlock.lines) {
        this.#mangaLineProgress = { index: recognitionIndex, total: totalLines, from };
        this.#reportWorkerProgress('recognizing text', 0);
        recognitionIndex += 1;
        try {
          const recognizedChunks: MangaRecognition[] = [];
          for (const crop of lineCrops.get(line) ?? makeCrops(detectedBlock, line)) {
            const result =
              recognitions.get(crop) ??
              (await this.#recognizeMangaCrop(crop, prepared.image, signal));
            if (!result) {
              recognizedChunks.length = 0;
              break;
            }
            recognizedChunks.push(result);
          }
          if (!recognizedChunks.length) continue;
          const text = recognizedChunks.map((chunk) => chunk.text).join(wordSeparator);
          textLines.push(text);
          confidences.push(
            recognizedChunks.reduce((sum, chunk) => sum + chunk.confidence, 0) /
              recognizedChunks.length,
          );
        } finally {
          this.#mangaLineProgress = null;
        }
      }
      if (!textLines.length) continue;
      blocks.push({
        id: `manga-block-${blockIndex}`,
        text: textLines.join(wordSeparator),
        lines: textLines,
        ...(fontSize === undefined ? {} : { fontSize }),
        confidence: confidences.reduce((sum, value) => sum + value, 0) / confidences.length,
        box: detectedBlock.box,
        writingMode: detectedBlock.vertical ? 'vertical-rl' : 'horizontal-tb',
      });
    }
    if (!blocks.length && !this.#mangaMode) return this.#recognizeWholePage(prepared, signal);
    return { ...result, blocks };
  }

  /** Reads the crops whose text is clear enough to keep. */
  async #readLines(
    crops: readonly MangaTextCrop[],
    signal?: AbortSignal,
  ): Promise<Map<MangaTextCrop, MangaRecognition>> {
    const recognitions = new Map<MangaTextCrop, MangaRecognition>();
    if (!crops.length || this.#lineRecognizerUnavailable) return recognitions;
    try {
      const results = await this.#getLineRecognizer().recognize(crops, {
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
      this.#lineRecognizerUnavailable = true;
      const recognizer = this.#lineRecognizer;
      this.#lineRecognizer = null;
      await recognizer?.terminate().catch(() => undefined);
      console.warn('Line recognizer unavailable; using Tesseract', error);
    }
    signal?.throwIfAborted();
    return recognitions;
  }

  async #recognizeMangaCrop(
    crop: MangaTextCrop,
    source: OcrCanvas,
    signal?: AbortSignal,
  ): Promise<MangaRecognition | null> {
    await yieldToCancellation(signal);
    const data = await this.#runTesseract(
      drawMangaTextCrop(crop, MANGA_CROP_BORDER, source),
      crop.vertical ? PSM.SINGLE_BLOCK_VERT_TEXT : PSM.SINGLE_LINE,
      { text: true, blocks: false },
      signal,
    );
    const text = data.text?.replace(/\s+/gu, ' ').trim();
    const confidence = Number.isFinite(data.confidence) ? data.confidence : undefined;
    // Document lines keep what Tesseract reads, as its whole-page reading does.
    const minimum = this.#mangaMode ? MINIMUM_LINE_CONFIDENCE : 0;
    if (!text || confidence === undefined || confidence < minimum) return null;
    return { text, confidence };
  }

  async #recognizeWholePage(prepared: PreparedMangaImage, signal?: AbortSignal): Promise<OcrPage> {
    const output = { text: false, blocks: true };
    const data = await this.#runTesseract(prepared.image, PSM.AUTO, output, signal);
    const result = adaptTesseractPage(data, {
      ...prepared.page,
      minimumConfidence: this.#mangaMode ? MINIMUM_LINE_CONFIDENCE : 0,
    });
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
      return worker.recognize(image, {}, output);
    };
    const { data } = await recognize().catch(async (error: unknown) => {
      await this.#worker.discard();
      throw error;
    });
    signal?.throwIfAborted();
    this.#worker.throwIfTerminated();
    return data;
  }

  /** Loads what reads the lines while they're being found. */
  #prepareRecognizer(): void {
    if (!this.#lineReader) this.#worker.load().catch(() => undefined);
    else if (!this.#lineRecognizerUnavailable) this.#getLineRecognizer().prepare();
  }

  #getMangaDetector(): MangaTextDetector {
    if (this.#terminated) throw new Error('OCR engine has been terminated');
    this.#mangaDetector ??= this.#createMangaDetector((progress) =>
      this.#onProgress?.({ status: 'loading manga text detector', progress }),
    );
    return this.#mangaDetector;
  }

  #getLineRecognizer(): MangaRecognizer {
    if (this.#terminated) throw new Error('OCR engine has been terminated');
    this.#lineRecognizer ??= this.#createLineRecognizer(
      (progress) => this.#onProgress?.({ status: 'loading OCR model', progress }),
      this.#lineReader,
      isJapaneseLanguage(this.#textLanguage),
    );
    return this.#lineRecognizer;
  }

  async #startWorker(signal: AbortSignal): Promise<TesseractWorker> {
    const languages = await this.#loadLanguageData(signal);
    signal.throwIfAborted();
    return this.#createWorker(languages, OEM.LSTM_ONLY, {
      workerPath: WORKER_PATH,
      corePath: CORE_PATH,
      workerBlobURL: false,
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
    const line = status === 'recognizing text' ? this.#mangaLineProgress : null;
    this.#onProgress?.({
      status,
      progress: line
        ? line.from +
          ((1 - line.from) * (line.index + Math.min(1, Math.max(0, progress)))) / line.total
        : progress,
    });
  }
}
