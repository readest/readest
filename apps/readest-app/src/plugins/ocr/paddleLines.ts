import '@/utils/polyfill';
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

/** The offset of a pixel along a line, or -1 on its white border. */
const sample = (pixel: number, size: number, stride: number) =>
  pixel < 0 || pixel >= size ? -1 : pixel * stride;

/** Writes a crop as a line reading from left to right, in blue, green and red. */
const writeLine = (
  crop: MangaTextCrop,
  target: Float32Array,
  offset: number,
  batchWidth: number,
): void => {
  const { data, width, height, vertical } = crop;
  const { length, thickness, width: lineWidth } = getLineSize(crop);
  const along = vertical ? width * 4 : 4;
  // A vertical line turns left, so that its right side becomes its top.
  const across = (row: number) =>
    vertical ? sample(width - 1 - row, width, 4) : sample(row, height, width * 4);
  const size = vertical ? height : width;
  const read = (x: number, y: number, channel: number) =>
    x < 0 || y < 0 ? 255 : data[x + y + channel]!;
  for (let y = 0; y < LINE_HEIGHT; y += 1) {
    const sourceY = (y + 0.5) * (thickness / LINE_HEIGHT) - 0.5;
    const row = Math.floor(sourceY) - MANGA_CROP_BORDER;
    const top = across(row);
    const bottom = across(row + 1);
    const yWeight = sourceY - Math.floor(sourceY);
    for (let x = 0; x < lineWidth; x += 1) {
      const sourceX = (x + 0.5) * (length / lineWidth) - 0.5;
      const column = Math.floor(sourceX) - MANGA_CROP_BORDER;
      const left = sample(column, size, along);
      const right = sample(column + 1, size, along);
      const xWeight = sourceX - Math.floor(sourceX);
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
  const batches = Map.groupBy(crops.keys(), (index) => getLineWidth(crops[index]!));
  const results: Array<MangaRecognition | null> = crops.map(() => null);
  const threads = runtime.env.wasm.numThreads;
  // A single CPU worker reads one line at a time. A proxy can transfer its buffer away.
  const scratch =
    !gpu && threads === 1 && !runtime.env.wasm.proxy
      ? new Float32Array(3 * LINE_HEIGHT * Math.max(0, ...batches.keys()))
      : undefined;
  let recognized = 0;
  for (const [width, indexes] of batches) {
    const scoreBytes = (width / STEP_WIDTH) * (characters.length + 1) * 4;
    const batchSize = gpu
      ? Math.max(1, Math.min(GPU_BATCH_SIZE, Math.floor(GPU_BATCH_BYTES / scoreBytes)))
      : threads === 1
        ? 1
        : BATCH_SIZE;
    const size = 3 * LINE_HEIGHT * width;
    let pixels = scratch?.subarray(0, size);
    for (let start = 0; start < indexes.length; start += batchSize) {
      await yieldToCancellation(signal);
      checkRunning?.();
      const batch = indexes.slice(start, start + batchSize);
      // Crops can have different amounts of padding at the same input width.
      if (pixels?.length === batch.length * size) pixels.fill(0);
      else pixels = new Float32Array(batch.length * size);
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
