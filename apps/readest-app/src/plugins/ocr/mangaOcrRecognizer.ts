import type { InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import { loadModelAsset, type ModelAsset } from './modelAssets';
import { decodeMangaText } from './mangaOcrDecode';
import { LazyModel } from './lazyModel';
import { createOnnxSession, hasGpu, loadOnnxRuntime, type OnnxRuntime } from './onnxRuntime';
import { createOcrCanvas } from './canvas';
import { drawMangaTextCrop, type MangaTextCrop } from './mangaTextCrop';
import {
  PaddleJapaneseRecognizer,
  type MangaRecognition,
  type MangaRecognitionOptions,
  type MangaRecognizer,
} from './paddleJapaneseRecognizer';
import { yieldToCancellation } from './yieldToCancellation';

const BASE_URL =
  'https://huggingface.co/WhiteHades/manga-ocr-browser/resolve/794be3bdb5f7d2189b073cbce286fc8263ad2892';
const ASSETS = [
  {
    url: `${BASE_URL}/encoder.onnx`,
    sha256: '63fac11c4ee536c6ec95c2f0dd6d7bb24a9834f7fea69e36d4fae4eb5153432a',
    bytes: 295_000,
  },
  {
    url: `${BASE_URL}/encoder.data.gz`,
    sha256: '1589addd92daaf6b7460568c4538a399714bfa7858b72637fe31858d23a49182',
    bytes: 88_992_768,
    gzip: true,
  },
  {
    url: `${BASE_URL}/decoder.onnx`,
    sha256: '870277a3356cf841b11f34bbab917d9f927be04c0e6971d79accfd5ee293816b',
    bytes: 101_518,
  },
  {
    url: `${BASE_URL}/decoder.data.gz`,
    sha256: 'b53316be01211fcdbe124ab80eaaf602437c2b2622294957304756205f696b97',
    bytes: 27_081_216,
    gzip: true,
  },
  {
    url: `${BASE_URL}/vocab.txt`,
    sha256: '344fbb6b8bf18c57839e924e2c9365434697e0227fac00b88bb4899b78aa594d',
    bytes: 24_072,
  },
] satisfies ModelAsset[];

// The encoder in 4-bit blocks, for a graphics card, which runs int8 layers on the CPU.
const GPU_BASE_URL =
  'https://huggingface.co/WhiteHades/manga-ocr-browser/resolve/0277813db3dd28a0d07099ffca4917bb3bba0d2f';
const GPU_ENCODER = [
  {
    url: `${GPU_BASE_URL}/encoder-q4.onnx`,
    sha256: 'd30f52964a24bb8490bb87ec96222a0e89563151aaaf7f9a8d3b4b1c4b77b568',
    bytes: 216_322,
  },
  {
    url: `${GPU_BASE_URL}/encoder-q4.data`,
    sha256: '3b63488f20822b665328eb1f06354c9bb9c70523468e43cfbdf58e8f6d799b7e',
    bytes: 58_027_008,
  },
] satisfies ModelAsset[];

// Lines read with less confidence are read again by MangaOCR. Tuned on 600 balloons of
// JMangaBench_Read: 5.4% of characters wrong without it, 5.1% from here, 5.0% from 80.
const REFINE_BELOW = 60;

// What the decoder keeps of the tokens it has read.
const KEPT = ['key_0', 'value_0', 'key_1', 'value_1'];

interface Model {
  runtime: OnnxRuntime;
  encoder: InferenceSession;
  decoder: InferenceSession;
  vocabulary: string[];
}

const loadModel = async (
  signal: AbortSignal,
  onProgress?: (progress: number) => void,
): Promise<Model> => {
  const gpu = await hasGpu();
  const assets = gpu ? [...GPU_ENCODER, ...ASSETS.slice(2)] : ASSETS;
  const loaded = assets.map(() => 0);
  const total = assets.reduce((sum, { bytes }) => sum + bytes, 0);
  const [runtime, ...files] = await Promise.all([
    loadOnnxRuntime(),
    ...assets.map((asset, index) =>
      loadModelAsset(asset, {
        signal,
        onProgress: (bytes) => {
          loaded[index] = bytes;
          onProgress?.(loaded.reduce((sum, value) => sum + value, 0) / total);
        },
      }),
    ),
  ]);
  signal.throwIfAborted();
  const [encoderModel, encoderData, decoderModel, decoderData, vocabularyFile] = files;
  const encoder = await createOnnxSession(
    runtime,
    encoderModel!,
    { path: gpu ? 'encoder-q4.data' : 'encoder.data', data: encoderData! },
    gpu,
  );
  try {
    signal.throwIfAborted();
    const decoder = await createOnnxSession(
      runtime,
      decoderModel!,
      { path: 'decoder.data', data: decoderData! },
      false,
    );
    const vocabulary = new TextDecoder().decode(vocabularyFile).trimEnd().split(/\r?\n/u);
    return { runtime, encoder, decoder, vocabulary };
  } catch (error) {
    await encoder.release();
    throw error;
  }
};

export class MangaOcrRecognizer implements MangaRecognizer {
  readonly #fast: PaddleJapaneseRecognizer;
  readonly #model: LazyModel<Model>;
  #mangaUnavailable = false;

  constructor(options: { onDownloadProgress?: (progress: number) => void } = {}) {
    this.#fast = new PaddleJapaneseRecognizer(options);
    this.#model = new LazyModel(
      (signal) => loadModel(signal, options.onDownloadProgress),
      ({ encoder, decoder }) => Promise.all([encoder.release(), decoder.release()]),
    );
  }

  prepare(): void {
    this.#fast.prepare();
  }

  async recognize(
    crops: readonly MangaTextCrop[],
    { signal, onProgress }: MangaRecognitionOptions = {},
  ): Promise<Array<MangaRecognition | null>> {
    this.#model.throwIfTerminated();
    signal?.throwIfAborted();
    const results = await this.#fast.recognize(crops, { signal });
    let recognized = 0;
    for (const [index, fast] of results.entries()) {
      if (!this.#mangaUnavailable && !(fast && fast.confidence >= REFINE_BELOW)) {
        await yieldToCancellation(signal);
        results[index] = await this.#refine(crops[index]!, fast, signal);
      }
      recognized += 1;
      onProgress?.(recognized);
    }
    return results;
  }

  async terminate(): Promise<void> {
    await Promise.all([this.#fast.terminate(), this.#model.terminate()]);
  }

  async #refine(
    crop: MangaTextCrop,
    fast: MangaRecognition | null,
    signal?: AbortSignal,
  ): Promise<MangaRecognition | null> {
    try {
      const refined = await this.#model.use((model) => this.#recognizeManga(model, crop, signal));
      return refined && refined.confidence >= 80 ? refined : fast;
    } catch (error) {
      this.#model.throwIfTerminated();
      signal?.throwIfAborted();
      this.#mangaUnavailable = true;
      console.warn('MangaOCR refinement unavailable; keeping the fast OCR result', error);
      return fast;
    }
  }

  async #recognizeManga(
    { runtime, encoder, decoder, vocabulary }: Model,
    crop: MangaTextCrop,
    signal?: AbortSignal,
  ): Promise<MangaRecognition | null> {
    signal?.throwIfAborted();
    // MangaOCR reads upright grayscale crops, resized to 224x224 and normalized
    // to [-1, 1], with vertical writing and without padding.
    const canvas = createOcrCanvas(224, 224);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('MangaOCR could not prepare the text crop');
    context.drawImage(drawMangaTextCrop(crop, 0), 0, 0, 224, 224);
    const rgba = context.getImageData(0, 0, 224, 224).data;
    const pixels = new Float32Array(3 * 224 * 224);
    for (let i = 0; i < 224 * 224; i++) {
      const gray =
        Math.round(rgba[i * 4]! * 0.299 + rgba[i * 4 + 1]! * 0.587 + rgba[i * 4 + 2]! * 0.114) /
          127.5 -
        1;
      for (let channel = 0; channel < 3; channel++) pixels[channel * 224 * 224 + i] = gray;
    }
    const image = new runtime.Tensor('float32', pixels, [1, 3, 224, 224]);
    const tensor = (data: Float32Array, dims: readonly number[]) =>
      new runtime.Tensor('float32', data, dims);
    const integers = (values: readonly number[], dims: readonly number[]) =>
      new runtime.Tensor('int64', BigInt64Array.from(values, BigInt), dims);
    const features = await encoder.run({ pixel_values: image });
    let kept: Tensor[] = KEPT.map((name) =>
      tensor(new Float32Array(), name.startsWith('key') ? [1, 12, 64, 0] : [1, 12, 0, 64]),
    );
    const result = await decodeMangaText(async (tokens, parents, position) => {
      this.#model.throwIfTerminated();
      const feeds: Record<string, Tensor> = {
        ...Object.fromEntries(KEPT.map((name, index) => [`past_${name}`, kept[index]!])),
        input_ids: integers(tokens, [tokens.length, 1]),
        position: integers([position], [1, 1]),
        beams: integers(parents, [parents.length]),
      };
      // The WASM proxy transfers its inputs, and these are read at every step.
      for (const [name, { data, dims }] of Object.entries(features)) {
        feeds[name] = tensor((data as Float32Array).slice(), dims);
      }
      const output = await decoder.run(feeds);
      kept = KEPT.map((name) => output[name]!);
      return {
        tokens: output['tokens']!.data as BigInt64Array,
        scores: output['scores']!.data as Float32Array,
      };
    }, signal);
    const text = result.tokens
      .filter((id) => id > 4)
      .map((id) => vocabulary[id])
      .join('')
      .replace(/\s+/gu, '')
      .replaceAll('…', '...')
      .replace(/[・.]{2,}/gu, (dots) => '.'.repeat(dots.length))
      .replace(/[\uff61-\uff9f]+/gu, (kana) => kana.normalize('NFKC'))
      .replace(/[!-~]/gu, (character) => String.fromCharCode(character.charCodeAt(0) + 0xfee0));
    return text ? { text, confidence: result.confidence } : null;
  }
}
