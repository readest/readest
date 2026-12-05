import { loadModelAsset, MODELS_URL, type ModelAsset } from './modelAssets';
import { LazyModel } from './lazyModel';
import { createOnnxSession, hasGpu, loadOnnxRuntime, type OnnxRuntime } from './onnxRuntime';
import type { MangaTextCrop } from './mangaTextCrop';
import {
  getLineWidth,
  readLines,
  type LineModel,
  type MangaRecognition,
  type MangaRecognitionOptions,
} from './paddleLines';

export interface LineReader {
  model: ModelAsset;
  dictionary: ModelAsset;
  /** Words are written with spaces between them. */
  spaced?: boolean;
}

// PaddlePaddle's PP-OCRv5 mobile reader of a script, Apache-2.0, and its dictionary.
const paddle = (
  script: string,
  [modelSha, modelBytes]: [string, number],
  [dictionarySha, dictionaryBytes]: [string, number],
): LineReader => ({
  model: {
    url: `${MODELS_URL}/rec/${script}/inference.onnx`,
    sha256: modelSha,
    bytes: modelBytes,
  },
  dictionary: {
    url: `${MODELS_URL}/rec/${script}/ppocrv5_${script}_dict.txt`,
    sha256: dictionarySha,
    bytes: dictionaryBytes,
  },
  spaced: true,
});

