import type { InferenceSession } from 'onnxruntime-web/webgpu';
import type { OnnxRuntime } from './onnxRuntime';
import { MANGA_CROP_BORDER, type MangaTextCrop } from './mangaTextCrop';
import { yieldToCancellation } from './yieldToCancellation';

const LINE_HEIGHT = 48;
// Latin text around a space that unspaced scripts keep, as in `U.S. Army`.
const LATIN_BEFORE = /[\p{Script=Latin}\d!-/:-@[-`{-~]/u;
const LATIN_AFTER = /[\p{Script=Latin}\d([{"'`]/u;
// The model reads the end of a line better with space after it. Lines of the same
// width are read together, which is faster on several threads only and takes more memory.
const LINE_PADDING = 64;
const LINE_WIDTH_STEP = 32;
const BATCH_SIZE = 8;
// A graphics card reads more lines at once for the same time, as long as the scores
// the model weighs fit in half of the smallest buffer every card can bind, 128 MiB.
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

export interface MangaRecognitionOptions {
  signal?: AbortSignal;
  /** Called with the number of crops recognized so far. */
  onProgress?: (recognized: number) => void;
}

export interface LineModel {
  runtime: OnnxRuntime;
  session: InferenceSession;
  characters: string[];
  /** The session runs on the graphics card. */
  gpu: boolean;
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

/** The width a crop is read at, with the crops of the same one. */
export const getLineWidth = (crop: MangaTextCrop): number =>
  Math.ceil((getLineSize(crop).width + LINE_PADDING) / LINE_WIDTH_STEP) * LINE_WIDTH_STEP;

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

/**
 * Reads a line from the likeliest character of each step and its probability, which
 * the model returns, without blanks and repeats.
 */
export const decodeLine = (
  ids: Int32Array,
  probabilities: Float32Array,
  characters: string[],
  spaced?: boolean,
): MangaRecognition | null => {
  let text = '';
  let sum = 0;
  let count = 0;
  let last = -1;
  for (const [step, best] of ids.entries()) {
    if (best === last) continue;
    last = best;
    if (best === 0) continue;
    text += characters[best - 1]!;
    sum += probabilities[step]!;
    count += 1;
  }
  // Unspaced scripts keep only the spaces between Latin words, as in `DRAGON BALL`.
  if (!spaced)
    text = text.replace(/\s+/gu, (space, at: number, all: string) =>
      LATIN_BEFORE.test(all[at - 1] ?? '') && LATIN_AFTER.test(all[at + space.length] ?? '')
        ? ' '
        : '',
    );
  text = text.replace(/\s+/gu, ' ').trim();
  return text ? { text, confidence: (sum / count) * 100 } : null;
};

/** Reads each crop with a model, `null` where it finds no text. */
export const readLines = async (
  { runtime, session, characters, gpu }: LineModel,
  crops: readonly MangaTextCrop[],
  spaced: boolean | undefined,
  { signal, onProgress }: MangaRecognitionOptions,
  checkRunning?: () => void,
): Promise<Array<MangaRecognition | null>> => {
  const batches = new Map<number, number[]>();
  for (const [index, crop] of crops.entries()) {
    const width = getLineWidth(crop);
    const batch = batches.get(width);
    if (batch) batch.push(index);
    else batches.set(width, [index]);
  }
  const results: Array<MangaRecognition | null> = crops.map(() => null);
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
      checkRunning?.();
      const batch = indexes.slice(start, start + batchSize);
      const size = 3 * LINE_HEIGHT * width;
      const pixels = new Float32Array(batch.length * size);
      for (const [position, index] of batch.entries()) {
        writeLine(crops[index]!, pixels, position * size, width);
      }
      const shape = [batch.length, 3, LINE_HEIGHT, width];
      const input = new runtime.Tensor('float32', pixels, shape);
      const outputs = await session.run({ [session.inputNames[0]!]: input });
      const ids = outputs['ids']!.data as Int32Array;
      const probabilities = outputs['probs']!.data as Float32Array;
      const steps = ids.length / batch.length;
      for (const [position, index] of batch.entries()) {
        const [start, end] = [position * steps, (position + 1) * steps];
        results[index] = decodeLine(
          ids.subarray(start, end),
          probabilities.subarray(start, end),
          characters,
          spaced,
        );
      }
      recognized += batch.length;
      onProgress?.(recognized);
    }
  }
  return results;
};
