import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  extractComicLines,
  groupComicLines,
  type ComicTextLine,
} from '@/plugins/ocr/comicTextDetector';

const mocks = vi.hoisted(() => ({
  loadRuntime: vi.fn<() => Promise<ReturnType<typeof createRuntime>>>(),
  fetchModel: vi.fn<(asset: unknown, options: { signal?: AbortSignal }) => Promise<ArrayBuffer>>(),
  createSession: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const createRuntime = () => {
  class Tensor {
    constructor(
      public type: string,
      public data: Float32Array,
      public dims: number[],
    ) {}
  }
  return {
    env: { wasm: {} },
    Tensor,
  };
};

/** What the model makes of a page without text: a map of where its lines are. */
const createDetectorOutputs = (width = 640, height = 960) => ({
  map: { data: new Float32Array(width * height) },
});

const mockCanvas = () => {
  const imageData = { data: new Uint8ClampedArray(1024 ** 2 * 4) };
  const context = {
    drawImage: vi.fn(),
    getImageData: vi.fn(() => imageData),
  };
  vi.doMock('@/plugins/ocr/canvas', () => ({
    createOcrCanvas: (width: number, height: number) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      Object.defineProperty(canvas, 'getContext', { value: () => context });
      return canvas;
    },
    isHtmlCanvas: (canvas: unknown): canvas is HTMLCanvasElement =>
      canvas instanceof HTMLCanvasElement,
  }));
};

beforeEach(() => {
  mocks.loadRuntime.mockReset();
  mocks.fetchModel.mockReset();
  mocks.createSession.mockReset();
  vi.resetModules();
  vi.doMock('onnxruntime-web/webgpu', async () => {
    const runtime = await mocks.loadRuntime();
    return {
      ...runtime,
      InferenceSession: {
        create: (...args: unknown[]) => mocks.createSession(...args),
      },
    };
  });
  vi.doMock('@/plugins/ocr/modelAssets', () => ({
    loadModelAsset: mocks.fetchModel,
  }));
});

const fillRectangle = (
  data: Float32Array,
  left: number,
  top: number,
  right: number,
  bottom: number,
) => {
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      data[y * 1024 + x] = 0.9;
    }
  }
};

