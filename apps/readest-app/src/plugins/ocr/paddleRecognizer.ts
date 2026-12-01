import type { InferenceSession } from 'onnxruntime-web/webgpu';
import { loadModelAsset, type ModelAsset } from './modelAssets';
import { LazyModel } from './lazyModel';
import { createOnnxSession, hasGpu, loadOnnxRuntime, type OnnxRuntime } from './onnxRuntime';
import { MANGA_CROP_BORDER, type MangaTextCrop } from './mangaTextCrop';
import { yieldToCancellation } from './yieldToCancellation';

export interface LineReader {
  model: ModelAsset;
  dictionary: ModelAsset;
  /** Words are written with spaces between them. */
  spaced?: boolean;
}

// PaddlePaddle's PP-OCRv5 readers of a script, Apache-2.0, and their dictionaries.
const PADDLE_DICTIONARIES =
  'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict';
const paddle = (
  script: string,
  revision: string,
  [modelSha, modelBytes]: [string, number],
  [dictionarySha, dictionaryBytes]: [string, number],
): LineReader => ({
  model: {
    url: `https://huggingface.co/PaddlePaddle/${script}_PP-OCRv5_mobile_rec_onnx/resolve/${revision}/inference.onnx`,
    sha256: modelSha,
    bytes: modelBytes,
  },
  dictionary: {
    url: `${PADDLE_DICTIONARIES}/ppocrv5_${script}_dict.txt`,
    sha256: dictionarySha,
    bytes: dictionaryBytes,
  },
  spaced: true,
});

const KELLENOK =
  'https://huggingface.co/Kellenok/PP-OCRv6_manga/resolve/d65838996a00ef6b1c73ca3a700d7a8c5fbbef8a';

export const READERS = {
  // PP-OCRv6 small, fine-tuned on manga by Kellenok, Apache-2.0: Japanese and Chinese.
  cjk: {
    model: {
      url: `${KELLENOK}/rec/manga_rec.onnx`,
      sha256: '5288bd221a9a047c6b7d1ff56bb98de8c875fb613df98ebe8754946448bda540',
      bytes: 21_334_702,
    },
    dictionary: {
      url: `${KELLENOK}/ppocrv6_dict.txt`,
      sha256: '4f0f8971ecb95e3a4d278985d6eaac154413e81fda0b4c941db17389580e9e9b',
      bytes: 76_327,
    },
  },
  th: paddle(
    'th',
    '1d4adbbafb1034a2fd6618498575b81ea7b69f69',
    ['27618be66018f8598ac0a526a593f9f1cebf794e7eded93428e8fb016e537f5f', 7_891_015],
    ['57f5406f94bb6688fb7077f7be65f08bbd71cecf48c01ea26c522cb5c4836b7a', 1_767],
  ),
  ta: paddle(
    'ta',
    '0db89798af0d5218fad9ea7ace0557526e9077f1',
    ['c6d2b682d2a0ea4cb1fccdba295976f93fd439964d16cdc666cadef531accbee', 7_885_691],
    ['85b541352ae18dc6ba6d47152d8bf8adff6b0266e605d2eef2990c1bf466117b', 1_723],
  ),
} satisfies Record<string, LineReader>;

// The reader of each language, by its ISO 639-1 or Tesseract code. Tesseract reads
// the lines of other languages better, or as well with less to download.
const SCRIPTS: Record<string, keyof typeof READERS> = {
  ja: 'cjk',
  jpn: 'cjk',
  zh: 'cjk',
  chi: 'cjk',
  th: 'th',
  tha: 'th',
  ta: 'ta',
  tam: 'ta',
};

/** The reader of the first language that one reads, if any does. */
export const readerFor = (...languages: Array<string | undefined>): LineReader | undefined => {
  for (const language of languages) {
    const script = SCRIPTS[language?.trim().toLowerCase().split(/[-_]/u)[0] ?? ''];
    if (script) return READERS[script];
  }
  return undefined;
};

const LINE_HEIGHT = 48;
// The model reads the end of a line better with space after it. Lines of the same
// width are read together, which is faster on several threads only and takes more memory.
const LINE_PADDING = 64;
const LINE_WIDTH_STEP = 32;
const BATCH_SIZE = 8;
// A graphics card reads more lines at once for the same time, as long as their
// scores fit in half of the smallest buffer every card can bind, 128 MiB.
const GPU_BATCH_SIZE = 32;
const GPU_BATCH_BYTES = 64 * 1024 * 1024;
// The model reads a step of a line for every 8 pixels of its width.
const STEP_WIDTH = 8;
// Pixels are read in -1 to 1.
const PIXEL_VALUES = Float32Array.from(
  { length: 256 },
  (_, value) => value * (1 / 127.5) - 127.5 * (1 / 127.5),
);

