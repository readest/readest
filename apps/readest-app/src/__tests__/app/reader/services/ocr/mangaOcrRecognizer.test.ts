import { expect, it, vi } from 'vitest';
import { MangaOcrRecognizer } from '@/plugins/ocr/mangaOcrRecognizer';

const mocks = vi.hoisted(() => ({
  fast: vi.fn(),
  terminate: vi.fn(),
  load: vi.fn(),
  release: vi.fn(),
  onDecoderRun: vi.fn(),
}));
vi.mock('@/plugins/ocr/paddleRecognizer', () => ({
  PaddleRecognizer: class {
    recognize = mocks.fast;
    terminate = mocks.terminate;
  },
}));
vi.mock('@/plugins/ocr/modelAssets', () => ({
  MODELS_URL: 'https://models',
  loadModelAsset: mocks.load,
}));
vi.mock('onnxruntime-web/webgpu', () => {
  class Tensor {
    constructor(
      public type: string,
      public data: Float32Array | BigInt64Array,
      public dims: number[],
    ) {}
    dispose() {}
  }
  return {
    Tensor,
    env: { wasm: {} },
    InferenceSession: {
      create: async () => ({
        release: mocks.release,
        run: async (feeds: Record<string, Tensor>) => {
          if (feeds['pixel_values'])
            return { cross_key_0: new Tensor('float32', new Float32Array(1), [1, 1, 1, 1]) };
          mocks.onDecoderRun();
          const kept = new Tensor('float32', new Float32Array(1), [1, 1, 1, 1]);
          const count = feeds['input_ids']!.dims[0]!;
          const best = feeds['position']!.data[0] === 0n ? 5n : 3n;
          return {
            tokens: new Tensor(
              'int64',
              BigInt64Array.from({ length: count * 4 }, (_, i) => (i % 4 ? BigInt(6 + i) : best)),
              [count, 1, 4],
            ),
            scores: new Tensor(
              'float32',
              Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 ? -100 : 0)),
              [count, 1, 4],
            ),
            key_0: kept,
            value_0: kept,
            key_1: kept,
            value_1: kept,
          };
        },
      }),
    },
  };
});

it('loads refinement only for weak text, reuses models, and releases them on cancellation', async () => {
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    createImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray(224 * 224 * 4).fill(255) }),
  } as unknown as CanvasRenderingContext2D);
  mocks.fast.mockImplementation(async () => [{ text: '犬', confidence: 99 }]);
  mocks.load.mockImplementation(
    async () => new TextEncoder().encode(Array(6144).fill('猫').join('\n')).buffer,
  );
  const recognizer = new MangaOcrRecognizer();
  const crops = [{ data: new Uint8ClampedArray(4), width: 1, height: 1, vertical: true }];
  try {
    expect(await recognizer.recognize(crops)).toEqual([{ text: '犬', confidence: 99 }]);
    expect(mocks.load).not.toHaveBeenCalled();
    mocks.fast.mockImplementation(async () => [{ text: '犬', confidence: 50 }]);
    expect(await recognizer.recognize(crops)).toMatchObject([{ text: '猫' }]);
    expect(await recognizer.recognize(crops)).toMatchObject([{ text: '猫' }]);
    expect(mocks.load).toHaveBeenCalledTimes(5);
    const cancellation = new AbortController();
    mocks.onDecoderRun.mockClear();
    mocks.onDecoderRun.mockImplementationOnce(() => cancellation.abort());
    await expect(
      recognizer.recognize(crops, { signal: cancellation.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.onDecoderRun).toHaveBeenCalledOnce();
    expect(mocks.release).not.toHaveBeenCalled();
    mocks.onDecoderRun.mockReset();
    expect(await recognizer.recognize(crops)).toMatchObject([{ text: '猫' }]);
    expect(mocks.load).toHaveBeenCalledTimes(5);
    await recognizer.terminate();
    await expect(recognizer.recognize(crops)).rejects.toThrow();
    expect(mocks.release).toHaveBeenCalledTimes(2);
    expect(mocks.terminate).toHaveBeenCalledTimes(1);
  } finally {
    await recognizer.terminate();
    context.mockRestore();
  }
});