export const READERS = {
  // PP-OCRv6 small, fine-tuned on manga by Kellenok, Apache-2.0: Japanese and Chinese.
  cjk: {
    model: {
      url: `${MODELS_URL}/rec/cjk/manga_rec.onnx`,
      sha256: 'f9f94160e1342d034861fb294d7d60eba7fb796e4e7c52a2164a3ea54208bade',
      bytes: 10_725_031,
    },
    dictionary: {
      url: `${MODELS_URL}/rec/cjk/ppocrv6_dict.txt`,
      sha256: '4f0f8971ecb95e3a4d278985d6eaac154413e81fda0b4c941db17389580e9e9b',
      bytes: 76_327,
    },
  },
  th: paddle(
    'th',
    ['267a51615af98ca697df3e24a77050429ce19c8b08ba0ecb25654d246be2d9cf', 3_994_704],
    ['57f5406f94bb6688fb7077f7be65f08bbd71cecf48c01ea26c522cb5c4836b7a', 1_767],
  ),
  ta: paddle(
    'ta',
    ['359ca8e542a468cbe44a94fd17a276756caf89d8213b147b17f98682d9047f7c', 3_992_042],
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

interface Model extends LineModel {
  helper?: LineHelper;
}

// Without a graphics card or the threads of a cross-origin isolated page, a helper
// worker reads half of each page's lines with its own model: 1.55 times faster for
// about 100 MB. A second helper took 1.9 GB more, and phones keep the memory.
const wantsHelper = ({ env }: OnnxRuntime): boolean => {
  const {
    hardwareConcurrency = 1,
    deviceMemory,
    userAgent,
  } = navigator as Navigator & {
    deviceMemory?: number;
  };
  // WebKit and Firefox don't tell the memory: there, only larger machines get a helper.
  const roomy = deviceMemory === undefined ? hardwareConcurrency >= 8 : deviceMemory >= 4;
  return (
    !env.wasm.proxy &&
    env.wasm.numThreads === 1 &&
    hardwareConcurrency >= 4 &&
    roomy &&
    !/Mobi|Android|iPhone|iPad/u.test(userAgent)
  );
};

// A helper that starts or reads no line for this long is stopped, and its lines read here.
const HELPER_TIMEOUT = 60_000;

interface HelperJob {
  resolve: (lines: Array<MangaRecognition | null>) => void;
  reject: (error: unknown) => void;
  onProgress?: (count: number) => void;
}

/** A single-thread worker that reads lines with its own copy of a model. */
class LineHelper {
  readonly #worker: Worker;
  readonly #ready: Promise<void>;
  readonly #jobs = new Map<number, HelperJob>();
  #lastJob = 0;
  #stopped: Error | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #onStop!: (error: Error) => void;

  constructor(model: ArrayBuffer, characters: string[]) {
    this.#worker = new Worker(new URL('./paddleWorker.ts', import.meta.url), { type: 'module' });
    this.#ready = new Promise<void>((resolve, reject) => {
      this.#onStop = reject;
      this.#worker.addEventListener('message', ({ data }: MessageEvent) => {
        if (data.ready) {
          this.#watch();
          resolve();
        } else if (data.failed) this.#stop(new Error(data.failed));
        else this.#answer(data);
      });
    });
    this.#ready.catch(() => undefined);
    // A script that fails to load reports only this event, perhaps before any job.
    this.#worker.addEventListener('error', (event) => {
      event.preventDefault();
      this.#stop(new Error(event.message || 'OCR helper failed'));
    });
    this.#watch(true);
    this.#worker.postMessage({ model, characters }, [model]);
  }

  async read(
    crops: readonly MangaTextCrop[],
    spaced: boolean | undefined,
    { signal, onProgress }: MangaRecognitionOptions,
  ): Promise<Array<MangaRecognition | null>> {
    signal?.throwIfAborted();
    // A page turned while the helper starts doesn't wait for it.
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal!.reason);
      signal?.addEventListener('abort', abort, { once: true });
      this.#ready.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
    });
    if (this.#stopped) throw this.#stopped;
    signal?.throwIfAborted();
    const id = (this.#lastJob += 1);
    return new Promise((resolve, reject) => {
      // A cancelled job stops between two lines and reports nothing more.
      const cancel = () => {
        this.#jobs.delete(id);
        this.#watch();
        this.#worker.postMessage({ cancel: id });
        reject(signal!.reason);
      };
      const settle =
        <T>(done: (value: T) => void) =>
        (value: T) => {
          signal?.removeEventListener('abort', cancel);
          done(value);
        };
      signal?.addEventListener('abort', cancel, { once: true });
      this.#jobs.set(id, { resolve: settle(resolve), reject: settle(reject), onProgress });
      this.#watch();
      this.#worker.postMessage({ id, crops, spaced });
    });
  }

  terminate(): void {
    this.#stop(new Error('OCR helper stopped'));
  }

  /** Stops the helper unless it starts, or reads a line while it has work, in time. */
  #watch(starting = false): void {
    clearTimeout(this.#timer);
    if (starting || this.#jobs.size)
      this.#timer = setTimeout(
        () => this.#stop(new Error('OCR helper stopped responding')),
        HELPER_TIMEOUT,
      );
  }

  #answer({
    id,
    progress,
    lines,
    error,
  }: {
    id: number;
    progress?: number;
    lines?: Array<MangaRecognition | null>;
    error?: string;
  }): void {
    const job = this.#jobs.get(id);
    if (!job) return;
    if (progress !== undefined) {
      this.#watch();
      job.onProgress?.(progress);
      return;
    }
    this.#jobs.delete(id);
    this.#watch();
    if (error) job.reject(new Error(error));
    else job.resolve(lines!);
  }

  #stop(error: Error): void {
    if (this.#stopped) return;
    this.#stopped = error;
    clearTimeout(this.#timer);
    this.#worker.terminate();
    this.#onStop(error);
    for (const job of this.#jobs.values()) job.reject(error);
    this.#jobs.clear();
  }
}

/** Splits crops in two shares of about the same work, by the width each is read at. */
const halve = (crops: readonly MangaTextCrop[]): [number[], number[]] => {
  const shares: [number[], number[]] = [[], []];
  const work = [0, 0];
  const widths = crops.map((crop) => getLineWidth(crop));
  for (const index of Array.from(crops.keys()).sort((a, b) => widths[b]! - widths[a]!)) {
    const share = work[0]! <= work[1]! ? 0 : 1;
    shares[share].push(index);
    work[share]! += widths[index]!;
  }
  return shares;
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
  const session = await createOnnxSession(runtime, model);
  const gpu = await hasGpu();
  let helper: LineHelper | undefined;
  try {
    if (!gpu && wantsHelper(runtime)) helper = new LineHelper(model.slice(0), characters);
  } catch {
    // Workers can't start workers here: the reader reads alone.
  }
  return { runtime, session, characters, gpu, helper };
};

/** Reads lines of one script with a PP-OCR reader. */
export class PaddleRecognizer {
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
      ({ session, helper }) => {
        helper?.terminate();
        return session.release();
      },
    );
  }

  /** Loads what the first lines need, so that they don't wait for it. */
  prepare(): void {
    this.#model.load().catch(() => undefined);
  }

  /** Reads each crop, `null` where it finds no text. */
  recognize(
    crops: readonly MangaTextCrop[],
    options: MangaRecognitionOptions = {},
  ): Promise<Array<MangaRecognition | null>> {
    return this.#model.use(async (model) => {
      const { helper } = model;
      if (!helper || crops.length < 2) return this.#recognize(model, crops, options);
      const results: Array<MangaRecognition | null> = crops.map(() => null);
      const counts = [0, 0];
      const read = async (indexes: number[], share: number, reader?: LineHelper) => {
        const lines = indexes.map((index) => crops[index]!);
        const onProgress = (count: number) => {
          counts[share] = Math.max(counts[share]!, count);
          options.onProgress?.(counts[0]! + counts[1]!);
        };
        const read = await (reader
          ? reader.read(lines, this.#reader.spaced, { signal: options.signal, onProgress })
          : this.#recognize(model, lines, { ...options, onProgress }));
        for (const [position, index] of indexes.entries()) results[index] = read[position]!;
      };
      const [mine, theirs] = halve(crops);
      // The model isn't released before both shares end.
      const [own, helped] = await Promise.allSettled([
        read(mine, 0).catch((error: unknown) => {
          if (!options.signal?.aborted) helper.terminate();
          throw error;
        }),
        read(theirs, 1, helper),
      ]);
      if (own.status === 'rejected') throw own.reason;
      if (helped.status === 'rejected') {
        options.signal?.throwIfAborted();
        console.warn('OCR helper failed', helped.reason);
        await read(theirs, 1);
      }
      return results;
    });
  }

  terminate(): Promise<void> {
    return this.#model.terminate();
  }

  #recognize(
    model: LineModel,
    crops: readonly MangaTextCrop[],
    options: MangaRecognitionOptions,
  ): Promise<Array<MangaRecognition | null>> {
    return readLines(model, crops, this.#reader.spaced, options, () =>
      this.#model.throwIfTerminated(),
    );
  }
}