describe('Comic text detection', () => {
  it('starts runtime and model loading together and shares one session across pages', async () => {
    const runtime = deferred<ReturnType<typeof createRuntime>>();
    const model = deferred<ArrayBuffer>();
    const run = vi.fn(async (_: { x: { dims: number[] } }) => createDetectorOutputs());
    mocks.createSession.mockResolvedValue({
      outputNames: ['map'],
      run,
      release: vi.fn(async () => undefined),
    });
    mocks.loadRuntime.mockReturnValue(runtime.promise);
    mocks.fetchModel.mockReturnValue(model.promise);
    mockCanvas();
    const { ComicTextDetector } = await import('@/plugins/ocr/comicTextDetector');
    const detector = new ComicTextDetector();
    const page = { width: 1200, height: 1800 };
    const source = document.createElement('canvas');
    const requests: Promise<unknown>[] = [];
    try {
      const first = detector.detect(source, page);
      const second = detector.detect(source, page);
      requests.push(first, second);
      expect(mocks.fetchModel).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(mocks.loadRuntime).toHaveBeenCalledOnce());
      expect(mocks.createSession).not.toHaveBeenCalled();

      runtime.resolve(createRuntime());
      model.resolve(new ArrayBuffer(1));
      const [firstResult, secondResult] = await Promise.all([first, second]);

      expect(firstResult).toEqual([]);
      expect(secondResult).toEqual([]);
      expect(run).toHaveBeenCalledTimes(2);
      // As wide as the page, not a square.
      expect(run.mock.calls[0]![0].x.dims).toEqual([1, 3, 960, 640]);
      expect(mocks.createSession).toHaveBeenCalledOnce();
    } finally {
      runtime.resolve(createRuntime());
      model.resolve(new ArrayBuffer(1));
      await Promise.allSettled(requests);
      await detector.terminate();
    }
  }, 10_000);

  it('aborts a failed model attempt and retries with a fresh attempt', async () => {
    mocks.createSession.mockResolvedValue({
      outputNames: ['map'],
      run: vi.fn(async () => createDetectorOutputs()),
      release: vi.fn(async () => undefined),
    });
    mocks.loadRuntime.mockResolvedValue(createRuntime());
    const failedAttempt = deferred<ArrayBuffer>();
    mocks.fetchModel
      .mockReturnValueOnce(failedAttempt.promise)
      .mockResolvedValue(new ArrayBuffer(1));
    mockCanvas();
    const { ComicTextDetector } = await import('@/plugins/ocr/comicTextDetector');
    const detector = new ComicTextDetector();
    const source = document.createElement('canvas');
    const requests: Promise<unknown>[] = [];
    try {
      const failed = detector.detect(source, { width: 1200, height: 1800 });
      requests.push(failed);
      await vi.waitFor(() => expect(mocks.fetchModel).toHaveBeenCalledOnce());
      const failedSignal = mocks.fetchModel.mock.calls[0]?.[1].signal;
      failedAttempt.reject(new Error('model fetch failed'));
      await expect(failed).rejects.toThrow('model fetch failed');
      expect(failedSignal?.aborted).toBe(true);

      const retried = await detector.detect(source, {
        width: 1200,
        height: 1800,
      });
      expect(retried).toEqual([]);
      expect(mocks.fetchModel).toHaveBeenCalledTimes(2);
      expect(mocks.createSession).toHaveBeenCalledOnce();
    } finally {
      failedAttempt.reject(new Error('test cleanup'));
      await Promise.allSettled(requests);
      await detector.terminate();
    }
  });

  it('does not create a session if termination wins while the runtime is pending', async () => {
    const runtime = deferred<ReturnType<typeof createRuntime>>();
    mocks.loadRuntime.mockReturnValue(runtime.promise);
    mocks.fetchModel.mockResolvedValue(new ArrayBuffer(1));
    mockCanvas();
    const { ComicTextDetector } = await import('@/plugins/ocr/comicTextDetector');
    const detector = new ComicTextDetector();
    const source = document.createElement('canvas');
    let inFlight: Promise<unknown> | undefined;
    try {
      inFlight = detector.detect(source, { width: 1200, height: 1800 });
      expect(mocks.fetchModel).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(mocks.loadRuntime).toHaveBeenCalledOnce());
      const signal = mocks.fetchModel.mock.calls[0]?.[1].signal;
      const termination = detector.terminate();
      expect(signal?.aborted).toBe(true);
      runtime.resolve(createRuntime());
      await expect(inFlight).rejects.toMatchObject({ name: 'AbortError' });
      await termination;
      expect(mocks.createSession).not.toHaveBeenCalled();
    } finally {
      runtime.resolve(createRuntime());
      if (inFlight) await Promise.allSettled([inFlight]);
      await detector.terminate();
    }
  });

  it('releases a session that finishes initializing after termination', async () => {
    const session = deferred<unknown>();
    const release = vi.fn(async () => undefined);
    mocks.loadRuntime.mockResolvedValue(createRuntime());
    mocks.fetchModel.mockResolvedValue(new ArrayBuffer(1));
    mocks.createSession.mockReturnValue(session.promise);
    mockCanvas();
    const { ComicTextDetector } = await import('@/plugins/ocr/comicTextDetector');
    const detector = new ComicTextDetector();
    const source = document.createElement('canvas');
    let inFlight: Promise<unknown> | undefined;
    try {
      inFlight = detector.detect(source, { width: 1200, height: 1800 });
      await vi.waitFor(() => expect(mocks.createSession).toHaveBeenCalledOnce());
      const termination = detector.terminate();
      session.resolve({ release, run: vi.fn() });
      await expect(inFlight).rejects.toMatchObject({ name: 'AbortError' });
      await termination;
      expect(release).toHaveBeenCalledOnce();
    } finally {
      session.resolve({ release, run: vi.fn() });
      if (inFlight) await Promise.allSettled([inFlight]);
      await detector.terminate();
    }
  });

  it('keeps an uneven text component in its minimum enclosing rectangle', () => {
    const lines = new Float32Array(1024 * 1024);
    fillRectangle(lines, 100, 100, 120, 160);
    fillRectangle(lines, 100, 100, 140, 110);

    const page = { width: 1024, height: 1024 };
    const [line] = extractComicLines(lines, page, page);

    expect(line?.vertical).toBe(true);
    expect(line?.box).toEqual({ xMin: 82, yMin: 82, xMax: 157, yMax: 177 });
  });

  it('groups side by side lines into blocks read from the right, without furigana', () => {
    const line = (xMin: number, yMin: number, xMax: number, yMax: number): ComicTextLine => ({
      polygon: [],
      box: { xMin, yMin, xMax, yMax },
      score: 0.9,
      vertical: yMax - yMin > xMax - xMin,
    });
    const page = { width: 1000, height: 1000 };
    const blocks = groupComicLines(
      [
        // One balloon of three columns, and furigana beside its first.
        line(500, 100, 530, 300),
        line(540, 100, 570, 260),
        line(580, 120, 610, 280),
        line(609, 130, 621, 170),
        // Another balloon further left, and a caption across the page.
        line(100, 100, 130, 250),
        line(300, 800, 700, 830),
      ],
      page,
    );

    expect(
      blocks.map(({ vertical, lines }) => [vertical, lines.map(({ box }) => box.xMin)]),
    ).toEqual([
      [true, [580, 540, 500]],
      [true, [100]],
      [false, [300]],
    ]);
  });
  it('keeps columns, directions and the side of furigana apart', () => {
    const line = (xMin: number, yMin: number, xMax: number, yMax: number): ComicTextLine => ({
      polygon: [],
      box: { xMin, yMin, xMax, yMax },
      score: 0.9,
      vertical: yMax - yMin > xMax - xMin,
    });
    const page = { width: 1000, height: 1000 };
    const read = (lines: ComicTextLine[]) =>
      groupComicLines(lines, page).map(({ vertical, lines }) => [
        vertical,
        lines.map(({ box }) => [box.xMin, box.yMin]),
      ]);
    // Columns a few pixels apart in a chain stay separate, read from the right.
    expect(
      read([line(100, 100, 120, 300), line(109, 120, 129, 320), line(118, 100, 138, 300)]),
    ).toEqual([
      [
        true,
        [
          [118, 100],
          [109, 120],
          [100, 100],
        ],
      ],
    ]);
    // A square glyph between a column and a caption doesn't join them.
    expect(
      read([line(500, 100, 530, 300), line(500, 305, 530, 335), line(300, 340, 560, 370)]).length,
    ).toBe(2);
    // Small text to the left of a column isn't furigana.
    expect(
      read([line(500, 100, 530, 300), line(488, 120, 500, 200)]).flatMap(([, lines]) => lines),
    ).toHaveLength(2);
  });
});