export interface MangaRecognition {
  text: string;
  confidence: number;
}

export interface MangaRecognizer {
  /** Loads what the first lines need, so that they don't wait for it. */
  prepare: () => void;
  /** Reads each crop, `null` where it finds no text. */
  recognize: (
    crops: readonly MangaTextCrop[],
    options?: MangaRecognitionOptions,
  ) => Promise<Array<MangaRecognition | null>>;
  terminate: () => Promise<void>;
}

export interface MangaRecognitionOptions {
  signal?: AbortSignal;
  /** Called with the number of crops recognized so far. */
  onProgress?: (recognized: number) => void;
}

interface Model {
  runtime: OnnxRuntime;
  session: InferenceSession;
  characters: string[];
}

/** The size of a crop with its border, along and across its text. */
const getLineSize = ({ width, height, vertical }: MangaTextCrop) => {
  const length = (vertical ? height : width) + MANGA_CROP_BORDER * 2;
  const thickness = (vertical ? width : height) + MANGA_CROP_BORDER * 2;
  return {
    length,
    thickness,
    width: Math.ceil(LINE_HEIGHT * (length / thickness)),
  };
};

const getBatchWidth = (width: number): number =>
  Math.ceil((width + LINE_PADDING) / LINE_WIDTH_STEP) * LINE_WIDTH_STEP;

/** Where each pixel of a resized side falls between two pixels of the crop. */
const getSamples = (from: number, to: number, stride: number, last: number, step: number) => {
  const first = new Int32Array(to);
  const second = new Int32Array(to);
  const weights = new Float64Array(to);
  const getOffset = (position: number) => {
    const pixel = position - MANGA_CROP_BORDER;
    // The border is outside of the crop.
    return pixel < 0 || pixel > last ? -1 : step < 0 ? (last - pixel) * stride : pixel * stride;
  };
  for (let index = 0; index < to; index += 1) {
    const position = (index + 0.5) * (from / to) - 0.5;
    const before = Math.max(0, Math.min(from - 1, Math.floor(position)));
    first[index] = getOffset(before);
    second[index] = getOffset(Math.min(from - 1, before + 1));
    weights[index] = position < 0 || position >= from - 1 ? 0 : position - before;
  }
  return { first, second, weights };
};

/** Writes a crop as a line reading from left to right, in blue, green and red. */
const writeLine = (
  crop: MangaTextCrop,
  target: Float32Array,
  offset: number,
  batchWidth: number,
): void => {
  const { data, width, height, vertical } = crop;
  const { length, thickness, width: lineWidth } = getLineSize(crop);
  const along = vertical
    ? getSamples(length, lineWidth, width * 4, height - 1, 1)
    : getSamples(length, lineWidth, 4, width - 1, 1);
  // A vertical line turns left, so that its right side becomes its top.
  const across = vertical
    ? getSamples(thickness, LINE_HEIGHT, 4, width - 1, -1)
    : getSamples(thickness, LINE_HEIGHT, width * 4, height - 1, 1);
  const read = (x: number, y: number, channel: number) =>
    x < 0 || y < 0 ? 255 : data[x + y + channel]!;
  for (let y = 0; y < LINE_HEIGHT; y += 1) {
    const top = across.first[y]!;
    const bottom = across.second[y]!;
    const yWeight = across.weights[y]!;
    for (let x = 0; x < lineWidth; x += 1) {
      const left = along.first[x]!;
      const right = along.second[x]!;
      const xWeight = along.weights[x]!;
      for (let channel = 0; channel < 3; channel += 1) {
        const above =
          read(left, top, channel) * (1 - xWeight) + read(right, top, channel) * xWeight;
        const below =
          read(left, bottom, channel) * (1 - xWeight) + read(right, bottom, channel) * xWeight;
        const value = Math.round(above * (1 - yWeight) + below * yWeight);
        target[offset + ((2 - channel) * LINE_HEIGHT + y) * batchWidth + x] = PIXEL_VALUES[value]!;
      }
    }
  }
};

/** Reads the likeliest character of each step, without blanks and repeats. */
const decodeLine = (
  scores: Float32Array,
  characters: string[],
  spaced?: boolean,
): MangaRecognition | null => {
  const classes = characters.length + 1;
  let text = '';
  let sum = 0;
  let count = 0;
  let last = -1;
  for (let offset = 0; offset < scores.length; offset += classes) {
    let best = 0;
    let bestScore = -Infinity;
    for (let index = 0; index < classes; index += 1) {
      const score = scores[offset + index]!;
      if (score > bestScore) {
        best = index;
        bestScore = score;
        // The scores of a step sum to 1.
        if (score > 0.5) break;
      }
    }
    if (best === last) continue;
    last = best;
    if (best === 0) continue;
    text += characters[best - 1]!;
    sum += bestScore;
    count += 1;
  }
  text = (spaced ? text.replace(/\s+/gu, ' ') : text.replaceAll(' ', '')).trim();
  return text ? { text, confidence: (sum / count) * 100 } : null;
};

const loadModel = async (
  reader: LineReader,
  signal: AbortSignal,
  onProgress?: (progress: number) => void,
): Promise<Model> => {
  const [runtime, model, dictionary] = await Promise.all([
    loadOnnxRuntime(),
    loadModelAsset(reader.model, {
      signal,
      onProgress: (loaded) => onProgress?.(loaded / reader.model.bytes),
    }),
    loadModelAsset(reader.dictionary, { signal }),
  ]);
  signal.throwIfAborted();
  const characters = new TextDecoder().decode(dictionary).trimEnd().split(/\r?\n/u);
  characters.push(' ');
  return {
    runtime,
    session: await createOnnxSession(runtime, model),
    characters,
  };
};

/** Reads lines of one script with a PP-OCR reader. */
export class PaddleRecognizer implements MangaRecognizer {
  readonly #model: LazyModel<Model>;
  readonly #reader: LineReader;

  constructor({
    reader = READERS.cjk,
    onDownloadProgress,
  }: {
    reader?: LineReader;
    onDownloadProgress?: (progress: number) => void;
  } = {}) {
    this.#reader = reader;
    this.#model = new LazyModel(
      (signal) => loadModel(reader, signal, onDownloadProgress),
      ({ session }) => session.release(),
    );
  }

  prepare(): void {
    this.#model.load().catch(() => undefined);
  }

  recognize(
    crops: readonly MangaTextCrop[],
    options: MangaRecognitionOptions = {},
  ): Promise<Array<MangaRecognition | null>> {
    return this.#model.use((model) => this.#recognize(model, crops, options));
  }

  terminate(): Promise<void> {
    return this.#model.terminate();
  }

  async #recognize(
    { runtime, session, characters }: Model,
    crops: readonly MangaTextCrop[],
    { signal, onProgress }: MangaRecognitionOptions,
  ): Promise<Array<MangaRecognition | null>> {
    const batches = new Map<number, number[]>();
    for (const [index, crop] of crops.entries()) {
      const width = getBatchWidth(getLineSize(crop).width);
      const batch = batches.get(width);
      if (batch) batch.push(index);
      else batches.set(width, [index]);
    }
    const results: Array<MangaRecognition | null> = crops.map(() => null);
    const gpu = await hasGpu();
    const threads = runtime.env.wasm.numThreads;
    let recognized = 0;
    for (const [width, indexes] of batches) {
      const scoreBytes = (width / STEP_WIDTH) * (characters.length + 1) * 4;
      const batchSize = gpu
        ? Math.max(1, Math.min(GPU_BATCH_SIZE, Math.floor(GPU_BATCH_BYTES / scoreBytes)))
        : threads === 1
          ? 1
          : BATCH_SIZE;
      for (let start = 0; start < indexes.length; start += batchSize) {
        await yieldToCancellation(signal);
        this.#model.throwIfTerminated();
        const batch = indexes.slice(start, start + batchSize);
        const size = 3 * LINE_HEIGHT * width;
        const pixels = new Float32Array(batch.length * size);
        for (const [position, index] of batch.entries()) {
          writeLine(crops[index]!, pixels, position * size, width);
        }
        const shape = [batch.length, 3, LINE_HEIGHT, width];
        const input = new runtime.Tensor('float32', pixels, shape);
        const outputs = await session.run({ [session.inputNames[0]!]: input });
        const scores = outputs[session.outputNames[0]!]!.data as Float32Array;
        const length = scores.length / batch.length;
        for (const [position, index] of batch.entries()) {
          const line = scores.subarray(position * length, (position + 1) * length);
          results[index] = decodeLine(line, characters, this.#reader.spaced);
        }
        recognized += batch.length;
        onProgress?.(recognized);
      }
    }
    return results;
  }
}
